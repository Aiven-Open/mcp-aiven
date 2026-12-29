import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { createApiTool } from '../../src/tools/api-tool.js';
import {
  reorderServiceFields,
  serviceGetConfigOverrides,
  serviceGetGuidance,
  shapeServiceGetResponse,
} from '../../src/tools/service-get-shape.js';
import { ServiceCategory, READ_ONLY_ANNOTATIONS } from '../../src/types.js';
import type { ApiToolConfig } from '../../src/types.js';
import type { AivenClient } from '../../src/client.js';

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
    const shaped = shapeServiceGetResponse(
      { service: { acl: [1], state: 'RUNNING', plan: 'startup-2' } },
      { include: ['acl'] }
    );
    const service = shaped['service'] as Record<string, unknown>;
    expect(Object.keys(service)).toEqual(['state', 'plan', 'acl']);
  });

  describe('long lists', () => {
    // ~16k characters of JSON each, over the 10,000 character limit.
    const longList = (): Array<{ name: string }> =>
      Array.from({ length: 500 }, (_, i) => ({ name: `entry-${String(i).padStart(4, '0')}` }));
    const kafkaService = (): Record<string, unknown> => ({
      service_name: 'kafka-big',
      plan: 'business-4',
      state: 'RUNNING',
      acl: longList(),
      users: longList(),
      topics: longList(),
      backups: longList(),
      maintenance: { dow: 'monday', time: '10:00:00', updates: longList() },
    });
    const serviceOf = (shaped: Record<string, unknown>): Record<string, unknown> =>
      shaped['service'] as Record<string, unknown>;

    it('returns counts instead of the lists when they are too long', () => {
      const service = serviceOf(shapeServiceGetResponse({ service: kafkaService() }));

      expect(service).toMatchObject({
        service_name: 'kafka-big',
        plan: 'business-4',
        acl_count: 500,
        users_count: 500,
        topics_count: 500,
        backups_count: 500,
        maintenance: { dow: 'monday', time: '10:00:00', updates_count: 500 },
      });
      for (const key of ['acl', 'users', 'topics', 'backups']) {
        expect(service).not.toHaveProperty(key);
      }
      expect(service['maintenance']).not.toHaveProperty('updates');
    });

    it('keeps short lists in full, including empty ones, and never drops them', () => {
      const shaped = shapeServiceGetResponse({
        service: {
          ...kafkaService(),
          acl: [{ id: 'a' }],
          users: [],
          maintenance: { updates: [] },
        },
      });
      const service = serviceOf(shaped);

      expect(service['acl']).toEqual([{ id: 'a' }]);
      expect(service['users']).toEqual([]);
      expect(service['maintenance']).toEqual({ updates: [] });
      expect(service).not.toHaveProperty('acl_count');
      expect(service).toMatchObject({ topics_count: 500, backups_count: 500 });
    });

    // A one-item list whose JSON is exactly `chars` characters long: ["xxx"] is 4 more than the text.
    const listOfJsonLength = (chars: number): string[] => ['x'.repeat(chars - 4)];

    it('collapses a list only above 10,000 characters', () => {
      const at = serviceOf(shapeServiceGetResponse({ service: { acl: listOfJsonLength(10_000) } }));
      const over = serviceOf(
        shapeServiceGetResponse({ service: { acl: listOfJsonLength(10_001) } })
      );

      expect(JSON.stringify(listOfJsonLength(10_000))).toHaveLength(10_000);
      expect(at).toHaveProperty('acl');
      expect(at).not.toHaveProperty('acl_count');
      expect(over).toHaveProperty('acl_count', 1);
      expect(over).not.toHaveProperty('acl');
    });

    it('applies the same limit to maintenance.updates', () => {
      const maintenanceOf = (updates: string[]): unknown =>
        serviceOf(
          shapeServiceGetResponse({ service: { maintenance: { dow: 'monday', updates } } })
        )['maintenance'];

      expect(maintenanceOf(listOfJsonLength(10_000))).toHaveProperty('updates');
      expect(maintenanceOf(listOfJsonLength(10_001))).toEqual({ dow: 'monday', updates_count: 1 });
    });

    it('measures characters, not the number of items', () => {
      // 3,000 one-digit items is about 6,000 characters: many items, still under the limit.
      const manySmall = Array.from({ length: 3_000 }, (_, i) => i % 10);
      // 4 items of 3,000 characters each is about 12,000 characters: few items, over the limit.
      const fewBig = Array.from({ length: 4 }, () => 'x'.repeat(3_000));
      const service = serviceOf(
        shapeServiceGetResponse({ service: { acl: manySmall, topics: fewBig } })
      );

      expect(service['acl']).toHaveLength(3_000);
      expect(service).toHaveProperty('topics_count', 4);
    });

    it('decides for each list on its own', () => {
      const service = serviceOf(
        shapeServiceGetResponse({
          service: { acl: listOfJsonLength(10_001), users: listOfJsonLength(100) },
        })
      );

      expect(service).toHaveProperty('acl_count', 1);
      expect(service['users']).toHaveLength(1);
    });

    it('returns only the requested lists in full', () => {
      const service = serviceOf(
        shapeServiceGetResponse(
          { service: kafkaService() },
          { include: ['users', 'maintenance.updates'] }
        )
      );

      expect(service['users']).toHaveLength(500);
      expect(service['maintenance']).toMatchObject({ updates: expect.any(Array) });
      expect(service).not.toHaveProperty('users_count');
      expect(service).toMatchObject({ acl_count: 500, topics_count: 500, backups_count: 500 });
    });

    it('names the collapsed lists and how to get them in the guidance', () => {
      const args = { include: ['acl'] };
      const guidance = serviceGetGuidance(
        args,
        shapeServiceGetResponse({ service: kafkaService() }, args)
      );

      expect(guidance).toContain('10000 characters');
      expect(guidance).toContain('counts: backups, topics, users, maintenance.updates.');
      expect(guidance).not.toContain('acl,');
      expect(guidance).toContain('aiven_kafka_topic_list');
    });

    it('adds no guidance and no note when nothing was collapsed', () => {
      const shaped = shapeServiceGetResponse({
        service: { service_name: 'x', state: 'RUNNING', acl: [{ id: 'a' }], topics: [] },
      });

      expect(serviceGetGuidance({}, shaped)).toBeUndefined();
      expect(Object.keys(shaped)).toEqual(['service']);
      expect(Object.keys(serviceOf(shaped))).toEqual(['service_name', 'state', 'acl', 'topics']);
    });

    it('never puts the guidance inside the response data', () => {
      expect(Object.keys(shapeServiceGetResponse({ service: kafkaService() }))).toEqual([
        'service',
      ]);
    });

    it('adds no guidance for error-shaped responses', () => {
      expect(serviceGetGuidance({}, { message: 'not found' })).toBeUndefined();
    });

    it('keeps a huge service far below the result size cap', () => {
      const topics = Array.from({ length: 20_000 }, (_, i) => ({ topic_name: `topic-${i}` }));
      const shaped = shapeServiceGetResponse({ service: { ...kafkaService(), topics } });

      expect(JSON.stringify(shaped).length).toBeLessThan(2_000);
      expect(serviceOf(shaped)['topics_count']).toBe(20_000);
    });

    it('passes error-shaped responses through unchanged', () => {
      const error = { message: 'not found' };
      expect(shapeServiceGetResponse(error)).toBe(error);
    });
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

  describe('tool wiring', () => {
    // Mirrors the schema generated from the Aiven OpenAPI spec: two path params, strict.
    const baseSchema = z.object({ project: z.string(), service_name: z.string() }).strict();

    const buildTool = (
      response: Record<string, unknown> = { service: { state: 'RUNNING', users: [{ id: 1 }] } }
    ): {
      tool: ReturnType<typeof createApiTool>;
      get: ReturnType<typeof vi.fn>;
    } => {
      const get = vi.fn().mockResolvedValue(response);
      const config: ApiToolConfig = {
        name: 'aiven_service_get',
        category: ServiceCategory.Core,
        title: 'Get service',
        description: 'Get service',
        method: 'GET',
        path: '/project/{project}/service/{service_name}',
        inputSchema: baseSchema,
        annotations: READ_ONLY_ANNOTATIONS,
        ...serviceGetConfigOverrides('aiven_service_get', baseSchema),
      };
      return { tool: createApiTool(config, { get } as unknown as AivenClient), get };
    };

    const valid = { project: 'dev', service_name: 'kafka-prod' };

    it('adds include to the input schema, rejecting unknown values and unknown params', () => {
      const schema = buildTool().tool.definition.inputSchema;

      expect(schema.safeParse(valid).success).toBe(true);
      expect(
        schema.safeParse({ ...valid, include: ['users', 'maintenance.updates'] }).success
      ).toBe(true);
      expect(schema.safeParse({ ...valid, include: ['topcis'] }).success).toBe(false);
      expect(schema.safeParse({ ...valid, incldue: ['users'] }).success).toBe(false);
    });

    it('does not forward include to the Aiven API', async () => {
      const { tool, get } = buildTool();

      await tool.handler({ ...valid, include: ['users'] });

      expect(get).toHaveBeenCalledTimes(1);
      const [url, options] = get.mock.calls[0] as [string, Record<string, unknown>];
      expect(url).toBe('/project/dev/service/kafka-prod');
      expect(options).not.toHaveProperty('query');
    });

    it('puts the guidance before the untrusted boundary, where trimming keeps it', async () => {
      const users = Array.from({ length: 500 }, (_, i) => ({ username: `user-${String(i)}` }));
      const { tool } = buildTool({ service: { state: 'RUNNING', users } });

      const result = await tool.handler(valid);
      const text = (result.content[0] as { text: string }).text;

      expect(text.startsWith('Trusted server guidance:\n')).toBe(true);
      const boundary = text.indexOf('<untrusted-aiven-response-');
      expect(text.indexOf('users_count')).toBeGreaterThan(boundary);
      expect(text.slice(0, boundary)).toContain('returned as counts: users.');
      expect(text.slice(boundary)).not.toContain('"note"');
    });

    it('adds no guidance when nothing was collapsed', async () => {
      const { tool } = buildTool();

      const result = await tool.handler(valid);
      const text = (result.content[0] as { text: string }).text;

      expect(text).not.toContain('Trusted server guidance');
    });

    it('leaves every other tool unchanged', () => {
      expect(serviceGetConfigOverrides('aiven_service_list', baseSchema)).toEqual({});
    });
  });
});
