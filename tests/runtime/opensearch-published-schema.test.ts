import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { createOpenSearchCustomTools } from '../../src/tools/opensearch/handlers.js';

async function publishedSchemas(): Promise<Record<string, string>> {
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  for (const { name, definition } of createOpenSearchCustomTools({} as AivenClient, 'stdio')) {
    server.registerTool(name, definition, () => ({ content: [] }));
  }
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return Object.fromEntries(tools.map((tool) => [tool.name, JSON.stringify(tool.inputSchema)]));
}

describe('published OpenSearch tool schemas', () => {
  it.each(['aiven_opensearch_read', 'aiven_opensearch_write'])(
    '%s spells out every parameter without $ref',
    async (toolName) => {
      const schema = (await publishedSchemas())[toolName];

      expect(schema).toContain('"operation"');
      expect(schema).not.toContain('$ref');
    }
  );

  it('describes a generated id only for the create action', async () => {
    const schema = (await publishedSchemas())['aiven_opensearch_write'] ?? '';

    expect(schema.split('generated if omitted')).toHaveLength(2);
  });
});
