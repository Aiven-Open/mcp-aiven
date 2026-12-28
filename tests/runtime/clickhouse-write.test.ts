import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { AivenError } from '../../src/errors.js';
import { PolicyRead, type McpPolicyResult } from '../../src/org-policy.js';
import {
  ClickHouseOutcome,
  WRITE_DML_ANNOTATIONS,
  type HandlerContext,
  type ToolDefinition,
  type ToolResult,
} from '../../src/types.js';
import { ClickHouseError, runClickHouseQuery } from '../../src/tools/clickhouse/client.js';
import { createClickHouseCustomTools } from '../../src/tools/clickhouse/handlers.js';
import {
  buildWriteSettings,
  createClickHouseWriteTool,
} from '../../src/tools/clickhouse/write-handler.js';
import { CLICKHOUSE_WRITE_DESCRIPTION } from '../../src/tools/clickhouse/descriptions.js';
import {
  GUARD_ALLOWED,
  PASSWORD,
  REQUEST_ID,
  WRITABLE,
  callTool,
  mockClient,
  paths,
  payload,
  text,
} from '../support/clickhouse-tool.js';

vi.mock('../../src/tools/clickhouse/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/tools/clickhouse/client.js')>();
  return { ...actual, runClickHouseQuery: vi.fn() };
});

const runQuery = vi.mocked(runClickHouseQuery);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function writeTool(client: AivenClient, transport: 'stdio' | 'http' = 'stdio'): ToolDefinition {
  return createClickHouseWriteTool(client, transport);
}

/** Calls the handler as the write guard does: with the policy it read for this call. */
function call(
  tool: ToolDefinition,
  params: Record<string, unknown> = {},
  context: HandlerContext = { token: 'tok', requestId: REQUEST_ID, orgPolicy: GUARD_ALLOWED }
): Promise<ToolResult> {
  return callTool(tool, { query: 'INSERT INTO t VALUES (1)', ...params }, context);
}

function withPolicy(orgPolicy: McpPolicyResult): HandlerContext {
  return { token: 'tok', requestId: REQUEST_ID, orgPolicy };
}

function sentSql(): string[] {
  return runQuery.mock.calls.map(([req]) => req.sql);
}

let consoleError: MockInstance<typeof console.error>;

function outcomeRecords(): string[] {
  return consoleError.mock.calls
    .map((args) => String(args[0]))
    .filter((line) => line.startsWith('mcp-aiven: aiven_clickhouse_write outcome='));
}

beforeEach(() => {
  runQuery.mockReset();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('buildWriteSettings', () => {
  it('carries a query id and the write time limit, with no role and never read-only', () => {
    const settings = buildWriteSettings({
      queryId: 'qid',
      database: 'analytics',
      logComment: 'tag',
    });

    expect(settings).toEqual({
      query_id: 'qid',
      max_execution_time: 60,
      log_comment: 'tag',
      database: 'analytics',
    });
  });

  it('leaves database out when not given', () => {
    expect(
      buildWriteSettings({ queryId: 'qid', database: undefined, logComment: 'tag' })
    ).not.toHaveProperty('database');
  });
});

describe('aiven_clickhouse_write', () => {
  it('is a destructive write tool, like aiven_pg_write', () => {
    expect(writeTool(mockClient().client).definition.annotations).toEqual(WRITE_DML_ANNOTATIONS);
  });

  it("describes the main user's privileges and no restricted role", () => {
    expect(CLICKHOUSE_WRITE_DESCRIPTION).toContain(
      "runs with the privileges of the service's main user"
    );
    expect(CLICKHOUSE_WRITE_DESCRIPTION).not.toMatch(/mcp_aiven_restricted|restricted role/i);
  });

  it.each([
    ['SELECT 1', /aiven_clickhouse_read/],
    ['DROP TABLE t', /Only these write statements are allowed/],
    ["INSERT INTO FUNCTION url('http://x') VALUES (1)", /Only these write statements/],
  ])('refuses %s without calling the API or ClickHouse', async (query, message) => {
    const { client, get } = mockClient();
    const result = await call(writeTool(client), { query });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(message);
    expect(get).not.toHaveBeenCalled();
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=blocked_statement ')]);
  });

  it("checks the guard's policy, then fetches the service, then runs the statement once as the main user", async () => {
    const { client, get } = mockClient();
    runQuery.mockResolvedValue({ columns: [], rows: [], writtenRows: 3 });

    const result = await call(writeTool(client), { database: 'analytics' });

    expect(paths(get)).toEqual(['/project/proj', '/project/proj/service/ch']);
    expect(get).toHaveBeenLastCalledWith(
      '/project/proj/service/ch',
      expect.objectContaining({ token: 'tok', query: { include_secrets: true } })
    );
    expect(runQuery).toHaveBeenCalledTimes(1);
    const request = runQuery.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      target: { host: 'ch-proj.aivencloud.com', port: 12691, user: 'avnadmin', password: PASSWORD },
      sql: 'INSERT INTO t VALUES (1)',
      timeoutMs: 65_000,
    });
    expect(request?.settings).toEqual({
      query_id: expect.stringMatching(UUID),
      max_execution_time: 60,
      log_comment: `mcp-aiven aiven_clickhouse_write ${REQUEST_ID}`,
      database: 'analytics',
    });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ writtenRows: 3, queryId: request?.settings['query_id'] });
    expect(outcomeRecords()).toEqual([
      expect.stringMatching(
        /^mcp-aiven: aiven_clickhouse_write outcome=success ms=\d+ transport=stdio rid=req-123$/
      ),
    ]);
  });

  it('leaves writtenRows out when ClickHouse reports no summary', async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    const result = await call(writeTool(mockClient().client), {
      query: 'CREATE TABLE t (x UInt8) ENGINE = Memory',
    });
    expect(payload(result)).toEqual({ queryId: expect.stringMatching(UUID) });
  });

  const policyCases: [string, McpPolicyResult, string, RegExp][] = [
    [
      'read-only',
      { status: PolicyRead.Known, policies: [{ ...WRITABLE, mcp_read_only: true }] },
      'policy_read_only',
      /^An organization admin restricted MCP connections to read-only, so the write was not sent\./,
    ],
    [
      'unknown (the read failed)',
      { status: PolicyRead.Failed, policies: undefined },
      'policy_unknown',
      /^The organization's MCP policy could not be confirmed, so the write was not sent\./,
    ],
    [
      'unknown (no entry for the organization)',
      { status: PolicyRead.Known, policies: [{ ...WRITABLE, organization_id: 'other' }] },
      'policy_unknown',
      /^The organization's MCP policy could not be confirmed, so the write was not sent\./,
    ],
    [
      'MCP disabled',
      { status: PolicyRead.Known, policies: [{ ...WRITABLE, mcp_enabled: false }] },
      'policy_mcp_disabled',
      /^An organization admin has disabled MCP connections for this organization, so the write was not sent\./,
    ],
    [
      'MCP disabled for another organization only',
      {
        status: PolicyRead.Known,
        policies: [{ ...WRITABLE, organization_id: 'other', mcp_enabled: false }],
      },
      'policy_unknown',
      /could not be confirmed/,
    ],
    [
      'unknown (no policy endpoint)',
      { status: PolicyRead.NoEndpoint, policies: undefined },
      'policy_unknown',
      /^The organization's MCP policy could not be confirmed, so the write was not sent\./,
    ],
  ];

  it.each(policyCases)(
    "refuses when the write guard's policy is %s, before fetching the service and without reading the policy again",
    async (_name, orgPolicy, outcome, message) => {
      const { client, get } = mockClient();
      const result = await call(writeTool(client), {}, withPolicy(orgPolicy));

      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(message);
      expect(paths(get)).toEqual(['/project/proj']);
      expect(runQuery).not.toHaveBeenCalled();
      expect(outcomeRecords()).toEqual([expect.stringContaining(`outcome=${outcome} `)]);
    }
  );

  it('refuses with api_error when the project is not readable, before fetching the service', async () => {
    const { client, get } = mockClient({ project: new AivenError(403, 'Forbidden') });
    const result = await call(writeTool(client));

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Aiven API Error \(403\)/);
    expect(paths(get)).toEqual(['/project/proj']);
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=api_error ')]);
  });

  it("runs the write on the write guard's policy without a policy request of its own", async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    // The API would answer "read-only": the handler must use the policy it was given.
    const { client, get } = mockClient({
      policy: { organizations: [{ ...WRITABLE, mcp_read_only: true }] },
    });

    const result = await call(writeTool(client));

    expect(result.isError).toBeUndefined();
    expect(paths(get)).toEqual(['/project/proj', '/project/proj/service/ch']);
    expect(sentSql()).toEqual(['INSERT INTO t VALUES (1)']);
  });

  it("refuses as policy_unknown without reading the policy when called without the write guard's policy", async () => {
    const { client, get } = mockClient();

    const result = await call(writeTool(client), {}, { token: 'tok', requestId: REQUEST_ID });

    expect(text(result)).toMatch(/^The organization's MCP policy could not be confirmed/);
    expect(paths(get)).toEqual(['/project/proj']);
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=policy_unknown ')]);
  });

  const unknownOutcomes: ClickHouseOutcome[] = [
    ClickHouseOutcome.Timeout,
    ClickHouseOutcome.ServerError,
  ];

  it.each(unknownOutcomes)(
    'reports %s as outcome unknown with the query id, without retrying',
    async (outcome) => {
      runQuery.mockRejectedValueOnce(new ClickHouseError(outcome, 'it broke'));

      const result = await call(writeTool(mockClient().client));

      const queryId = String(runQuery.mock.calls[0]?.[0].settings['query_id']);
      expect(runQuery).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/outcome of the write is unknown/);
      expect(text(result)).toMatch(/may still be running or may have completed/);
      expect(text(result)).toContain(queryId);
      expect(text(result)).toContain('system.query_log');
      expect(text(result)).toContain('aiven_clickhouse_read');
      expect(outcomeRecords()).toEqual([expect.stringContaining(`outcome=${outcome} `)]);
    }
  );

  const mayBePartlyApplied: [number | undefined, ClickHouseOutcome, string, number][] = [
    [
      159,
      ClickHouseOutcome.Timeout,
      'Code: 159. DB::Exception: Timeout exceeded: elapsed 60.1 seconds',
      500,
    ],
    [
      241,
      ClickHouseOutcome.QueryFailed,
      'Code: 241. DB::Exception: Memory limit (total) exceeded',
      500,
    ],
    [394, ClickHouseOutcome.QueryFailed, 'Code: 394. DB::Exception: Query was cancelled', 500],
    [
      395,
      ClickHouseOutcome.QueryFailed,
      "Code: 395. DB::Exception: Value passed to 'throwIf' function is non-zero",
      500,
    ],
    [396, ClickHouseOutcome.TooLarge, 'Code: 396. DB::Exception: Limit for result exceeded', 500],
    [319, ClickHouseOutcome.QueryFailed, 'Code: 319. DB::Exception: Unknown status of insert', 500],
    [
      48,
      ClickHouseOutcome.QueryFailed,
      'Code: 48. DB::Exception: Lightweight updates are not supported. (NOT_IMPLEMENTED)',
      500,
    ],
    [
      6,
      ClickHouseOutcome.SqlError,
      "Code: 6. DB::Exception: Cannot parse string 'x' as UInt64. (CANNOT_PARSE_TEXT)",
      400,
    ],
    [undefined, ClickHouseOutcome.FormatNotAllowed, 'The query asked for output format TSV', 200],
    [
      undefined,
      ClickHouseOutcome.TooLarge,
      'ClickHouse response is larger than 1048576 bytes',
      200,
    ],
  ];

  it.each(mayBePartlyApplied)(
    'reports exception %s (%s) as failed and possibly partly applied, with the query id',
    async (code, outcome, message, status) => {
      runQuery.mockRejectedValueOnce(new ClickHouseError(outcome, message, code, status));

      const result = await call(writeTool(mockClient().client));

      const queryId = String(runQuery.mock.calls[0]?.[0].settings['query_id']);
      expect(runQuery).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(
        text(result).startsWith(
          `The write failed while it may already have been running, so part of it may have been applied. ClickHouse returned an error: ${message} `
        )
      ).toBe(true);
      expect(text(result)).not.toMatch(/outcome of the write is unknown/);
      expect(text(result)).toContain(`Query id: ${queryId}. Do not repeat it before checking`);
      expect(text(result)).toContain(`system.query_log WHERE query_id = '${queryId}'`);
      expect(text(result)).toContain(REQUEST_ID);
      expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=failed_mid_execution ')]);
    }
  );

  it.each<[number, number, string]>([
    [62, 400, 'Code: 62. DB::Exception: Syntax error: failed at position 31. (SYNTAX_ERROR)'],
    [60, 404, 'Code: 60. DB::Exception: Unknown table expression identifier. (UNKNOWN_TABLE)'],
    [
      47,
      404,
      "Code: 47. DB::Exception: Unknown expression identifier 'nocol'. (UNKNOWN_IDENTIFIER)",
    ],
  ])(
    'reports SQL error %i (HTTP %i), raised before execution, as a plain failed write',
    async (code, status, message) => {
      runQuery.mockRejectedValueOnce(
        new ClickHouseError(ClickHouseOutcome.SqlError, message, code, status)
      );

      const result = await call(writeTool(mockClient().client));

      expect(
        text(result).startsWith(`The write failed. ClickHouse returned an error: ${message}`)
      ).toBe(true);
      expect(text(result)).not.toMatch(/may have been applied|unknown|Query id/);
      expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=sql_error ')]);
    }
  );

  const otherErrors: [ClickHouseOutcome, string, RegExp][] = [
    [
      ClickHouseOutcome.AccessDenied,
      'Code: 497. Not enough privileges: READ ON URL',
      /^ClickHouse refused the statement: the service's main user does not have the privilege it needs\. Code: 497/,
    ],
    [
      ClickHouseOutcome.ConnectFailed,
      'Could not connect to ClickHouse at ch-proj.aivencloud.com:12691: connect ECONNREFUSED 203.0.113.7:12691',
      /^The connection to the ClickHouse service failed\. If it dropped after the statement was sent, the statement may still have run\./,
    ],
    [
      ClickHouseOutcome.TlsFailed,
      'TLS verification failed to ClickHouse at host:1: bad cert',
      /^TLS verification failed/,
    ],
    [
      ClickHouseOutcome.ReadonlyViolation,
      'Code: 164. Cannot execute query in readonly mode',
      /readonly mode/,
    ],
    [ClickHouseOutcome.AuthFailed, 'Code: 516. Authentication failed', /Code: 516/],
  ];

  it.each(otherErrors)('maps %s without retrying', async (outcome, message, expected) => {
    const code = /^Code: (\d+)/.exec(message)?.[1];
    runQuery.mockRejectedValueOnce(
      new ClickHouseError(outcome, message, code === undefined ? undefined : Number(code), 403)
    );

    const result = await call(writeTool(mockClient().client));

    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(text(result)).toMatch(expected);
    expect(text(result)).not.toMatch(/mcp_aiven_restricted|restricted role/i);
    expect(text(result)).not.toContain('203.0.113.7');
    expect(text(result)).not.toMatch(/may have been applied/);
    expect(text(result)).toContain(REQUEST_ID);
    expect(outcomeRecords()).toEqual([expect.stringContaining(`outcome=${outcome} `)]);
  });

  it('gives the query id and the query_log check on connect_failed, without the host or address', async () => {
    runQuery.mockRejectedValueOnce(
      new ClickHouseError(
        ClickHouseOutcome.ConnectFailed,
        'Could not connect to ClickHouse at ch-proj.aivencloud.com:12691: read ECONNRESET 203.0.113.7'
      )
    );

    const result = await call(writeTool(mockClient().client));

    const queryId = String(runQuery.mock.calls[0]?.[0].settings['query_id']);
    expect(text(result)).toContain(`Query id: ${queryId}`);
    expect(text(result)).toContain(`system.query_log WHERE query_id = '${queryId}'`);
    expect(text(result)).not.toMatch(/ch-proj\.aivencloud\.com|203\.0\.113\.7|ECONNRESET/);
  });

  it('never returns the password in any result text', async () => {
    const results: ToolResult[] = [];
    runQuery.mockResolvedValueOnce({ columns: [], rows: [], writtenRows: 1 });
    results.push(await call(writeTool(mockClient().client)));
    for (const [outcome, message] of [...otherErrors, [ClickHouseOutcome.Timeout, 'x'] as const]) {
      runQuery.mockRejectedValueOnce(new ClickHouseError(outcome, message));
      results.push(await call(writeTool(mockClient().client)));
    }
    for (const [, orgPolicy] of policyCases) {
      results.push(await call(writeTool(mockClient().client), {}, withPolicy(orgPolicy)));
    }

    for (const result of results) {
      expect(text(result)).not.toContain(PASSWORD);
    }
  });

  it('sends one request and writes one outcome line per call', async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    await call(writeTool(mockClient().client, 'http'));

    expect(sentSql()).toEqual(['INSERT INTO t VALUES (1)']);
    expect(runQuery.mock.calls[0]?.[0].settings).not.toHaveProperty('role');
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=success ms=')]);
    expect(outcomeRecords()[0]).toContain('transport=http');
  });
});

describe('createClickHouseCustomTools', () => {
  it.each(['stdio', 'http'] as const)('creates the read and the write tool for %s', (transport) => {
    const tools = createClickHouseCustomTools(mockClient().client, transport);

    expect(tools.map((t) => t.name)).toEqual(['aiven_clickhouse_read', 'aiven_clickhouse_write']);
    expect(tools.map((t) => t.definition.annotations.readOnlyHint)).toEqual([true, false]);
  });
});
