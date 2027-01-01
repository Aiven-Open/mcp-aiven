import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe('AIVEN_SERVICES_SCOPE over HTTP', () => {
  let server: ChildProcess;
  let base: string;

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      env: {
        ...process.env,
        MCP_TRANSPORT: 'http',
        PORT: String(port),
        AIVEN_SERVICES_SCOPE: 'pg',
      },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i++) {
      const up = await fetch(`${base}/health`).then(
        (r) => r.ok,
        () => false
      );
      if (up) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('server did not start');
  }, 25_000);

  afterAll(() => {
    server.kill();
  });

  async function toolNames(query: string): Promise<string[]> {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp${query}`), {
        requestInit: { headers: { Authorization: 'Bearer test-token' } },
      })
    );
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((t) => t.name);
  }

  it.each(['', '?services_scope=all', '?services_scope=kafka', '?services_scope=pg,kafka'])(
    'offers no tool outside the server scope for "%s"',
    async (query) => {
      const names = await toolNames(query);
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((n) => n.startsWith('aiven_kafka_'))).toEqual([]);
    }
  );

  it('still offers the tools inside the server scope', async () => {
    const names = await toolNames('');
    expect(names.some((n) => n.startsWith('aiven_pg_'))).toBe(true);
  });
});
