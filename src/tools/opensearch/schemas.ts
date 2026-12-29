import { z } from 'zod';
import { reasoningField } from '../shared-schemas.js';

export const serviceFields = {
  project: z.string().describe('Aiven project name'),
  service_name: z.string().describe('Aiven for OpenSearch service name'),
  reasoning: reasoningField,
};

const INDEX_PATTERN_MESSAGE =
  'Use index names separated by commas, with * as a wildcard. Spaces and / \\ ? " < > | # : are not allowed, and the first character cannot be _, + or -.';
const EXACT_INDEX_MESSAGE =
  'Use one exact index name: lowercase letters, digits, ".", "_" and "-", starting with a letter or digit, up to 255 characters. Wildcards and names starting with "." are not allowed.';
const DOCUMENT_ID_MESSAGE = 'A document _id cannot be "." or "..".';

export const indexPattern = (): z.ZodString =>
  z
    .string()
    .max(1024)
    .regex(/^(?!\.{1,2}$)[^\s/\\?"<>|#:_+-][^\s/\\?"<>|#:]*$/, INDEX_PATTERN_MESSAGE)
    .describe('Index, alias or data stream; accepts wildcards and a comma-separated list');

export const exactIndex = (): z.ZodString =>
  z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,254}$/, EXACT_INDEX_MESSAGE)
    .describe('Exact index, alias or data stream name; no wildcards');

export const documentId = (): z.ZodString =>
  z
    .string()
    .min(1)
    .max(512)
    .regex(/^(?!\.{1,2}$)/, DOCUMENT_ID_MESSAGE)
    .describe('Document _id');

export const jsonObject = (): z.ZodRecord<z.ZodString, z.ZodUnknown> => z.record(z.unknown());

const INEXACT_INTEGER_MESSAGE =
  'This integer is too large to be sent exactly as a JSON number. Send it as a string.';

export function refuseInexactIntegers(
  value: unknown,
  context: z.RefinementCtx,
  path: string[] = []
): void {
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: INEXACT_INTEGER_MESSAGE, path });
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    refuseInexactIntegers(child, context, [...path, key]);
  }
}
