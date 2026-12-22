import { once } from 'node:events';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startHttpServer, declaresElicitation } from '../../src/transport.js';
import { createConfirm } from '../../src/elicitation.js';

function createTestServer(): McpServer {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  server.registerTool('ask', { description: 'asks' }, async (extra) => {
    const confirm = createConfirm(server, extra);
    const text = confirm ? ((await confirm('Proceed?')) ? 'yes' : 'no') : 'no-dialog';
    return { content: [{ type: 'text', text }] };
  });
  return server;
}

const servers: HttpServer[] = [];
const clients: Client[] = [];

async function startNode(): Promise<string> {
  const server = startHttpServer(() => createTestServer(), {
    port: 0,
    apiOrigin: 'https://api.example.com',
    scopes: [],
    rateLimit: { windowMs: 60_000, limit: 1000 },
    readOnly: false,
    extraProtection: false,
    edgeAuthSecret: undefined,
  });
  servers.push(server);
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

async function connect(
  url: string,
  opts: { answer?: 'accept' | 'decline'; fetch?: typeof fetch; token?: string } = {}
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const client = new Client(
    { name: 'test-client', version: '0.0.0' },
    { capabilities: opts.answer ? { elicitation: {} } : {} }
  );
  if (opts.answer) {
    const action = opts.answer;
    client.setRequestHandler(ElicitRequestSchema, () => ({ action, content: {} }));
  }
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${opts.token ?? 'test-token'}` } },
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  await client.connect(transport);
  clients.push(client);
  return { client, transport };
}

async function callAsk(client: Client): Promise<string> {
  const result = await client.callTool({ name: 'ask', arguments: {} });
  return (result.content as { text: string }[])[0]?.text ?? '';
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)));
  servers.splice(0).forEach((s) => s.close());
});

describe('HTTP elicitation sessions', () => {
  it('asks an elicitation-capable client and returns its answer', async () => {
    const url = await startNode();
    const accepting = await connect(url, { answer: 'accept' });
    const declining = await connect(url, { answer: 'decline' });

    expect(accepting.transport.sessionId).toBeDefined();
    expect(await callAsk(accepting.client)).toBe('yes');
    expect(await callAsk(declining.client)).toBe('no');
  });

  it('keeps clients without elicitation support stateless', async () => {
    const url = await startNode();
    const { client, transport } = await connect(url);

    expect(transport.sessionId).toBeUndefined();
    expect(await callAsk(client)).toBe('no-dialog');
  });

  it('serves a session unknown to this node statelessly instead of failing', async () => {
    const nodeA = await startNode();
    const nodeB = await startNode();
    let sendTo = nodeA;
    const routed: typeof fetch = (input, init) => fetch(sendTo, init);
    const { client, transport } = await connect(nodeA, { answer: 'accept', fetch: routed });
    expect(transport.sessionId).toBeDefined();

    sendTo = nodeB;
    expect(await callAsk(client)).toBe('no-dialog');

    sendTo = nodeA;
    expect(await callAsk(client)).toBe('yes');
  });
});

describe('HTTP session isolation', () => {
  it('never lets another token use a session', async () => {
    const url = await startNode();
    const owner = await connect(url, { answer: 'accept', token: 'token-a' });
    const sessionId = owner.transport.sessionId;
    expect(sessionId).toBeDefined();

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-b',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId ?? '',
        'Mcp-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask', arguments: {} } }),
    });

    expect(res.headers.get('mcp-session-id')).toBeNull();
    expect(JSON.stringify(await res.json())).toContain('no-dialog');
    expect(await callAsk(owner.client)).toBe('yes');
  });
});

describe('declaresElicitation', () => {
  const init = (capabilities: Record<string, unknown>): unknown => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'c', version: '1' } },
  });

  it('detects elicitation in initialize capabilities', () => {
    expect(declaresElicitation(init({ elicitation: {} }))).toBe(true);
    expect(declaresElicitation(init({}))).toBe(false);
    expect(declaresElicitation({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBe(false);
    expect(declaresElicitation([init({ elicitation: {} })])).toBe(false);
  });
});
