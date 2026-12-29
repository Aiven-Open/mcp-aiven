import { z } from 'zod';

const MAX_PROFILED_SHARDS = 5;
const NANOS_PER_MILLI = 1_000_000;

interface TimedPart {
  type: string;
  description: string;
  time_in_nanos: number;
  children?: TimedPart[] | undefined;
}

const timedPartSchema: z.ZodType<TimedPart> = z.lazy(() =>
  z.object({
    type: z.string(),
    description: z.string(),
    time_in_nanos: z.number(),
    children: z.array(timedPartSchema).optional(),
  })
);

const shardProfileSchema = z.object({
  id: z.string(),
  searches: z.array(z.object({ query: z.array(timedPartSchema), rewrite_time: z.number() })),
  aggregations: z.array(timedPartSchema),
  fetch: z.array(timedPartSchema).optional(),
});

export const searchProfileSchema = z.object({ shards: z.array(shardProfileSchema) });

export function shapeSearchProfile(
  tookMs: number,
  { shards }: z.infer<typeof searchProfileSchema>
): Record<string, unknown> {
  const slowestFirst = shards.map(shapeShard).sort((a, b) => b.totalMs - a.totalMs);
  return {
    tookMs,
    profiledShards: shards.length,
    slowestShards: slowestFirst.slice(0, MAX_PROFILED_SHARDS),
  };
}

function shapeShard({
  id,
  searches,
  aggregations,
  fetch = [],
}: z.infer<typeof shardProfileSchema>): { totalMs: number } & Record<string, unknown> {
  const query = searches.flatMap((search) => search.query);
  const rewriteNanos = sum(searches.map((search) => search.rewrite_time));
  const partNanos = sum([...query, ...aggregations, ...fetch].map((part) => part.time_in_nanos));
  return {
    shard: id,
    totalMs: toMs(rewriteNanos + partNanos),
    rewriteMs: toMs(rewriteNanos),
    query: query.map(shapePart),
    aggregations: aggregations.map(shapePart),
    fetch: fetch.map(shapePart),
  };
}

function shapePart({
  type,
  description,
  time_in_nanos,
  children = [],
}: TimedPart): Record<string, unknown> {
  return {
    type,
    description,
    ms: toMs(time_in_nanos),
    ...(children.length > 0 && { children: children.map(shapePart) }),
  };
}

function toMs(nanos: number): number {
  return Number((nanos / NANOS_PER_MILLI).toFixed(3));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
