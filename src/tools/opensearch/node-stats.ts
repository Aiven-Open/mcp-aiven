import { z } from 'zod';

export const NODE_METRICS = ['os', 'jvm', 'fs', 'thread_pool', 'breaker', 'indices'] as const;
export const CACHE_METRICS = ['query_cache', 'request_cache', 'fielddata'] as const;

const cacheSchema = z.object({
  memory_size_in_bytes: z.number(),
  hit_count: z.number(),
  miss_count: z.number(),
  evictions: z.number(),
});

const threadPoolSchema = z.object({
  active: z.number(),
  queue: z.number(),
  rejected: z.number(),
});

const nodeSchema = z.object({
  name: z.string(),
  roles: z.array(z.string()),
  os: z.object({
    cpu: z.object({ percent: z.number(), load_average: z.record(z.number()).optional() }),
    mem: z.object({ total_in_bytes: z.number(), used_percent: z.number() }),
  }),
  jvm: z.object({
    uptime_in_millis: z.number(),
    mem: z.object({ heap_used_percent: z.number(), heap_max_in_bytes: z.number() }),
    gc: z.object({
      collectors: z.record(
        z.object({ collection_count: z.number(), collection_time_in_millis: z.number() })
      ),
    }),
  }),
  fs: z.object({
    total: z.object({ total_in_bytes: z.number(), available_in_bytes: z.number() }),
  }),
  indices: z.object({
    query_cache: cacheSchema,
    request_cache: cacheSchema,
    fielddata: cacheSchema.pick({ memory_size_in_bytes: true, evictions: true }),
  }),
  breakers: z.record(z.object({ tripped: z.number() })),
  thread_pool: z.record(threadPoolSchema),
});

const nodeStatsBodySchema = z.object({
  _nodes: z.object({ failed: z.number() }),
  nodes: z.record(nodeSchema),
});

export function shapeNodeStats(responseBody: unknown): Record<string, unknown> {
  const { _nodes, nodes } = nodeStatsBodySchema.parse(responseBody);
  return {
    nodes: Object.values(nodes).map(shapeNode),
    ...(_nodes.failed > 0 && { failedNodes: _nodes.failed }),
  };
}

function shapeNode(node: z.infer<typeof nodeSchema>): Record<string, unknown> {
  const { name, roles, os, jvm, fs, indices, breakers, thread_pool } = node;
  return {
    name,
    roles,
    uptime_in_millis: jvm.uptime_in_millis,
    cpu: os.cpu,
    memory: os.mem,
    heap: jvm.mem,
    garbage_collection: jvm.gc.collectors,
    disk: fs.total,
    caches: indices,
    tripped_breakers: pickEntries(breakers, ({ tripped }) => tripped > 0),
    busy_thread_pools: pickEntries(thread_pool, ({ queue, rejected }) => queue > 0 || rejected > 0),
  };
}

function pickEntries<Value>(
  entries: Record<string, Value>,
  keep: (value: Value) => boolean
): Record<string, Value> {
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => keep(value)));
}
