import { z } from 'zod';
import type { ApiToolConfig } from '../types.js';

const SERVICE_GET_TOOL_NAME = 'aiven_service_get';

/**
 * A list is replaced by its count only when its JSON is longer than this many characters
 * (about 3k tokens). Smaller lists are returned in full.
 */
const MAX_LIST_CHARS = 10_000;

/** The one client-side input param: which large lists to return in full. */
const INCLUDE_PARAM = 'include';

/** Top-level lists of `service` that are replaced by `<key>_count` unless requested. */
const COUNTED_LISTS = ['acl', 'backups', 'topics', 'users'] as const;

/** `maintenance.updates` is nested; its `include` value is its path, matching the docs and the guidance. */
const MAINTENANCE_UPDATES = 'maintenance.updates';

const INCLUDE_OPTIONS = [...COUNTED_LISTS, MAINTENANCE_UPDATES] as const;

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

function isCountedList(key: string): key is (typeof COUNTED_LISTS)[number] {
  return (COUNTED_LISTS as readonly string[]).includes(key);
}

function isTooLong(list: unknown[]): boolean {
  return JSON.stringify(list).length > MAX_LIST_CHARS;
}

function requestedIncludes(args: Record<string, unknown>): ReadonlySet<string> {
  const raw = args[INCLUDE_PARAM];
  return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);
}

/** Replace each list that is too long and was not requested with its count (`acl` -> `acl_count`). */
function collapseLargeLists(
  service: Record<string, unknown>,
  include: ReadonlySet<string>
): Record<string, unknown> {
  const shaped: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(service)) {
    if (isCountedList(key) && Array.isArray(value) && isTooLong(value) && !include.has(key)) {
      shaped[`${key}_count`] = value.length;
    } else {
      shaped[key] = value;
    }
  }

  const maintenance = shaped['maintenance'];
  if (isRecord(maintenance) && !include.has(MAINTENANCE_UPDATES)) {
    const { updates, ...rest } = maintenance;
    if (Array.isArray(updates) && isTooLong(updates)) {
      shaped['maintenance'] = { ...rest, updates_count: updates.length };
    }
  }

  return shaped;
}

export function shapeServiceGetResponse(
  data: Record<string, unknown>,
  args: Record<string, unknown> = {}
): Record<string, unknown> {
  const service = data['service'];
  if (!isRecord(service)) return data;

  const shaped = collapseLargeLists(service, requestedIncludes(args));
  return { ...data, service: reorderServiceFields(shaped) };
}

/**
 * The `include` values of the lists that `shapeServiceGetResponse` returned as counts. It reads
 * only key names and returns only values from `INCLUDE_OPTIONS`, never values from the response.
 */
function collapsedLists(data: Record<string, unknown>): string[] {
  const service = data['service'];
  if (!isRecord(service)) return [];

  const collapsed: string[] = COUNTED_LISTS.filter(
    (key) => `${key}_count` in service && !(key in service)
  );
  const maintenance = service['maintenance'];
  if (isRecord(maintenance) && 'updates_count' in maintenance && !('updates' in maintenance)) {
    collapsed.push(MAINTENANCE_UPDATES);
  }
  return collapsed;
}

/**
 * Trusted guidance naming the lists returned as counts and how to get them. It is placed before
 * the untrusted response boundary, so the agent can follow it and it survives result trimming.
 */
export function serviceGetGuidance(
  _args: Record<string, unknown>,
  data: Record<string, unknown>
): string | undefined {
  const collapsed = collapsedLists(data);
  if (collapsed.length === 0) return undefined;
  return (
    `Lists whose JSON is longer than ${String(MAX_LIST_CHARS)} characters are returned as counts: ` +
    `${collapsed.join(', ')}. Pass ${INCLUDE_PARAM}: [...] to get any of them in full. For topics, ` +
    'prefer `aiven_kafka_topic_list`, which is paginated.'
  );
}

/** Add the `include` selector to the tool's input schema. */
function extendIncludeSchema(baseSchema: z.ZodType): z.ZodType {
  if (!(baseSchema instanceof z.ZodObject)) return baseSchema;
  return baseSchema.extend({
    [INCLUDE_PARAM]: z
      .array(z.enum(INCLUDE_OPTIONS))
      .optional()
      .describe(
        'Lists to return in full even when they are long. Lists whose JSON is over ' +
          `${String(MAX_LIST_CHARS)} characters are returned as counts, because large Kafka services ` +
          'can have thousands of entries. Omit unless you ' +
          'need the entries themselves; for topics, prefer `aiven_kafka_topic_list`.'
      ),
  });
}

export function serviceGetConfigOverrides(
  toolName: string,
  baseSchema: z.ZodType
): Partial<Pick<ApiToolConfig, 'inputSchema' | 'postProcess' | 'guidance' | 'clientOnlyParams'>> {
  if (toolName !== SERVICE_GET_TOOL_NAME) return {};
  return {
    inputSchema: extendIncludeSchema(baseSchema),
    postProcess: shapeServiceGetResponse,
    guidance: serviceGetGuidance,
    clientOnlyParams: [INCLUDE_PARAM],
  };
}
