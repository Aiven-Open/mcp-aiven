/**
 * End-to-end tool-list tests for the organization read-only policy. They start the real server
 * (src/index.ts, stdio and hosted HTTP) against a fake Aiven API that serves GET /v1/mcp/policy.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const TSX = 'node_modules/.bin/tsx';
const ENTRY = 'src/index.ts';
const WRITE_TOOL = 'aiven_kafka_topic_create';
const CONNECTION_INFO_TOOL = 'aiven_service_connection_info';
const CLICKHOUSE_READ_TOOL = 'aiven_clickhouse_read';
const CLICKHOUSE_WRITE_TOOL = 'aiven_clickhouse_write';
const OPENSEARCH_READ_TOOL = 'aiven_opensearch_read';
const OPENSEARCH_WRITE_TOOL = 'aiven_opensearch_write';

const ORG_READ_ONLY = { organization_id: 'org1', mcp_enabled: true, mcp_read_only: true };
const ORG_WRITABLE = { organization_id: 'org2', mcp_enabled: true, mcp_read_only: false };

interface PolicyAnswer {
  status: number;
  body: unknown;
}

/**
 * Fake Aiven API: answers the MCP policy endpoint and counts calls per Authorization header.
 * It also serves one project, owned by the read-only organization, and records every other request.
 */
let api: Server;
let apiOrigin: string;
let policyAnswer: PolicyAnswer;
let policyCalls: string[];
let otherCalls: string[];

const PROJECT = 'proj-org1';
const READ_ONLY_TEXT =
  'An organization admin restricted MCP connections to read-only, so this tool was not run.';
const POLICY_UNKNOWN_TEXT =
  "The organization's MCP policy could not be confirmed, so this tool was not run.";
const WRITE_ARGS = {
  project: PROJECT,
  service_name: 'kafka-1',
  topic_name: 'orders',
  partitions: 1,
  replication: 3,
};
const CLICKHOUSE_WRITE_ARGS = {
  project: PROJECT,
  service_name: 'ch',
  query: 'INSERT INTO t VALUES (1)',
  reasoning: 'test',
};

beforeAll(async () => {
  api = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/mcp/policy') {
      policyCalls.push(req.headers.authorization ?? '');
      res.writeHead(policyAnswer.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(policyAnswer.body));
      return;
    }
    otherCalls.push(`${req.method ?? ''} ${req.url ?? ''}`);
    if (req.method === 'GET' && req.url === `/v1/project/${PROJECT}`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ project: { organization_id: ORG_READ_ONLY.organization_id } }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not Found' }));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiOrigin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) =>
    api.close(() => {
      resolve();
    })
  );
});

beforeEach(() => {
  policyAnswer = { status: 404, body: { message: 'Not Found' } };
  policyCalls = [];
  otherCalls = [];
});

function resultText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
}

function serverEnv(extra: Record<string, string>): Record<string, string> {
  return { ...getDefaultEnvironment(), AIVEN_API_ORIGIN: apiOrigin, ...extra };
}

interface Connected {
  toolNames: string[];
  instructions: string;
  client: Client;
}

async function connectStdio(env: Record<string, string>): Promise<Connected> {
  const client = new Client({ name: 'org-policy-test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: TSX,
      args: [ENTRY],
      env: serverEnv({ AIVEN_TOKEN: 'stdio-token', ...env }),
      stderr: 'ignore',
    })
  );
  const { tools } = await client.listTools();
  return {
    toolNames: tools.map((t) => t.name),
    instructions: client.getInstructions() ?? '',
    client,
  };
}

async function withStdio(
  env: Record<string, string>,
  check: (c: Connected) => void | Promise<void>
): Promise<void> {
  const connected = await connectStdio(env);
  try {
    await check(connected);
  } finally {
    await connected.client.close();
  }
}

describe('stdio: organization read-only policy', () => {
  it('hides write tools, uses the organization text, and refuses connection info', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

    await withStdio(
      { AIVEN_ALLOW_SECRETS: 'true' },
      async ({ toolNames, instructions, client }) => {
        expect(policyCalls).toEqual(['Bearer stdio-token']);
        expect(toolNames).not.toContain(WRITE_TOOL);
        expect(toolNames).toContain('aiven_project_list');
        expect(toolNames).toContain(CONNECTION_INFO_TOOL);

        expect(instructions).toContain(
          'organization admin restricted MCP connections to read-only'
        );
        expect(instructions).not.toContain('read_only=true');
        expect(instructions).not.toContain('AIVEN_READ_ONLY');

        const result = await client.callTool({
          name: CONNECTION_INFO_TOOL,
          arguments: { project: 'p', service_name: 's' },
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain('Disabled while read_only is active');
      }
    );
  });

  it('ignores the write allowlist when the organization restricts MCP to read-only', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

    await withStdio(
      { AIVEN_READ_ONLY: 'true', AIVEN_WRITE_ALLOWLIST: WRITE_TOOL },
      ({ toolNames, instructions }) => {
        expect(toolNames).not.toContain(WRITE_TOOL);
        expect(instructions).toContain(
          'organization admin restricted MCP connections to read-only'
        );
        expect(instructions).not.toContain(WRITE_TOOL);
      }
    );
  });

  it('keeps the full tool list when the policy is mixed or unknown', async () => {
    policyAnswer = { status: 404, body: { message: 'Not Found' } };
    const unknown = await connectStdio({});
    await unknown.client.close();

    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY, ORG_WRITABLE] } };
    const mixed = await connectStdio({});
    await mixed.client.close();

    expect(unknown.toolNames).toContain(WRITE_TOOL);
    expect(mixed.toolNames).toEqual(unknown.toolNames);
    expect(mixed.instructions).toEqual(unknown.instructions);
    expect(mixed.instructions).not.toContain('READ-ONLY');
  });

  // One server start per case: several starts in one test do not fit the default timeout on CI.
  it.each([
    {
      name: 'by default',
      organization: ORG_WRITABLE,
      env: {},
      listed: [
        CLICKHOUSE_READ_TOOL,
        CLICKHOUSE_WRITE_TOOL,
        OPENSEARCH_READ_TOOL,
        OPENSEARCH_WRITE_TOOL,
        WRITE_TOOL,
      ],
      hidden: [],
    },
    {
      name: 'with AIVEN_READ_ONLY',
      organization: ORG_WRITABLE,
      env: { AIVEN_READ_ONLY: 'true' },
      listed: [CLICKHOUSE_READ_TOOL, OPENSEARCH_READ_TOOL],
      hidden: [CLICKHOUSE_WRITE_TOOL, OPENSEARCH_WRITE_TOOL],
    },
    {
      name: 'with AIVEN_READ_ONLY and the write tool allow-listed',
      organization: ORG_WRITABLE,
      env: { AIVEN_READ_ONLY: 'true', AIVEN_WRITE_ALLOWLIST: CLICKHOUSE_WRITE_TOOL },
      listed: [CLICKHOUSE_WRITE_TOOL],
      hidden: [WRITE_TOOL],
    },
    {
      name: 'with the clickhouse scope',
      organization: ORG_WRITABLE,
      env: { AIVEN_SERVICES_SCOPE: 'clickhouse' },
      listed: [CLICKHOUSE_READ_TOOL, CLICKHOUSE_WRITE_TOOL],
      hidden: [OPENSEARCH_READ_TOOL, OPENSEARCH_WRITE_TOOL, WRITE_TOOL],
    },
    {
      name: 'with the opensearch scope',
      organization: ORG_WRITABLE,
      env: { AIVEN_SERVICES_SCOPE: 'opensearch' },
      listed: [OPENSEARCH_READ_TOOL, OPENSEARCH_WRITE_TOOL],
      hidden: [CLICKHOUSE_READ_TOOL, CLICKHOUSE_WRITE_TOOL, WRITE_TOOL],
    },
    {
      name: 'with the kafka scope',
      organization: ORG_WRITABLE,
      env: { AIVEN_SERVICES_SCOPE: 'kafka' },
      listed: [WRITE_TOOL],
      hidden: [
        CLICKHOUSE_READ_TOOL,
        CLICKHOUSE_WRITE_TOOL,
        OPENSEARCH_READ_TOOL,
        OPENSEARCH_WRITE_TOOL,
      ],
    },
    {
      name: 'in a read-only organization',
      organization: ORG_READ_ONLY,
      env: {},
      listed: [CLICKHOUSE_READ_TOOL, OPENSEARCH_READ_TOOL],
      hidden: [CLICKHOUSE_WRITE_TOOL, OPENSEARCH_WRITE_TOOL],
    },
  ])(
    'treats the ClickHouse and OpenSearch tools like every other tool: $name',
    async ({ organization, env, listed, hidden }) => {
      policyAnswer = { status: 200, body: { organizations: [organization] } };
      await withStdio(env, ({ toolNames }) => {
        expect(toolNames).toEqual(expect.arrayContaining(listed));
        for (const tool of hidden) expect(toolNames).not.toContain(tool);
      });
    }
  );
});

describe('stdio: write guard on every call', () => {
  it('refuses a write tool once the organization turns read-only, without calling the API', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };

    await withStdio({}, async ({ toolNames, client }) => {
      expect(toolNames).toContain(WRITE_TOOL);
      policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

      const result = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

      expect(result.isError).toBe(true);
      expect(resultText(result).startsWith(READ_ONLY_TEXT)).toBe(true);
      expect(resultText(result)).toMatch(/Request ID: \S+/);
      expect(otherCalls).toEqual([]);
      // Once for the tool list at startup, once for the call, both with the configured token.
      expect(policyCalls).toEqual(['Bearer stdio-token', 'Bearer stdio-token']);
    });
  });

  it('refuses an allow-listed write tool too', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };

    await withStdio(
      { AIVEN_READ_ONLY: 'true', AIVEN_WRITE_ALLOWLIST: WRITE_TOOL },
      async ({ toolNames, client }) => {
        expect(toolNames).toContain(WRITE_TOOL);
        policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

        const result = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

        expect(result.isError).toBe(true);
        expect(resultText(result).startsWith(READ_ONLY_TEXT)).toBe(true);
        expect(otherCalls).toEqual([]);
      }
    );
  });

  it('makes no policy request for a read tool', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

    await withStdio({}, async ({ client }) => {
      await client.callTool({ name: 'aiven_project_get', arguments: { project: PROJECT } });

      expect(otherCalls).toEqual([`GET /v1/project/${PROJECT}`]);
      expect(policyCalls).toHaveLength(1);
    });
  });

  it('runs the write tool when the API has no policy endpoint, and refuses it when the policy read fails', async () => {
    await withStdio({}, async ({ client }) => {
      const allowed = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

      expect(resultText(allowed)).not.toContain('was not run');
      expect(otherCalls).toEqual([`POST /v1/project/${PROJECT}/service/kafka-1/topic`]);

      policyAnswer = { status: 500, body: { message: 'boom' } };
      otherCalls = [];
      const refused = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

      expect(refused.isError).toBe(true);
      expect(resultText(refused).startsWith(POLICY_UNKNOWN_TEXT)).toBe(true);
      expect(otherCalls).toEqual([]);
    });
  });

  it('reads the policy once per ClickHouse write and leaves the project decision to the tool', async () => {
    // Mixed organizations do not make the user read-only, so the guard lets the call through;
    // the project belongs to the read-only one, so the tool refuses with its own text.
    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY, ORG_WRITABLE] } };

    await withStdio({}, async ({ client }) => {
      const result = await client.callTool({
        name: CLICKHOUSE_WRITE_TOOL,
        arguments: CLICKHOUSE_WRITE_ARGS,
      });

      expect(result.isError).toBe(true);
      expect(
        resultText(result).startsWith(
          'An organization admin restricted MCP connections to read-only, so the write was not sent.'
        )
      ).toBe(true);
      expect(otherCalls).toEqual([`GET /v1/project/${PROJECT}`]);
      expect(policyCalls).toHaveLength(2);
    });
  });

  it('refuses a ClickHouse write with the guard text when every organization is read-only', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };

    await withStdio({}, async ({ client }) => {
      policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };

      const result = await client.callTool({
        name: CLICKHOUSE_WRITE_TOOL,
        arguments: CLICKHOUSE_WRITE_ARGS,
      });

      expect(result.isError).toBe(true);
      expect(resultText(result).startsWith(READ_ONLY_TEXT)).toBe(true);
      expect(otherCalls).toEqual([]);
      expect(policyCalls).toHaveLength(2);
    });
  });
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) =>
    probe.close(() => {
      resolve();
    })
  );
  return port;
}

async function startHosted(port: number): Promise<ChildProcess> {
  const child = spawn(TSX, [ENTRY], {
    env: serverEnv({ MCP_TRANSPORT: 'http', PORT: String(port) }),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    child.stderr.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('HTTP listening')) resolve();
    });
    child.on('exit', (code) => {
      reject(new Error(`hosted server exited early (${String(code)})`));
    });
  });
  return child;
}

interface HostedConnection {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

/** With `elicitation`, the server keeps a session whose tool list is built once, at initialize. */
async function connectHosted(
  port: number,
  token: string,
  options: { query?: string; elicitation?: boolean } = {}
): Promise<HostedConnection> {
  const client = new Client(
    { name: 'org-policy-test', version: '1.0.0' },
    { capabilities: options.elicitation ? { elicitation: {} } : {} }
  );
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp${options.query ?? ''}`),
    { requestInit: { headers: { Authorization: `Bearer ${token}` } } }
  );
  await client.connect(transport);
  return { client, transport };
}

async function listHostedTools(port: number, token: string, query = ''): Promise<Connected> {
  const { client } = await connectHosted(port, token, { query });
  const { tools } = await client.listTools();
  const connected = {
    toolNames: tools.map((t) => t.name),
    instructions: client.getInstructions() ?? '',
    client,
  };
  await client.close();
  return connected;
}

describe('hosted: organization read-only policy', () => {
  let port: number;
  let hosted: ChildProcess;

  beforeAll(async () => {
    port = await freePort();
    hosted = await startHosted(port);
  });

  afterAll(() => {
    hosted.kill();
  });

  it('hides write tools per caller and reads the policy at most once per token (cached)', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };
    const restricted = await listHostedTools(
      port,
      'hosted-token-a',
      `?read_only=true&write_allowlist=${WRITE_TOOL}`
    );
    await listHostedTools(port, 'hosted-token-a');

    expect(restricted.toolNames).not.toContain(WRITE_TOOL);
    expect(restricted.toolNames).toContain(CLICKHOUSE_READ_TOOL);
    expect(restricted.toolNames).not.toContain(CLICKHOUSE_WRITE_TOOL);
    expect(restricted.instructions).toContain(
      'organization admin restricted MCP connections to read-only'
    );
    expect(restricted.instructions).not.toContain('read_only=true');
    // Two connections = several POSTs (initialize, initialized, tools/list each), one policy read.
    expect(policyCalls).toEqual(['Bearer hosted-token-a']);

    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };
    const writable = await listHostedTools(port, 'hosted-token-b');

    expect(writable.toolNames).toContain(WRITE_TOOL);
    expect(writable.toolNames).toContain(CLICKHOUSE_READ_TOOL);
    expect(writable.toolNames).toContain(CLICKHOUSE_WRITE_TOOL);
    expect(policyCalls).toEqual(['Bearer hosted-token-a', 'Bearer hosted-token-b']);
  });

  it('lists both ClickHouse tools by default, and read_only=true hides only the write tool', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };
    const full = await listHostedTools(port, 'hosted-token-c');
    const readOnly = await listHostedTools(port, 'hosted-token-c', '?read_only=true');
    const allowed = await listHostedTools(
      port,
      'hosted-token-c',
      `?read_only=true&write_allowlist=${CLICKHOUSE_WRITE_TOOL}`
    );
    const scoped = await listHostedTools(port, 'hosted-token-c', '?services_scope=kafka');

    expect(full.toolNames).toContain(CLICKHOUSE_READ_TOOL);
    expect(full.toolNames).toContain(CLICKHOUSE_WRITE_TOOL);
    expect(readOnly.toolNames).toContain(CLICKHOUSE_READ_TOOL);
    expect(readOnly.toolNames).not.toContain(CLICKHOUSE_WRITE_TOOL);
    expect(allowed.toolNames).toContain(CLICKHOUSE_WRITE_TOOL);
    expect(scoped.toolNames).not.toContain(CLICKHOUSE_READ_TOOL);
    expect(scoped.toolNames).not.toContain(CLICKHOUSE_WRITE_TOOL);
  });

  it('refuses a write tool in a session that started before the organization turned read-only', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };
    const { client, transport } = await connectHosted(port, 'hosted-token-session', {
      elicitation: true,
    });
    try {
      expect(transport.sessionId).toBeDefined();
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain(WRITE_TOOL);

      policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };
      const result = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

      expect(result.isError).toBe(true);
      expect(resultText(result).startsWith(READ_ONLY_TEXT)).toBe(true);
      expect(resultText(result)).toMatch(/Request ID: \S+/);
      expect(otherCalls).toEqual([]);
      // One cached read when the session was built, one fresh read for the call.
      expect(policyCalls).toEqual(['Bearer hosted-token-session', 'Bearer hosted-token-session']);

      // The session still lists the tool: its tool list is not refreshed.
      const after = await client.listTools();
      expect(after.tools.map((t) => t.name)).toContain(WRITE_TOOL);
    } finally {
      await client.close();
    }
  });

  it('refuses a write tool on a per-request server inside the 60 s policy cache window', async () => {
    policyAnswer = { status: 200, body: { organizations: [ORG_WRITABLE] } };
    const { client, transport } = await connectHosted(port, 'hosted-token-stateless', {
      query: `?read_only=true&write_allowlist=${WRITE_TOOL}`,
    });
    try {
      expect(transport.sessionId).toBeUndefined();
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain(WRITE_TOOL);

      policyAnswer = { status: 200, body: { organizations: [ORG_READ_ONLY] } };
      const result = await client.callTool({ name: WRITE_TOOL, arguments: WRITE_ARGS });

      expect(result.isError).toBe(true);
      expect(resultText(result).startsWith(READ_ONLY_TEXT)).toBe(true);
      expect(otherCalls).toEqual([]);
      // The cached "writable" still builds the tool list; only the guard reads the policy again.
      expect(policyCalls).toEqual([
        'Bearer hosted-token-stateless',
        'Bearer hosted-token-stateless',
      ]);
    } finally {
      await client.close();
    }
  });
});
