import type { API } from '@opensearch-project/opensearch';
import { z } from 'zod';
import type { SendRequest } from './client.js';
import { CACHE_METRICS, NODE_METRICS, shapeNodeStats } from './node-stats.js';
import type { ReadRequest, RequestFor } from './read-schema.js';
import { searchProfileSchema, shapeSearchProfile } from './search-profile.js';

export interface ReadOperation {
  send: SendRequest;
  shape: (body: unknown) => Record<string, unknown>;
  answerFromError?: (message: string) => Record<string, unknown> | undefined;
}

const SEARCH_TIMEOUT = '25s';

const INDEX_COLUMNS = ['health', 'status', 'index', 'pri', 'rep', 'docs.count', 'store.size'];

const SHARD_COLUMNS = [
  'index',
  'shard',
  'prirep',
  'state',
  'docs',
  'store',
  'node',
  'unassigned.reason',
];
const UNASSIGNED_THEN_LARGEST = ['state', 'store:desc'];
const NO_UNASSIGNED_SHARDS_ERROR = 'unable to find any unassigned shards to explain';

const shardsSchema = z.object({ failed: z.number() });

const searchBodySchema = z.object({
  took: z.number(),
  timed_out: z.boolean(),
  _shards: shardsSchema,
  hits: z.object({
    total: z.object({ value: z.number(), relation: z.string() }),
    hits: z.array(
      z.object({
        _index: z.string(),
        _id: z.string(),
        _score: z.number().nullish(),
        sort: z.array(z.unknown()).optional(),
        _source: z.unknown(),
      })
    ),
  }),
  aggregations: z.record(z.unknown()).optional(),
  profile: searchProfileSchema.optional(),
});

const countBodySchema = z.object({ count: z.number(), _shards: shardsSchema });

const documentBodySchema = z.object({ found: z.boolean(), _source: z.unknown() });

const indexRowsSchema = z.array(
  z.object({
    health: z.string().nullish(),
    status: z.string().nullish(),
    index: z.string(),
    pri: z.string().nullish(),
    rep: z.string().nullish(),
    'docs.count': z.string().nullish(),
    'store.size': z.string().nullish(),
  })
);

const mappingBodySchema = z.record(
  z.object({ mappings: z.object({ properties: z.record(z.unknown()).optional() }) })
);

const mappingFieldSchema = z.object({
  type: z.string().optional(),
  properties: z.record(z.unknown()).optional(),
  fields: z.record(z.unknown()).optional(),
});

const settingsBodySchema = z.record(z.object({ settings: z.record(z.unknown()) }));

const shardRowsSchema = z.array(
  z.object({
    index: z.string(),
    shard: z.string(),
    prirep: z.string(),
    state: z.string(),
    docs: z.string().nullish(),
    store: z.string().nullish(),
    node: z.string().nullish(),
    'unassigned.reason': z.string().nullish(),
  })
);

const unassignedShardSchema = z.object({
  index: z.string(),
  shard: z.number(),
  primary: z.boolean(),
  unassigned_info: z.object({
    reason: z.string(),
    at: z.string(),
    details: z.string().optional(),
    failed_allocation_attempts: z.number().optional(),
    last_allocation_status: z.string().optional(),
  }),
  can_allocate: z.string(),
  allocate_explanation: z.string(),
  remaining_delay_in_millis: z.number().optional(),
  node_allocation_decisions: z
    .array(
      z.object({
        node_name: z.string(),
        node_decision: z.string(),
        deciders: z
          .array(z.object({ decider: z.string(), decision: z.string(), explanation: z.string() }))
          .optional(),
      })
    )
    .optional(),
});

const clusterHealthSchema = z.object({
  cluster_name: z.string(),
  status: z.string(),
  timed_out: z.boolean(),
  number_of_nodes: z.number(),
  number_of_data_nodes: z.number(),
  active_primary_shards: z.number(),
  active_shards: z.number(),
  relocating_shards: z.number(),
  initializing_shards: z.number(),
  unassigned_shards: z.number(),
  delayed_unassigned_shards: z.number(),
  number_of_pending_tasks: z.number(),
  active_shards_percent_as_number: z.number(),
});

const topQueriesBodySchema = z.object({ top_queries: z.array(z.record(z.unknown())) });

export function readOperation(request: ReadRequest): ReadOperation {
  switch (request.operation) {
    case 'search':
      return search(request);
    case 'count':
      return count(request);
    case 'get_document':
      return getDocument(request);
    case 'list_indices':
      return listIndices(request);
    case 'get_mapping':
      return getMapping(request);
    case 'get_index_settings':
      return getIndexSettings(request);
    case 'list_shards':
      return listShards(request);
    case 'cluster_health':
      return clusterHealth();
    case 'explain_unassigned_shard':
      return explainUnassignedShard();
    case 'node_stats':
      return nodeStats();
    case 'top_queries':
      return topQueries(request);
  }
}

function search(request: RequestFor<'search'>): ReadOperation {
  const body = {
    query: request.query,
    aggs: request.aggs,
    sort: request.sort,
    _source: request._source,
    size: request.size,
    search_after: request.search_after,
    timeout: SEARCH_TIMEOUT,
    ...(request.profile && { profile: true }),
  } as API.Search_RequestBody;
  return {
    send: (client, options) =>
      client.search(
        { index: request.index, cancel_after_time_interval: SEARCH_TIMEOUT, body },
        options
      ),
    shape: shapeSearch,
  };
}

function shapeSearch(responseBody: unknown): Record<string, unknown> {
  const { took, timed_out, _shards, hits, aggregations, profile } =
    searchBodySchema.parse(responseBody);
  return {
    total: hits.total.value,
    totalIsLowerBound: hits.total.relation === 'gte',
    hits: hits.hits,
    ...(aggregations && { aggregations }),
    ...(profile && { profile: shapeSearchProfile(took, profile) }),
    ...partialNotice(timed_out, _shards.failed),
  };
}

function partialNotice(
  timedOut: boolean,
  failedShards: number
): { partial?: { timedOut: boolean; failedShards: number } } {
  if (!timedOut && failedShards === 0) return {};
  return { partial: { timedOut, failedShards } };
}

function count(request: RequestFor<'count'>): ReadOperation {
  const body = request.query && ({ query: request.query } as API.Count_RequestBody);
  return {
    send: (client, options) =>
      client.count({ index: request.index, ...(body && { body }) }, options),
    shape: shapeCount,
  };
}

function shapeCount(responseBody: unknown): Record<string, unknown> {
  const { count: total, _shards } = countBodySchema.parse(responseBody);
  return { count: total, ...partialNotice(false, _shards.failed) };
}

function getDocument(request: RequestFor<'get_document'>): ReadOperation {
  return {
    send: (client, options) => client.get({ index: request.index, id: request.id }, options),
    shape: shapeDocument,
  };
}

function shapeDocument(responseBody: unknown): Record<string, unknown> {
  const { found, _source } = documentBodySchema.parse(responseBody);
  return found ? { found, document: _source } : { found };
}

function listIndices(request: RequestFor<'list_indices'>): ReadOperation {
  return {
    send: (client, options) =>
      client.cat.indices({ index: request.index, format: 'json', h: INDEX_COLUMNS }, options),
    shape: shapeIndices,
  };
}

function shapeIndices(responseBody: unknown): Record<string, unknown> {
  const indices = indexRowsSchema.parse(responseBody).map((row) => ({
    health: row.health,
    status: row.status,
    name: row.index,
    primaryShards: row.pri,
    replicasPerPrimary: row.rep,
    docCount: row['docs.count'],
    size: row['store.size'],
  }));
  return { indices };
}

function getMapping(request: RequestFor<'get_mapping'>): ReadOperation {
  return {
    send: (client, options) => client.indices.getMapping({ index: request.index }, options),
    shape: shapeMapping,
  };
}

function shapeMapping(responseBody: unknown): Record<string, unknown> {
  const indices = Object.entries(mappingBodySchema.parse(responseBody)).map(
    ([index, { mappings }]) => ({ index, fields: flattenFields(mappings.properties) })
  );
  return { indices };
}

function flattenFields(
  fields: Record<string, unknown> = {},
  prefix = ''
): { field: string; type: string }[] {
  return Object.entries(fields).flatMap(([name, definition]) => {
    const { type, properties, fields: multiFields } = mappingFieldSchema.parse(definition);
    const field = `${prefix}${name}`;
    return [
      { field, type: type ?? 'object' },
      ...flattenFields(properties, `${field}.`),
      ...flattenFields(multiFields, `${field}.`),
    ];
  });
}

function getIndexSettings(request: RequestFor<'get_index_settings'>): ReadOperation {
  return {
    send: (client, options) =>
      client.indices.getSettings({ index: request.index, flat_settings: true }, options),
    shape: shapeIndexSettings,
  };
}

function shapeIndexSettings(responseBody: unknown): Record<string, unknown> {
  const indices = Object.entries(settingsBodySchema.parse(responseBody)).map(
    ([index, { settings }]) => ({ index, settings })
  );
  return { indices };
}

function listShards({ index }: RequestFor<'list_shards'>): ReadOperation {
  return {
    send: (client, options) =>
      client.cat.shards(
        {
          ...(index !== undefined && { index }),
          format: 'json',
          h: SHARD_COLUMNS,
          s: UNASSIGNED_THEN_LARGEST,
        },
        options
      ),
    shape: shapeShards,
  };
}

function shapeShards(responseBody: unknown): Record<string, unknown> {
  const shards = shardRowsSchema.parse(responseBody).map((row) => ({
    index: row.index,
    shard: row.shard,
    primary: row.prirep === 'p',
    state: row.state,
    docCount: row.docs,
    size: row.store,
    node: row.node,
    ...(row['unassigned.reason'] && { unassignedReason: row['unassigned.reason'] }),
  }));
  return { shards };
}

function explainUnassignedShard(): ReadOperation {
  return {
    send: (client, options) => client.cluster.allocationExplain({}, options),
    shape: (body) => unassignedShardSchema.parse(body),
    answerFromError: (message) =>
      message.includes(NO_UNASSIGNED_SHARDS_ERROR)
        ? { note: 'Every shard is assigned, so there is nothing to explain.' }
        : undefined,
  };
}

function nodeStats(): ReadOperation {
  return {
    send: (client, options) =>
      client.nodes.stats({ metric: [...NODE_METRICS], index_metric: [...CACHE_METRICS] }, options),
    shape: shapeNodeStats,
  };
}

function clusterHealth(): ReadOperation {
  return {
    send: (client, options) => client.cluster.health({}, options),
    shape: (body) => clusterHealthSchema.parse(body),
  };
}

function topQueries(request: RequestFor<'top_queries'>): ReadOperation {
  return {
    send: (client, options) => client.insights.topQueries({ type: request.type }, options),
    shape: (body) => shapeTopQueries(body, request.type),
  };
}

function shapeTopQueries(
  responseBody: unknown,
  type: RequestFor<'top_queries'>['type']
): Record<string, unknown> {
  const { top_queries } = topQueriesBodySchema.parse(responseBody);
  return top_queries.length > 0 ? { top_queries } : { top_queries, note: noTopQueriesNote(type) };
}

function noTopQueriesNote(type: RequestFor<'top_queries'>['type']): string {
  return `No queries were recorded recently, or recording is off, which is the Aiven default. The service setting that turns it on is \`search.insights.top_queries\` (\`${type}.enabled\`), under \`opensearch\` in \`user_config\`.`;
}
