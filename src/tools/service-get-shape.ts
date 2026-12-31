import { z } from 'zod';
import type { ApiToolConfig } from '../types.js';

const SERVICE_GET_TOOL_NAME = 'aiven_service_get';

export const COUNTED_ARRAYS = ['acl', 'backups', 'maintenance.updates', 'topics', 'users'] as const;

export type CountedArray = (typeof COUNTED_ARRAYS)[number];

const INCLUDE_PARAM = 'include';

// Five arrays at this size stay well under MCP_MAX_TOOL_RESULT_CHARS (100k).
export const MAX_ARRAY_CHARS = 10_000;

const includeField = z
  .array(z.enum(COUNTED_ARRAYS))
  .optional()
  .describe(
    'Large arrays to return in full. By default an array over ' +
      `${MAX_ARRAY_CHARS} characters of JSON is left out and replaced by \`<name>_count\` ` +
      '(for `maintenance.updates`: `updates_count` inside `maintenance`); smaller arrays are ' +
      'returned as they are. Request one only when the user needs its entries. For topics, ' +
      'prefer `aiven_kafka_topic_list`, which supports search and pagination.'
  );

export function extendServiceGetSchema(baseSchema: z.ZodType): z.ZodType {
  if (!(baseSchema instanceof z.ZodObject)) return baseSchema;
  return baseSchema.extend({ [INCLUDE_PARAM]: includeField });
}

/**
 * Keys emitted first on `aiven_service_get` so MCP_MAX_TOOL_RESULT_CHARS trimming
 * keeps plan/state/connectivity metadata before large inline arrays.
 */
const SERVICE_CORE_FIRST: readonly string[] = [
  'service_name',
  'service_type',
  'service_type_description',
  'state',
  'plan',
  'plan_price_usd',
  'cloud_name',
  'cloud_description',
  'create_time',
  'update_time',
  'termination_protection',
  'disk_space_mb',
  'node_count',
  'node_cpu_count',
  'node_memory_mb',
  'metadata',
  'features',
  'tags',
  'project_vpc_id',
  'service_integrations',
  'server_group',
  'cmk_id',
  'group_list',
  'is_cluster_plan',
  'service_notifications',
  'tech_emails',
  'connection_info',
  'service_uri',
  'service_uri_params',
  'user_config',
];

/** Large or unbounded arrays/objects moved to the end of the serialized `service` object. */
const SERVICE_BULKY_LAST: readonly string[] = [
  'acl',
  'backups',
  'components',
  'connection_pools',
  'databases',
  'maintenance',
  'node_states',
  'topics',
  'users',
];

const coreFirstSet = new Set(SERVICE_CORE_FIRST);
const bulkyLastSet = new Set(SERVICE_BULKY_LAST);

export function reorderServiceFields(service: Record<string, unknown>): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};

  for (const key of SERVICE_CORE_FIRST) {
    if (key in service) ordered[key] = service[key];
  }

  for (const key of Object.keys(service)) {
    if (!coreFirstSet.has(key) && !bulkyLastSet.has(key)) {
      ordered[key] = service[key];
    }
  }

  for (const key of SERVICE_BULKY_LAST) {
    if (key in service) ordered[key] = service[key];
  }

  return ordered;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function countArray(
  obj: Record<string, unknown>,
  key: string,
  keepList: boolean
): Record<string, unknown> {
  const list = obj[key];
  if (!Array.isArray(list) || keepList) return obj;
  if (JSON.stringify(list, null, 2).length <= MAX_ARRAY_CHARS) return obj;
  const result = Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
  result[`${key}_count`] = list.length;
  return result;
}

export function countLargeArrays(
  service: Record<string, unknown>,
  include: ReadonlySet<CountedArray>
): Record<string, unknown> {
  let result = service;
  for (const name of COUNTED_ARRAYS) {
    const keepList = include.has(name);
    const dot = name.indexOf('.');
    if (dot === -1) {
      result = countArray(result, name, keepList);
      continue;
    }
    const parent = name.slice(0, dot);
    const child = name.slice(dot + 1);
    const nested = result[parent];
    if (isRecord(nested)) {
      result = { ...result, [parent]: countArray(nested, child, keepList) };
    }
  }
  return result;
}

function requestedIncludes(args: Record<string, unknown>): Set<CountedArray> {
  const value = args[INCLUDE_PARAM];
  if (!Array.isArray(value)) return new Set();
  return new Set(COUNTED_ARRAYS.filter((name) => value.includes(name)));
}

export function shapeServiceGetResponse(
  data: Record<string, unknown>,
  args: Record<string, unknown> = {}
): Record<string, unknown> {
  const service = data['service'];
  if (!isRecord(service)) return data;
  const counted = countLargeArrays(service, requestedIncludes(args));
  return {
    ...data,
    service: reorderServiceFields(counted),
  };
}

export function serviceGetConfigOverrides(
  toolName: string,
  baseSchema: z.ZodType
): Partial<Pick<ApiToolConfig, 'inputSchema' | 'postProcess' | 'clientOnlyParams'>> {
  if (toolName !== SERVICE_GET_TOOL_NAME) return {};
  return {
    inputSchema: extendServiceGetSchema(baseSchema),
    postProcess: shapeServiceGetResponse,
    clientOnlyParams: [INCLUDE_PARAM],
  };
}
