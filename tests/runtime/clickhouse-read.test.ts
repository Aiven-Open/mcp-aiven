import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { AivenError } from '../../src/errors.js';
import { getMcpPolicyCached } from '../../src/org-policy.js';
import {
  ClickHouseOutcome,
  READ_ONLY_ANNOTATIONS,
  type HandlerContext,
  type ToolDefinition,
  type ToolResult,
} from '../../src/types.js';
import { ClickHouseError, runClickHouseQuery } from '../../src/tools/clickhouse/client.js';
import { createClickHouseCustomTools } from '../../src/tools/clickhouse/handlers.js';
import { buildReadSettings } from '../../src/tools/clickhouse/read-handler.js';
import {
  ORG,
  PASSWORD,
  REQUEST_ID,
  RUNNING_SERVICE,
  WRITABLE,
  callTool,
  mockClient,
  paths,
  payload,
  text,
  type Api,
} from '../support/clickhouse-tool.js';

vi.mock('../../src/tools/clickhouse/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/tools/clickhouse/client.js')>();
  return { ...actual, runClickHouseQuery: vi.fn() };
});

// The real cache would carry a policy from one test into the next, since every call uses one token.
vi.mock('../../src/org-policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/org-policy.js')>();
  return { ...actual, getMcpPolicyCached: vi.fn(actual.fetchMcpPolicyUncached) };
});

const runQuery = vi.mocked(runClickHouseQuery);
const cachedPolicy = vi.mocked(getMcpPolicyCached);

function readTool(client: AivenClient, transport: 'stdio' | 'http' = 'stdio'): ToolDefinition {
  const [tool] = createClickHouseCustomTools(client, transport);
  if (!tool) throw new Error('aiven_clickhouse_read not created');
  return tool;
}

function call(
  tool: ToolDefinition,
  params: Record<string, unknown> = {},
  context?: HandlerContext
): Promise<ToolResult> {
  return callTool(tool, { query: 'SELECT 1', ...params }, context);
}

let consoleError: MockInstance<typeof console.error>;

function outcomeRecords(): string[] {
  return consoleError.mock.calls
    .map((args) => String(args[0]))
    .filter((line) => line.startsWith('mcp-aiven: aiven_clickhouse_read outcome='));
}

beforeEach(() => {
  runQuery.mockReset();
  cachedPolicy.mockClear();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('buildReadSettings', () => {
  it('asks for one extra row and sets the read-only settings', () => {
    expect(
      buildReadSettings({ limit: 100, offset: 20, database: 'analytics', logComment: 'tag' })
    ).toEqual({
      readonly: 1,
      limit: 101,
      offset: 20,
      max_execution_time: 25,
      cancel_http_readonly_queries_on_client_close: 1,
      log_comment: 'tag',
      database: 'analytics',
    });
  });

  it('leaves database out when not given', () => {
    expect(
      buildReadSettings({ limit: 1, offset: 0, database: undefined, logComment: 'tag' })
    ).not.toHaveProperty('database');
  });
});

describe('aiven_clickhouse_read', () => {
  it('is read-only, so it stays listed under read_only=true', () => {
    expect(readTool(mockClient().client).definition.annotations).toEqual(READ_ONLY_ANNOTATIONS);
  });

  it('refuses a write statement without calling the API or ClickHouse', async () => {
    const { client, get } = mockClient();
    const result = await call(readTool(client), { query: 'INSERT INTO t VALUES (1)' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Only read statements are allowed/);
    expect(get).not.toHaveBeenCalled();
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=blocked_statement')]);
  });

  it('fetches the service with secrets and sends exactly the read settings', async () => {
    const { client, get } = mockClient();
    runQuery.mockResolvedValue({ columns: [], rows: [] });

    await call(readTool(client), { database: 'analytics', limit: 10, offset: 30 });

    expect(paths(get)).toEqual(['/mcp/policy', '/project/proj/service/ch']);

    expect(get).toHaveBeenCalledWith(
      '/project/proj/service/ch',
      expect.objectContaining({ token: 'tok', query: { include_secrets: true } })
    );
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(runQuery.mock.calls[0]?.[0]).toMatchObject({
      target: { host: 'ch-proj.aivencloud.com', port: 12691, user: 'avnadmin', password: PASSWORD },
      sql: 'SELECT 1',
      settings: buildReadSettings({
        limit: 10,
        offset: 30,
        database: 'analytics',
        logComment: `mcp-aiven aiven_clickhouse_read ${REQUEST_ID}`,
      }),
      timeoutMs: 30_000,
      maxResponseBytes: 8 * 1024 * 1024,
    });
  });

  it('uses limit 100 and offset 0 by default', async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    await call(readTool(mockClient().client));
    expect(runQuery.mock.calls[0]?.[0].settings).toMatchObject({ limit: 101, offset: 0 });
  });

  it('cuts the extra row and reports hasMore', async () => {
    const columns = [{ name: 'n', type: 'UInt64' }];
    runQuery.mockResolvedValue({ columns, rows: [['1'], ['2'], ['3']] });

    const result = await call(readTool(mockClient().client), { limit: 2 });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({ columns, rows: [['1'], ['2']], rowCount: 2, hasMore: true });
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=success')]);
  });

  it('reports hasMore false when no extra row came back', async () => {
    runQuery.mockResolvedValue({ columns: [{ name: 'n', type: 'UInt8' }], rows: [[1], [2]] });
    const result = await call(readTool(mockClient().client), { limit: 2 });
    expect(payload(result)).toMatchObject({ rows: [[1], [2]], rowCount: 2, hasMore: false });
  });

  it('rejects a database name that is not a plain identifier', () => {
    const tool = readTool(mockClient().client);
    expect(() =>
      tool.definition.inputSchema.parse({
        project: 'p',
        service_name: 's',
        query: 'SELECT 1',
        reasoning: 'r',
        database: 'db; DROP',
      })
    ).toThrow();
  });

  const disabledFor = (organization_id: string): Api => ({
    policy: { organizations: [{ ...WRITABLE, organization_id, mcp_enabled: false }] },
  });

  it('refuses when MCP is disabled for the organization, before fetching the service', async () => {
    const { client, get } = mockClient(disabledFor(ORG));

    const result = await call(readTool(client));

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(
      /^An organization admin has disabled MCP connections for this organization, so the query was not run\./
    );
    expect(text(result)).toContain(REQUEST_ID);
    expect(paths(get)).toEqual(['/mcp/policy', '/project/proj']);
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=policy_mcp_disabled ')]);
  });

  it.each<[string, Api]>([
    ['the policy endpoint is missing (404)', { policy: new AivenError(404, 'Not Found') }],
    ['the policy cannot be read', { policy: new AivenError(500, 'boom') }],
    ['the policy body is malformed', { policy: { nope: true } }],
    ['the organization is not in the policy', { policy: { organizations: [] } }],
    ['MCP is disabled only for another organization', disabledFor('other')],
    [
      'the organization is read-only',
      { policy: { organizations: [{ ...WRITABLE, mcp_read_only: true }] } },
    ],
    [
      'the project cannot be read',
      { ...disabledFor('other'), project: new AivenError(403, 'Forbidden') },
    ],
  ])('runs the read when %s', async (_name, api) => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });

    const result = await call(readTool(mockClient(api).client));

    expect(result.isError).toBeUndefined();
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=success ')]);
  });

  it('reads the policy with the caller token, or without one on stdio', async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    await call(readTool(mockClient().client));
    expect(cachedPolicy).toHaveBeenCalledTimes(1);
    expect(cachedPolicy).toHaveBeenCalledWith(expect.anything(), {
      token: 'tok',
      clientIp: undefined,
    });

    cachedPolicy.mockClear();
    const { client, get } = mockClient();
    await call(readTool(client), {}, { requestId: REQUEST_ID });
    expect(cachedPolicy).toHaveBeenCalledWith(expect.anything(), {
      token: undefined,
      clientIp: undefined,
    });
    expect(paths(get)).toEqual(['/mcp/policy', '/project/proj/service/ch']);
  });

  it('returns the API error when the service cannot be fetched', async () => {
    const { client, get } = mockClient();
    get.mockRejectedValue(new AivenError(404, 'Service not found'));

    const result = await call(readTool(client));

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Aiven API Error (404)');
    expect(runQuery).not.toHaveBeenCalled();
    expect(outcomeRecords()).toEqual([expect.stringContaining('outcome=api_error')]);
  });

  const endpointCases: [string, unknown, 'stdio' | 'http', RegExp][] = [
    [
      'wrong_service_type',
      { ...RUNNING_SERVICE, service_type: 'pg' },
      'stdio',
      /not an Aiven for ClickHouse service/,
    ],
    ['not_running', { ...RUNNING_SERVICE, state: 'POWEROFF' }, 'stdio', /not running/],
    [
      'no_credentials',
      { ...RUNNING_SERVICE, service_uri_params: { user: 'avnadmin', password: '[REDACTED]' } },
      'stdio',
      /cannot read service credentials/,
    ],
    ['private_network', { ...RUNNING_SERVICE, project_vpc_id: 'vpc-1' }, 'http', /private network/],
    [
      'no_endpoint',
      { ...RUNNING_SERVICE, components: [] },
      'stdio',
      /no usable ClickHouse HTTPS endpoint/,
    ],
  ];

  it.each(endpointCases)(
    'returns %s without running the query',
    async (outcome, service, transport, message) => {
      const result = await call(readTool(mockClient({ service }).client, transport));

      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(message);
      expect(runQuery).not.toHaveBeenCalled();
      expect(outcomeRecords()).toEqual([expect.stringContaining(`outcome=${outcome} `)]);
    }
  );

  const clientCases: [ClickHouseOutcome, string, RegExp][] = [
    [
      ClickHouseOutcome.ConnectFailed,
      `Could not connect to ClickHouse at ch-proj.aivencloud.com:12691: connect ECONNREFUSED 203.0.113.7:12691`,
      /^The MCP server could not connect to the ClickHouse service\./,
    ],
    [ClickHouseOutcome.Timeout, 'ClickHouse query did not finish within 30000 ms', /Narrow it/],
    [ClickHouseOutcome.AuthFailed, 'Code: 516. Authentication failed', /Code: 516/],
    [ClickHouseOutcome.SqlError, 'Code: 60. Unknown table default.nope', /Unknown table/],
    [
      ClickHouseOutcome.TlsFailed,
      'TLS verification failed to ClickHouse at host:1: bad cert',
      /TLS verification failed/,
    ],
    [ClickHouseOutcome.TooLarge, 'ClickHouse response is larger than 8388608 bytes', /larger than/],
    [
      ClickHouseOutcome.QueryFailed,
      'Code: 241. DB::Exception: Memory limit (total) exceeded',
      /^The query failed\. ClickHouse returned an error: Code: 241\./,
    ],
  ];

  it.each(clientCases)(
    'maps the %s client error to a tool error',
    async (outcome, message, expected) => {
      runQuery.mockRejectedValue(new ClickHouseError(outcome, message));

      const result = await call(readTool(mockClient().client));

      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(expected);
      expect(text(result)).not.toContain('203.0.113.7');
      expect(text(result)).toContain(REQUEST_ID);
      expect(outcomeRecords()).toEqual([expect.stringContaining(`outcome=${outcome} `)]);
    }
  );

  it('records the outcome with duration, transport and request id but no query or names', async () => {
    runQuery.mockResolvedValue({ columns: [], rows: [] });
    await call(readTool(mockClient().client, 'http'), { query: 'SELECT secret_column FROM t' });

    const [record] = outcomeRecords();
    expect(record).toMatch(
      /^mcp-aiven: aiven_clickhouse_read outcome=success ms=\d+ transport=http rid=req-123$/
    );
    expect(record).not.toMatch(/secret_column|proj|ch-proj/);
  });

  it('never returns the password in any result text', async () => {
    const results: ToolResult[] = [];
    runQuery.mockResolvedValueOnce({ columns: [{ name: 'x', type: 'String' }], rows: [['ok']] });
    results.push(await call(readTool(mockClient().client)));
    for (const [outcome, message] of clientCases) {
      runQuery.mockRejectedValueOnce(new ClickHouseError(outcome, message));
      results.push(await call(readTool(mockClient().client)));
    }
    for (const [, service, transport] of endpointCases) {
      results.push(await call(readTool(mockClient({ service }).client, transport)));
    }

    for (const result of results) {
      expect(text(result)).not.toContain(PASSWORD);
    }
  });
});
