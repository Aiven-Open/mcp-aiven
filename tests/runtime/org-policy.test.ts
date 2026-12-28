import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import type { OrgMcpPolicy } from '../../src/org-policy.js';
import {
  CREATE_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  ServiceCategory,
  type ToolAnnotations,
  type ToolDefinition,
  type ToolResult,
} from '../../src/types.js';
import { z } from 'zod';

type OrgPolicyModule = typeof import('../../src/org-policy.js');
type ClientModule = typeof import('../../src/client.js');
type ErrorsModule = typeof import('../../src/errors.js');

const TOKEN = 'secret-token-abc123';

const READ_ONLY: OrgMcpPolicy = { organization_id: 'org1', mcp_enabled: true, mcp_read_only: true };
const WRITABLE: OrgMcpPolicy = { organization_id: 'org2', mcp_enabled: true, mcp_read_only: false };
const DISABLED_READ_ONLY: OrgMcpPolicy = {
  organization_id: 'org3',
  mcp_enabled: false,
  mcp_read_only: true,
};
const NO_AGENT_ACCESS: OrgMcpPolicy = {
  organization_id: 'org6',
  mcp_agent_access: false,
  mcp_enabled: true,
  mcp_read_only: false,
};
const DISABLED: OrgMcpPolicy = {
  organization_id: 'org4',
  mcp_enabled: false,
  mcp_read_only: false,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A real AivenClient whose HTTP calls go to `fetchMock`. openapi-fetch reads globalThis.fetch at construction. */
function clientWithFetch(fetchMock: (req: Request) => Promise<Response>): AivenClient {
  vi.stubGlobal('fetch', fetchMock);
  return new clientModule.AivenClient({
    token: undefined,
    readOnly: false,
    transport: 'http',
    categories: undefined,
    allowSecrets: false,
    writeAllowlist: undefined,
    mcpAcornSecret: undefined,
  });
}

function policyClient(): { client: AivenClient; get: ReturnType<typeof vi.fn> } {
  const get = vi.fn().mockResolvedValue({ organizations: [READ_ONLY] });
  return { client: { get } as unknown as AivenClient, get };
}

let policy: OrgPolicyModule;
let clientModule: ClientModule;
let errors: ErrorsModule;

beforeEach(async () => {
  // Fresh modules per test, so the cache starts empty (and AivenError is the same class everywhere).
  vi.resetModules();
  policy = await import('../../src/org-policy.js');
  clientModule = await import('../../src/client.js');
  errors = await import('../../src/errors.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('isReadOnlyByPolicy', () => {
  it.each<[string, OrgMcpPolicy[] | undefined, boolean]>([
    ['unknown policy', undefined, false],
    ['no organizations', [], false],
    ['one read-only organization', [READ_ONLY], true],
    ['one writable organization', [WRITABLE], false],
    ['mixed read-only and writable', [READ_ONLY, WRITABLE], false],
    ['all read-only', [READ_ONLY, { ...READ_ONLY, organization_id: 'org5' }], true],
    ['read-only org with MCP disabled plus a writable one', [DISABLED_READ_ONLY, WRITABLE], false],
    ['read-only org plus a read-only org with MCP disabled', [READ_ONLY, DISABLED_READ_ONLY], true],
    ['only MCP-disabled organizations', [DISABLED_READ_ONLY, DISABLED], false],
    ['read-only org plus a writable one without agent access', [READ_ONLY, NO_AGENT_ACCESS], true],
    ['only organizations without agent access', [NO_AGENT_ACCESS], false],
    [
      'agent access reported as true counts like before',
      [
        { ...READ_ONLY, mcp_agent_access: true },
        { ...WRITABLE, mcp_agent_access: true },
      ],
      false,
    ],
  ])('%s -> %s', (_name, policies, expected) => {
    expect(policy.isReadOnlyByPolicy(policies)).toBe(expected);
  });
});

describe('orgMcpDecision', () => {
  it.each<[string, OrgMcpPolicy[] | undefined, string, string]>([
    ['unknown policy', undefined, 'org2', 'unknown'],
    ['no organizations', [], 'org2', 'unknown'],
    ['organization not in the list', [READ_ONLY], 'org2', 'unknown'],
    ['writable', [READ_ONLY, WRITABLE], 'org2', 'allowed'],
    ['read-only', [READ_ONLY, WRITABLE], 'org1', 'read_only'],
    ['MCP disabled, read-only', [DISABLED_READ_ONLY], 'org3', 'mcp_disabled'],
    ['MCP disabled, writable', [DISABLED], 'org4', 'mcp_disabled'],
  ])('%s', (_name, policies, organizationId, expected) => {
    expect(policy.orgMcpDecision(policies, organizationId)).toBe(expected);
  });

  it.each<[string, OrgMcpPolicy[] | undefined, string, boolean]>([
    ['unknown policy', undefined, 'org4', false],
    ['organization not in the list', [DISABLED], 'org2', false],
    ['MCP enabled, writable', [WRITABLE, DISABLED], 'org2', false],
    ['MCP enabled, read-only', [READ_ONLY, DISABLED], 'org1', false],
    ['MCP disabled', [WRITABLE, DISABLED], 'org4', true],
    ['MCP disabled, read-only', [DISABLED_READ_ONLY], 'org3', true],
  ])('is McpDisabled only when known: %s', (_name, policies, organizationId, expected) => {
    expect(
      policy.orgMcpDecision(policies, organizationId) === policy.OrgMcpDecision.McpDisabled
    ).toBe(expected);
  });
});

describe('hasMcpDisabledOrg', () => {
  it.each<[string, OrgMcpPolicy[] | undefined, boolean]>([
    ['unknown policy', undefined, false],
    ['no organizations', [], false],
    ['all enabled', [READ_ONLY, WRITABLE], false],
    ['one disabled', [WRITABLE, DISABLED], true],
  ])('%s', (_name, policies, expected) => {
    expect(policy.hasMcpDisabledOrg(policies)).toBe(expected);
  });
});

describe('fetchMcpPolicyUncached', () => {
  it('returns the organizations on 200 and sends the token and client IP', async () => {
    const fetchMock = vi.fn((_req: Request) =>
      Promise.resolve(jsonResponse(200, { organizations: [READ_ONLY, WRITABLE] }))
    );
    const client = clientWithFetch(fetchMock);

    const result = await policy.fetchMcpPolicyUncached(client, {
      token: TOKEN,
      clientIp: '203.0.113.7',
    });

    expect(result).toEqual([READ_ONLY, WRITABLE]);
    const req = fetchMock.mock.calls[0]?.[0];
    expect(req?.method).toBe('GET');
    expect(req?.url).toMatch(/\/v1\/mcp\/policy$/);
    expect(req?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(req?.headers.get('X-MCP-Client-IP')).toBe('203.0.113.7');
  });

  it('keeps mcp_agent_access when the API reports it', async () => {
    const client = clientWithFetch(() =>
      Promise.resolve(jsonResponse(200, { organizations: [NO_AGENT_ACCESS] }))
    );

    expect(await policy.fetchMcpPolicyUncached(client, { token: TOKEN })).toEqual([
      NO_AGENT_ACCESS,
    ]);
  });

  it('returns undefined on 404 without logging', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(() =>
      Promise.resolve(jsonResponse(404, { message: 'Not Found' }))
    );

    expect(await policy.fetchMcpPolicyUncached(client, { token: TOKEN })).toBeUndefined();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<Response>]>([
    ['on 500', (): Promise<Response> => Promise.resolve(jsonResponse(500, { message: 'boom' }))],
    [
      'on 401',
      (): Promise<Response> => Promise.resolve(jsonResponse(401, { message: 'Invalid token' })),
    ],
    ['on a network error', (): Promise<Response> => Promise.reject(new TypeError('fetch failed'))],
  ])('returns undefined %s', async (_name, respond) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(
      await policy.fetchMcpPolicyUncached(clientWithFetch(respond), { token: TOKEN })
    ).toBeUndefined();
  });

  it('returns undefined when the API does not answer within 2 seconds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(
      (req) =>
        new Promise<Response>((_resolve, reject) => {
          req.signal.addEventListener('abort', () => {
            reject(new Error('aborted', { cause: req.signal.reason }));
          });
        })
    );

    const started = Date.now();
    expect(await policy.fetchMcpPolicyUncached(client, { token: TOKEN })).toBeUndefined();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(1_900);
    expect(elapsed).toBeLessThan(3_000);
  });

  it.each<[string, unknown]>([
    ['no organizations key', {}],
    ['organizations is not an array', { organizations: 'org1' }],
    [
      'an entry with a string boolean',
      { organizations: [{ ...READ_ONLY, mcp_read_only: 'true' }] },
    ],
    [
      'an entry missing organization_id',
      { organizations: [{ mcp_enabled: true, mcp_read_only: true }] },
    ],
  ])('returns undefined for a malformed body: %s', async (_name, body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(() => Promise.resolve(jsonResponse(200, body)));

    expect(await policy.fetchMcpPolicyUncached(client, { token: TOKEN })).toBeUndefined();
  });

  it('never writes the token to the log', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const failures = [
      (): Promise<Response> => Promise.resolve(jsonResponse(500, { message: 'boom' })),
      (): Promise<Response> => Promise.resolve(jsonResponse(401, { message: 'Invalid token' })),
      (): Promise<Response> => Promise.resolve(jsonResponse(200, { unexpected: true })),
      (): Promise<Response> => Promise.reject(new TypeError('fetch failed')),
    ];
    for (const failure of failures) {
      await policy.fetchMcpPolicyUncached(clientWithFetch(failure), { token: TOKEN });
    }

    const logged = [...errorLog.mock.calls, ...warnLog.mock.calls, ...infoLog.mock.calls]
      .flat()
      .map(String);
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) expect(line).not.toContain(TOKEN);
  });
});

describe('guardWriteTool', () => {
  const REQUEST_ID = 'req-guard-1';
  const READ_ONLY_TEXT =
    'An organization admin restricted MCP connections to read-only, so this tool was not run.';
  const UNKNOWN_TEXT =
    "The organization's MCP policy could not be confirmed, so this tool was not run.";

  function tool(name: string, annotations: ToolAnnotations): ToolDefinition {
    return {
      name,
      category: ServiceCategory.Core,
      definition: { title: name, description: name, inputSchema: z.object({}), annotations },
      handler: () => Promise.resolve({ content: [] }),
    };
  }

  const WRITE_TOOL = tool('aiven_service_update', CREATE_ANNOTATIONS);
  const READ_TOOL = tool('aiven_service_get', READ_ONLY_ANNOTATIONS);
  const FEEDBACK = tool('aiven_send_feedback', { ...CREATE_ANNOTATIONS, openWorldHint: true });

  function answering(status: number, body: unknown): ReturnType<typeof vi.fn> {
    return vi.fn((_req: Request) => Promise.resolve(jsonResponse(status, body)));
  }

  function resultText(result: ToolResult | undefined): string {
    const first = result?.content[0];
    return first?.type === 'text' ? first.text : '';
  }

  it('refuses a write tool when the organization is read-only, with the request id and one log line', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = answering(200, { organizations: [READ_ONLY, DISABLED] });
    const client = clientWithFetch(fetchMock);

    const guard = await policy.guardWriteTool(client, WRITE_TOOL, {
      token: TOKEN,
      clientIp: '203.0.113.7',
      requestId: REQUEST_ID,
    });

    expect(guard.refusal?.isError).toBe(true);
    expect(resultText(guard.refusal).startsWith(READ_ONLY_TEXT)).toBe(true);
    expect(resultText(guard.refusal)).toContain(`Request ID: ${REQUEST_ID}`);
    expect(errorLog.mock.calls.map((args) => String(args[0]))).toEqual([
      `mcp-aiven: aiven_service_update refused=org_read_only rid=${REQUEST_ID}`,
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const req = fetchMock.mock.calls[0]?.[0] as Request;
    expect(req.url).toMatch(/\/v1\/mcp\/policy$/);
    expect(req.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(req.headers.get('X-MCP-Client-IP')).toBe('203.0.113.7');
  });

  it('reads the policy on every write call, never from the cache', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let organizations = [WRITABLE];
    const fetchMock = vi.fn((_req: Request) =>
      Promise.resolve(jsonResponse(200, { organizations }))
    );
    const client = clientWithFetch(fetchMock);
    // Fill the cache with "writable", as building the tool list does.
    await policy.getMcpPolicyCached(client, { token: TOKEN });

    const before = await policy.guardWriteTool(client, WRITE_TOOL, { token: TOKEN });
    organizations = [READ_ONLY];
    const after = await policy.guardWriteTool(client, WRITE_TOOL, { token: TOKEN });

    expect(before.refusal).toBeUndefined();
    expect(before.policy).toEqual({ status: 'known', policies: [WRITABLE] });
    expect(resultText(after.refusal).startsWith(READ_ONLY_TEXT)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses the same rule as the tool list: allowed while one MCP-enabled organization is writable', async () => {
    const client = clientWithFetch(answering(200, { organizations: [READ_ONLY, WRITABLE] }));

    const guard = await policy.guardWriteTool(client, WRITE_TOOL, { token: TOKEN });

    expect(guard.refusal).toBeUndefined();
    expect(guard.policy).toEqual({ status: 'known', policies: [READ_ONLY, WRITABLE] });
  });

  it('makes no policy request for a read tool or the feedback tool', async () => {
    const fetchMock = answering(200, { organizations: [READ_ONLY] });
    const client = clientWithFetch(fetchMock);

    expect(await policy.guardWriteTool(client, READ_TOOL, { token: TOKEN })).toEqual({});
    expect(await policy.guardWriteTool(client, FEEDBACK, { token: TOKEN })).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(policy.isOrgGuardedTool(READ_TOOL)).toBe(false);
    expect(policy.isOrgGuardedTool(FEEDBACK)).toBe(false);
    expect(policy.isOrgGuardedTool(WRITE_TOOL)).toBe(true);
  });

  it('allows the call when the API has no policy endpoint (404)', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(answering(404, { message: 'Not Found' }));

    const guard = await policy.guardWriteTool(client, WRITE_TOOL, { token: TOKEN });

    expect(guard).toEqual({ policy: { status: 'no_endpoint', policies: undefined } });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it.each<[string, number, unknown]>([
    ['500', 500, { message: 'boom' }],
    ['401', 401, { message: 'Invalid token' }],
    ['a malformed body', 200, { unexpected: true }],
    ['a network error', 0, undefined],
  ])('refuses the call when the policy read fails with %s', async (_name, status, body) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(() =>
      status === 0
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(jsonResponse(status, body))
    );

    const guard = await policy.guardWriteTool(client, WRITE_TOOL, {
      token: TOKEN,
      requestId: REQUEST_ID,
    });

    expect(guard.policy).toEqual({ status: 'failed', policies: undefined });
    expect(guard.refusal?.isError).toBe(true);
    expect(resultText(guard.refusal).startsWith(UNKNOWN_TEXT)).toBe(true);
    expect(resultText(guard.refusal)).toContain(`Request ID: ${REQUEST_ID}`);
    expect(errorLog.mock.calls.map((args) => String(args[0]))).toContain(
      `mcp-aiven: aiven_service_update refused=policy_unknown rid=${REQUEST_ID}`
    );
    for (const line of errorLog.mock.calls.flat().map(String)) expect(line).not.toContain(TOKEN);
  });

  it('writes rid=- when the call has no request id', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = clientWithFetch(answering(200, { organizations: [READ_ONLY] }));

    const guard = await policy.guardWriteTool(client, WRITE_TOOL, { token: TOKEN });

    expect(resultText(guard.refusal)).toBe(READ_ONLY_TEXT);
    expect(errorLog).toHaveBeenCalledWith(
      'mcp-aiven: aiven_service_update refused=org_read_only rid=-'
    );
  });
});

describe('getMcpPolicyCached', () => {
  it('serves a cached result within 60 seconds', async () => {
    vi.useFakeTimers();
    const { client, get } = policyClient();

    expect(await policy.getMcpPolicyCached(client, { token: TOKEN })).toEqual([READ_ONLY]);
    vi.advanceTimersByTime(59_000);
    expect(await policy.getMcpPolicyCached(client, { token: TOKEN })).toEqual([READ_ONLY]);

    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not cache without a token', async () => {
    const { client, get } = policyClient();

    expect(await policy.getMcpPolicyCached(client, { token: undefined })).toEqual([READ_ONLY]);
    expect(await policy.getMcpPolicyCached(client, { token: undefined })).toEqual([READ_ONLY]);

    expect(get).toHaveBeenCalledTimes(2);
  });

  it('fetches again after 60 seconds', async () => {
    vi.useFakeTimers();
    const { client, get } = policyClient();

    await policy.getMcpPolicyCached(client, { token: TOKEN });
    vi.advanceTimersByTime(60_001);
    await policy.getMcpPolicyCached(client, { token: TOKEN });

    expect(get).toHaveBeenCalledTimes(2);
  });

  it('keeps different tokens apart', async () => {
    const get = vi.fn((_path: string, opts: { token: string }) =>
      Promise.resolve({ organizations: opts.token === 'token-a' ? [READ_ONLY] : [WRITABLE] })
    );
    const client = { get } as unknown as AivenClient;

    expect(await policy.getMcpPolicyCached(client, { token: 'token-a' })).toEqual([READ_ONLY]);
    expect(await policy.getMcpPolicyCached(client, { token: 'token-b' })).toEqual([WRITABLE]);
    expect(await policy.getMcpPolicyCached(client, { token: 'token-a' })).toEqual([READ_ONLY]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight request per token', async () => {
    let respond: (body: unknown) => void = () => {};
    const get = vi.fn(() => new Promise((resolve) => (respond = resolve)));
    const client = { get } as unknown as AivenClient;

    const first = policy.getMcpPolicyCached(client, { token: TOKEN });
    const second = policy.getMcpPolicyCached(client, { token: TOKEN });
    respond({ organizations: [READ_ONLY] });

    expect(await first).toEqual([READ_ONLY]);
    expect(await second).toEqual([READ_ONLY]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('caches an unknown result too', async () => {
    const get = vi.fn().mockRejectedValue(new errors.AivenError(404, 'Not Found'));
    const client = { get } as unknown as AivenClient;

    expect(await policy.getMcpPolicyCached(client, { token: TOKEN })).toBeUndefined();
    expect(await policy.getMcpPolicyCached(client, { token: TOKEN })).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('drops the oldest entry when 1000 tokens are cached', async () => {
    const { client, get } = policyClient();

    for (let i = 0; i <= 1_000; i++)
      await policy.getMcpPolicyCached(client, { token: `token-${i}` });
    expect(get).toHaveBeenCalledTimes(1_001);

    await policy.getMcpPolicyCached(client, { token: 'token-1000' });
    await policy.getMcpPolicyCached(client, { token: 'token-1' });
    expect(get).toHaveBeenCalledTimes(1_001);

    await policy.getMcpPolicyCached(client, { token: 'token-0' });
    expect(get).toHaveBeenCalledTimes(1_002);
  });

  it('keys the cache by a hash of the token, never the token itself', async () => {
    const mapSet = vi.spyOn(Map.prototype, 'set');
    const { client } = policyClient();

    await policy.getMcpPolicyCached(client, { token: TOKEN });

    const keys = mapSet.mock.calls.map(([key]) => String(key));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(keys[0]).not.toContain(TOKEN);
  });
});
