import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  MAX_ARRAY_CHARS,
  countLargeArrays,
  reorderServiceFields,
  shapeServiceGetResponse,
} from '../../src/tools/service-get-shape.js';
import { loadApiTools } from '../../src/tools/registry.js';
import type { AivenClient } from '../../src/client.js';
import type { ToolDefinition, ToolResult } from '../../src/types.js';

describe('service-get-shape', () => {
  it('places core fields before bulky arrays regardless of input key order', () => {
    const service = {
      acl: [{ id: 'a' }, { id: 'b' }],
      backups: [{ name: 'b1' }],
      components: [{ component: 'kafka' }],
      plan: 'business-4',
      service_name: 'kafka-1',
      service_type: 'kafka',
      state: 'RUNNING',
      topics: [{ topic_name: 't1' }],
      users: [{ username: 'avnadmin' }],
    };

    const keys = Object.keys(reorderServiceFields(service));
    expect(keys.indexOf('state')).toBeLessThan(keys.indexOf('acl'));
    expect(keys.indexOf('plan')).toBeLessThan(keys.indexOf('topics'));
    expect(keys.indexOf('service_name')).toBe(0);
    expect(keys.slice(-5)).toEqual(['acl', 'backups', 'components', 'topics', 'users']);
  });

  it('preserves non-core, non-bulky keys in original order between core and bulky sections', () => {
    const service = {
      zebra: 1,
      service_name: 'pg-1',
      alpha: 2,
      state: 'RUNNING',
      backups: [],
    };

    const keys = Object.keys(reorderServiceFields(service));
    expect(keys).toEqual(['service_name', 'state', 'zebra', 'alpha', 'backups']);
  });

  it('wraps the service object on full tool responses', () => {
    const shaped = shapeServiceGetResponse({
      service: { acl: [1], state: 'RUNNING', plan: 'startup-2' },
    });
    const service = shaped['service'] as Record<string, unknown>;
    expect(Object.keys(service)).toEqual(['state', 'plan', 'acl']);
  });

  it('serializes core fields at the start of JSON text', () => {
    const bulkyAcl = Array.from({ length: 200 }, (_, i) => ({ permission: `p${i}`, topic: 'x' }));
    const service = reorderServiceFields({
      acl: bulkyAcl,
      plan: 'business-4',
      service_name: 'kafka-big',
      state: 'RUNNING',
    });
    const json = JSON.stringify({ service });
    expect(json.indexOf('"state"')).toBeLessThan(json.indexOf('"acl"'));
    expect(json.indexOf('"plan"')).toBeLessThan(json.indexOf('"acl"'));
  });
});

function bigList(prefix: string): Record<string, unknown>[] {
  return Array.from({ length: 300 }, (_, i) => ({
    name: `${prefix}-${String(i)}`,
    detail: 'x'.repeat(40),
  }));
}

function smallList(prefix: string): Record<string, unknown>[] {
  return [{ name: `${prefix}-0` }, { name: `${prefix}-1` }];
}

describe('countLargeArrays', () => {
  it('replaces an array over MAX_ARRAY_CHARS with <name>_count', () => {
    const topics = bigList('topic');
    expect(JSON.stringify(topics).length).toBeGreaterThan(MAX_ARRAY_CHARS);

    const result = countLargeArrays({ topics }, new Set());

    expect(result).toEqual({ topics_count: 300 });
  });

  it('measures arrays the way they are returned, with indentation', () => {
    const acl = Array.from({ length: 120 }, (_, i) => ({
      id: `acl-${String(i)}`,
      username: `app-${String(i)}`,
      topic: 'orders-*',
      permission: 'readwrite',
    }));
    expect(JSON.stringify(acl).length).toBeLessThanOrEqual(MAX_ARRAY_CHARS);
    expect(JSON.stringify(acl, null, 2).length).toBeGreaterThan(MAX_ARRAY_CHARS);

    expect(countLargeArrays({ acl }, new Set())).toEqual({ acl_count: 120 });
  });

  it('keeps an array of exactly MAX_ARRAY_CHARS and counts one character more', () => {
    const atLimit = [{ name: 'x'.repeat(MAX_ARRAY_CHARS - 26) }];
    const overLimit = [{ name: 'x'.repeat(MAX_ARRAY_CHARS - 25) }];
    expect(JSON.stringify(atLimit, null, 2).length).toBe(MAX_ARRAY_CHARS);

    expect(countLargeArrays({ users: atLimit }, new Set())).toEqual({ users: atLimit });
    expect(countLargeArrays({ users: overLimit }, new Set())).toEqual({ users_count: 1 });
  });

  it('keeps arrays at or under the limit, including empty ones', () => {
    const service = { acl: smallList('acl'), users: [] };

    expect(countLargeArrays(service, new Set())).toEqual(service);
  });

  it('keeps a large array that is named in include', () => {
    const topics = bigList('topic');

    const result = countLargeArrays({ topics, acl: bigList('acl') }, new Set(['topics'] as const));

    expect(result['topics']).toBe(topics);
    expect(result['acl']).toBeUndefined();
    expect(result['acl_count']).toBe(300);
    expect(result['topics_count']).toBeUndefined();
  });

  it('counts maintenance.updates inside maintenance and keeps its other fields', () => {
    const maintenance = { dow: 'sunday', time: '12:00:00', updates: bigList('update') };

    const result = countLargeArrays({ maintenance }, new Set());

    expect(result['maintenance']).toEqual({ dow: 'sunday', time: '12:00:00', updates_count: 300 });
  });

  it('keeps maintenance.updates when it is named in include', () => {
    const maintenance = { dow: 'sunday', updates: bigList('update') };

    const result = countLargeArrays({ maintenance }, new Set(['maintenance.updates'] as const));

    expect(result['maintenance']).toEqual(maintenance);
  });

  it('leaves missing and non-array fields alone', () => {
    const service = { users: null, maintenance: null, plan: 'business-4' };

    expect(countLargeArrays(service, new Set())).toEqual(service);
  });

  it('never counts arrays outside the counted list', () => {
    const components = bigList('component');

    const result = countLargeArrays({ components }, new Set());

    expect(result['components']).toBe(components);
    expect(result['components_count']).toBeUndefined();
  });

  it('does not change the input object', () => {
    const service = { topics: bigList('topic'), maintenance: { updates: bigList('update') } };
    const before = JSON.stringify(service);

    countLargeArrays(service, new Set());

    expect(JSON.stringify(service)).toBe(before);
  });
});

describe('shapeServiceGetResponse counts', () => {
  it('counts before reordering, so counts stay ahead of bulky arrays', () => {
    const shaped = shapeServiceGetResponse({
      service: {
        topics: bigList('topic'),
        acl: smallList('acl'),
        components: [{ component: 'kafka' }],
        plan: 'business-4',
        service_name: 'kafka-1',
        state: 'RUNNING',
      },
    });

    const keys = Object.keys(shaped['service'] as Record<string, unknown>);
    expect(keys).toEqual(['service_name', 'state', 'plan', 'topics_count', 'acl', 'components']);
  });

  it('reads include from the tool args', () => {
    const topics = bigList('topic');

    const shaped = shapeServiceGetResponse({ service: { topics } }, { include: ['topics'] });

    expect((shaped['service'] as Record<string, unknown>)['topics']).toBe(topics);
  });
});

function createClient(data: unknown): AivenClient {
  return {
    get: vi.fn().mockResolvedValue(data),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
    request: vi.fn(),
  } as unknown as AivenClient;
}

function serviceGetTool(client: AivenClient): ToolDefinition {
  const tool = loadApiTools(client).find((t) => t.name === 'aiven_service_get');
  if (!tool) throw new Error('aiven_service_get not loaded');
  return tool;
}

function parse(result: ToolResult): Record<string, unknown> {
  const first = result.content[0];
  const text = first?.type === 'text' ? first.text : '';
  const match = text.match(
    /<untrusted-aiven-response-[^>]+>\n([\s\S]*?)\n<\/untrusted-aiven-response-/
  );
  return JSON.parse(match?.[1] ?? '') as Record<string, unknown>;
}

const baseArgs = { project: 'my-project', service_name: 'kafka-1' };

describe('aiven_service_get include param', () => {
  it('accepts known include values and rejects unknown values and params', () => {
    const schema = serviceGetTool(createClient({})).definition.inputSchema;

    expect(schema.safeParse(baseArgs).success).toBe(true);
    expect(
      schema.safeParse({ ...baseArgs, include: ['topics', 'maintenance.updates'] }).success
    ).toBe(true);
    expect(schema.safeParse({ ...baseArgs, include: ['components'] }).success).toBe(false);
    expect(schema.safeParse({ ...baseArgs, foo: 1 }).success).toBe(false);
  });

  it('lists include with its allowed values in tools/list', async () => {
    const tool = serviceGetTool(createClient({}));
    const server = new McpServer({ name: 'service-get-schema-test', version: '1.0.0' });
    server.registerTool(
      tool.name,
      { description: tool.definition.description, inputSchema: tool.definition.inputSchema },
      (params) => tool.handler(params)
    );
    const mcpClient = new Client({ name: 'service-get-schema-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
      const listed = (await mcpClient.listTools()).tools.find((t) => t.name === tool.name);
      const include = (listed?.inputSchema.properties as Record<string, unknown>)['include'];
      expect(include).toMatchObject({
        type: 'array',
        items: { enum: ['acl', 'backups', 'maintenance.updates', 'topics', 'users'] },
      });
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it('returns counts by default', async () => {
    const tool = serviceGetTool(createClient({ service: { topics: bigList('topic') } }));

    const service = parse(await tool.handler(baseArgs))['service'] as Record<string, unknown>;

    expect(service['topics_count']).toBe(300);
    expect(service['topics']).toBeUndefined();
  });

  it('returns an included array in full and does not send include to the Aiven API', async () => {
    const client = createClient({ service: { topics: bigList('topic') } });
    const tool = serviceGetTool(client);

    const service = parse(await tool.handler({ ...baseArgs, include: ['topics'] }))[
      'service'
    ] as Record<string, unknown>;

    expect(service['topics']).toHaveLength(300);
    expect(client.get).toHaveBeenCalledWith(
      '/project/my-project/service/kafka-1',
      expect.not.objectContaining({
        query: expect.objectContaining({ include: expect.anything() as unknown }),
      })
    );
  });
});
