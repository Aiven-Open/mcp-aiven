import { randomUUID } from 'node:crypto';
import type {
  Indices_Create_RequestBody,
  Indices_PutMapping_RequestBody,
} from '@opensearch-project/opensearch/api/index.js';
import { z } from 'zod';
import type { SendRequest } from './client.js';
import type { RequestFor, WriteRequest } from './write-schema.js';

const SERVER_TIMEOUT = '60s';
const FIRST_FAILED_STATUS = 300;

export interface WriteOperation {
  send: SendRequest;
  shape: (body: unknown) => Record<string, unknown> | undefined;
  howToVerify: string;
}

export function writeOperation(request: WriteRequest): WriteOperation {
  switch (request.operation) {
    case 'write_documents':
      return writeDocuments(request);
    case 'create_index':
      return createIndex(request);
    case 'put_mapping':
      return putMapping(request);
  }
}

type DocumentAction = RequestFor<'write_documents'>['documents'][number];
type IdentifiedAction = DocumentAction & { id: string };

function withId(item: DocumentAction): IdentifiedAction {
  return { ...item, id: item.id ?? randomUUID() };
}

function bulkLines(item: IdentifiedAction): Record<string, unknown>[] {
  const header = { [item.action]: { _id: item.id } };
  switch (item.action) {
    case 'create':
    case 'index':
      return [header, item.document];
    case 'update':
      return [header, { doc: item.document }];
    case 'delete':
      return [header];
  }
}

const bulkItem = z.record(
  z.object({
    _id: z.string(),
    status: z.number(),
    result: z.string().optional(),
    error: z.object({ type: z.string().optional(), reason: z.string().nullish() }).optional(),
  })
);

const bulkResponse = z.object({ items: z.array(bulkItem) });

function summarizeBulk({ items }: z.infer<typeof bulkResponse>): Record<string, unknown> {
  const outcomes = items.flatMap((item) =>
    Object.entries(item).map(([action, outcome]) => ({ action, ...outcome }))
  );
  const failures = outcomes
    .filter(({ status }) => status >= FIRST_FAILED_STATUS)
    .map(({ _id, action, status, result, error }) => ({
      id: _id,
      action,
      status,
      reason: error?.reason ?? error?.type ?? result,
    }));
  return {
    succeeded: outcomes.length - failures.length,
    failed: failures.length,
    createdIds: outcomes.filter(({ result }) => result === 'created').map(({ _id }) => _id),
    failures,
  };
}

function writeDocuments({ index, documents }: RequestFor<'write_documents'>): WriteOperation {
  const items = documents.map(withId);
  const ids = items.map(({ id }) => id);
  return {
    send: (client, options) =>
      client.bulk({ index, timeout: SERVER_TIMEOUT, body: items.flatMap(bulkLines) }, options),
    shape: shapeWith(bulkResponse, summarizeBulk),
    howToVerify: `wait a second, then call aiven_opensearch_read with search on index "${index}", size ${ids.length} and query ${JSON.stringify({ ids: { values: ids } })}`,
  };
}

const createIndexResponse = z.object({
  acknowledged: z.boolean(),
  shards_acknowledged: z.boolean(),
});

function createIndex({ index, mappings, settings }: RequestFor<'create_index'>): WriteOperation {
  const body = {
    ...(mappings === undefined ? {} : { mappings }),
    ...(settings === undefined ? {} : { settings }),
  } as Indices_Create_RequestBody;
  return {
    send: (client, options) =>
      client.indices.create({ index, timeout: SERVER_TIMEOUT, body }, options),
    shape: shapeWith(createIndexResponse),
    howToVerify: checkMapping(index),
  };
}

const putMappingResponse = z.object({ acknowledged: z.boolean() });

function putMapping({ index, properties }: RequestFor<'put_mapping'>): WriteOperation {
  const body = { properties } as Indices_PutMapping_RequestBody;
  return {
    send: (client, options) =>
      client.indices.putMapping({ index, timeout: SERVER_TIMEOUT, body }, options),
    shape: shapeWith(putMappingResponse),
    howToVerify: checkMapping(index),
  };
}

function checkMapping(index: string): string {
  return `call aiven_opensearch_read with get_mapping on index "${index}"`;
}

function shapeWith<Body extends Record<string, unknown>>(
  schema: z.ZodType<Body>,
  summarize: (body: Body) => Record<string, unknown> = (body) => body
): WriteOperation['shape'] {
  return (body) => {
    const parsed = schema.safeParse(body);
    return parsed.success ? summarize(parsed.data) : undefined;
  };
}
