/** What the unit tests of both ClickHouse tools share: a fake Aiven API and result readers. */
import { vi } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { PolicyRead, type McpPolicyResult, type OrgMcpPolicy } from '../../src/org-policy.js';
import type { HandlerContext, ToolDefinition, ToolResult } from '../../src/types.js';
import type { ClickHouseService } from '../../src/tools/clickhouse/endpoint.js';

export const PASSWORD = 'AVNS_secret123';
export const REQUEST_ID = 'req-123';
export const ORG = 'org-owner';

export const RUNNING_SERVICE: ClickHouseService = {
  service_type: 'clickhouse',
  state: 'RUNNING',
  project_vpc_id: null,
  components: [
    {
      component: 'clickhouse_https',
      host: 'ch-proj.aivencloud.com',
      port: 12691,
      route: 'dynamic',
      usage: 'primary',
    },
  ],
  service_uri_params: { user: 'avnadmin', password: PASSWORD },
};

/** The policy of an organization with MCP enabled and writes allowed. */
export const WRITABLE: OrgMcpPolicy = {
  organization_id: ORG,
  mcp_enabled: true,
  mcp_read_only: false,
};

/** What the write guard hands the write tool when it allowed the call. */
export const GUARD_ALLOWED: McpPolicyResult = { status: PolicyRead.Known, policies: [WRITABLE] };

/** The answer the fake Aiven API gives for each path; an Error as `project` or `policy` is thrown. */
export interface Api {
  project?: unknown;
  policy?: unknown;
  service?: unknown;
}

export function mockClient(api: Api = {}): { client: AivenClient; get: ReturnType<typeof vi.fn> } {
  const answers: Record<string, unknown> = {
    '/project/proj': api.project ?? { project: { organization_id: ORG } },
    '/mcp/policy': api.policy ?? { organizations: [WRITABLE] },
    '/project/proj/service/ch': { service: api.service ?? RUNNING_SERVICE },
  };
  const get = vi.fn((path: string) => {
    const answer = answers[path];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return { client: { get } as unknown as AivenClient, get };
}

/** The API paths requested so far, in order. */
export function paths(get: ReturnType<typeof vi.fn>): unknown[] {
  return get.mock.calls.map(([path]) => path as unknown);
}

/** Parses through the input schema first, as the MCP SDK does, so defaults are applied. */
export async function callTool(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  context: HandlerContext = { token: 'tok', requestId: REQUEST_ID }
): Promise<ToolResult> {
  const input = tool.definition.inputSchema.parse({
    project: 'proj',
    service_name: 'ch',
    reasoning: 'test',
    ...params,
  });
  return tool.handler(input, context);
}

export function text(result: ToolResult): string {
  const first = result.content[0];
  return first?.type === 'text' ? first.text : '';
}

export function payload(result: ToolResult): unknown {
  const match = text(result).match(
    /<untrusted-aiven-response-[^>]+>\n([\s\S]*?)\n<\/untrusted-aiven-response-/
  );
  if (!match) throw new Error('no untrusted boundary in result');
  return JSON.parse(match[1] ?? '');
}
