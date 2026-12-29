import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { createApiTool } from '../../src/tools/api-tool.js';
import {
  reorderServiceFields,
  serviceGetConfigOverrides,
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

  describe('large lists', () => {
    const kafkaService = (): Record<string, unknown> => ({
      service_name: 'kafka-big',
      plan: 'business-4',
      state: 'RUNNING',
      acl: [{ id: 'a' }, { id: 'b' }],
      users: [{ username: 'avnadmin' }],
      topics: [{ topic_name: 't1' }, { topic_name: 't2' }, { topic_name: 't3' }],
      backups: [{ backup_name: 'b1' }],
      maintenance: { dow: 'monday', time: '10:00:00', updates: [{ description: 'u1' }] },
    });
    const serviceOf = (shaped: Record<string, unknown>): Record<string, unknown> =>
      shaped['service'] as Record<string, unknown>;

    it('returns counts instead of the lists by default', () => {
      const service = serviceOf(shapeServiceGetResponse({ service: kafkaService() }));

      expect(service).toMatchObject({
        service_name: 'kafka-big',
        plan: 'business-4',
        acl_count: 2,
        users_count: 1,
        topics_count: 3,
        backups_count: 1,
        maintenance: { dow: 'monday', time: '10:00:00', updates_count: 1 },
      });
      for (const key of ['acl', 'users', 'topics', 'backups']) {
        expect(service).not.toHaveProperty(key);
      }
      expect(service['maintenance']).not.toHaveProperty('updates');
    });

    it('returns only the requested lists in full', () => {
      const service = serviceOf(
        shapeServiceGetResponse(
          { service: kafkaService() },
          { include: ['users', 'maintenance_updates'] }
        )
      );

      expect(service['users']).toEqual([{ username: 'avnadmin' }]);
      expect(service['maintenance']).toMatchObject({ updates: [{ description: 'u1' }] });
      expect(service).not.toHaveProperty('users_count');
      expect(service).toMatchObject({ acl_count: 2, topics_count: 3, backups_count: 1 });
    });

    it('names the collapsed lists and how to get them in a note', () => {
      const note = shapeServiceGetResponse({ service: kafkaService() }, { include: ['acl'] })[
        'note'
      ] as string;

      expect(note).toContain('users, topics, backups, maintenance_updates');
      expect(note).not.toContain('acl,');
      expect(note).toContain('aiven_kafka_topic_list');
    });

    it('adds no note and no counts when the service has none of the lists', () => {
      const shaped = shapeServiceGetResponse({ service: { service_name: 'x', state: 'RUNNING' } });

      expect(shaped).not.toHaveProperty('note');
      expect(Object.keys(serviceOf(shaped))).toEqual(['service_name', 'state']);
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

    const buildTool = (): {
      tool: ReturnType<typeof createApiTool>;
      get: ReturnType<typeof vi.fn>;
    } => {
      const get = vi.fn().mockResolvedValue({ service: { state: 'RUNNING', users: [{ id: 1 }] } });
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
        schema.safeParse({ ...valid, include: ['users', 'maintenance_updates'] }).success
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

    it('leaves every other tool unchanged', () => {
      expect(serviceGetConfigOverrides('aiven_service_list', baseSchema)).toEqual({});
    });
  });
});
