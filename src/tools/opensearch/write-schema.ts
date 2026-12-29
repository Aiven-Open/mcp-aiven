import { z } from 'zod';
import {
  documentId,
  exactIndex,
  jsonObject,
  refuseInexactIntegers,
  serviceFields,
} from './schemas.js';

const MAX_DOCUMENTS = 100;

const document = (): ReturnType<typeof jsonObject> => jsonObject().describe('Document body');

const documentAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    id: documentId()
      .optional()
      .describe('Document _id, generated if omitted; fails if it already exists'),
    document: document(),
  }),
  z.strictObject({ action: z.literal('index'), id: documentId(), document: document() }),
  z.strictObject({
    action: z.literal('update'),
    id: documentId(),
    document: jsonObject().describe('Partial document, merged into the existing one'),
  }),
  z.strictObject({ action: z.literal('delete'), id: documentId() }),
]);

const writeRequest = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('write_documents'),
    index: exactIndex(),
    documents: z
      .array(documentAction)
      .min(1)
      .max(MAX_DOCUMENTS)
      .describe(
        `1-${MAX_DOCUMENTS} actions: create (new only), index (create or replace), update, delete`
      ),
  }),
  z.strictObject({
    operation: z.literal('create_index'),
    index: exactIndex(),
    mappings: jsonObject().optional().describe('Index mappings, e.g. {"properties":{...}}'),
    settings: jsonObject().optional().describe('Index settings, e.g. {"number_of_shards":1}'),
  }),
  z.strictObject({
    operation: z.literal('put_mapping'),
    index: exactIndex(),
    properties: jsonObject().describe('New fields, e.g. {"price":{"type":"float"}}'),
  }),
]);

export const openSearchWriteInput = z.strictObject({
  ...serviceFields,
  request: writeRequest.superRefine(refuseInexactIntegers).describe('The write to perform'),
});

export type OpenSearchWriteInput = z.infer<typeof openSearchWriteInput>;
export type WriteRequest = OpenSearchWriteInput['request'];
export type RequestFor<Operation extends WriteRequest['operation']> = Extract<
  WriteRequest,
  { operation: Operation }
>;
