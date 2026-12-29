import { z } from 'zod';
import {
  documentId,
  exactIndex,
  indexPattern,
  jsonObject,
  refuseInexactIntegers,
  serviceFields,
} from './schemas.js';

const DEFAULT_SIZE = 10;
const MAX_SIZE = 100;

const query = (): z.ZodOptional<ReturnType<typeof jsonObject>> =>
  jsonObject().optional().describe('Query DSL query; default matches all');

const search = z.strictObject({
  operation: z.literal('search'),
  index: indexPattern(),
  query: query(),
  aggs: jsonObject().optional().describe('Query DSL aggregations'),
  sort: z
    .array(z.union([z.string(), jsonObject()]))
    .optional()
    .describe('Sort order: field names or sort objects'),
  _source: z.array(z.string()).optional().describe('Source fields to return; default all'),
  size: z
    .number()
    .int()
    .min(0)
    .max(MAX_SIZE)
    .default(DEFAULT_SIZE)
    .describe(`Hits to return, 0-${MAX_SIZE}; default ${DEFAULT_SIZE}`),
  search_after: z
    .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional()
    .describe("`sort` values of the previous page's last hit"),
  profile: z
    .boolean()
    .default(false)
    .describe('Also return where the time went, for finding why a query is slow; adds overhead'),
});

const count = z.strictObject({
  operation: z.literal('count'),
  index: indexPattern(),
  query: query(),
});

const getDocument = z.strictObject({
  operation: z.literal('get_document'),
  index: exactIndex().describe(
    'Index name, or alias of a single index; use search for data streams'
  ),
  id: documentId(),
});

const listIndices = z.strictObject({
  operation: z.literal('list_indices'),
  index: indexPattern()
    .default('*')
    .describe(
      'Index name pattern or comma-separated list; default *, which skips hidden indices (.* includes hidden ones starting with a dot)'
    ),
});

const getMapping = z.strictObject({
  operation: z.literal('get_mapping'),
  index: indexPattern(),
});

const getIndexSettings = z.strictObject({
  operation: z.literal('get_index_settings'),
  index: indexPattern(),
});

const listShards = z.strictObject({
  operation: z.literal('list_shards'),
  index: indexPattern()
    .optional()
    .describe('Index name pattern or comma-separated list; default all, including hidden'),
});

const explainUnassignedShard = z.strictObject({
  operation: z.literal('explain_unassigned_shard'),
});

const nodeStats = z.strictObject({
  operation: z.literal('node_stats'),
});

const clusterHealth = z.strictObject({
  operation: z.literal('cluster_health'),
});

const topQueries = z.strictObject({
  operation: z.literal('top_queries'),
  type: z
    .enum(['latency', 'cpu', 'memory'])
    .default('latency')
    .describe('Metric to rank queries by; default latency'),
});

export const openSearchReadInput = z.strictObject({
  ...serviceFields,
  request: z
    .discriminatedUnion('operation', [
      search,
      count,
      getDocument,
      listIndices,
      getMapping,
      getIndexSettings,
      listShards,
      clusterHealth,
      explainUnassignedShard,
      nodeStats,
      topQueries,
    ])
    .superRefine(refuseInexactIntegers)
    .describe('The read operation and its parameters'),
});

export type OpenSearchReadInput = z.infer<typeof openSearchReadInput>;
export type ReadRequest = OpenSearchReadInput['request'];
export type RequestFor<Operation extends ReadRequest['operation']> = Extract<
  ReadRequest,
  { operation: Operation }
>;
