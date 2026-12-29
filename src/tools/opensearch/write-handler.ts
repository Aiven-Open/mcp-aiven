import type { AivenClient } from '../../client.js';
import type { AivenConfig, HandlerContext, ToolDefinition, ToolResult } from '../../types.js';
import {
  OpenSearchOutcome,
  OpenSearchToolName,
  ServiceCategory,
  WRITE_DML_ANNOTATIONS,
} from '../../types.js';
import { refuseWriteUnlessAllowed } from '../../shared/direct-service/org-access.js';
import {
  callTag,
  fail,
  lookUpTarget,
  recordOutcome,
  success,
  type ServiceCall,
  type ToolRun,
} from '../../shared/direct-service/service-call.js';
import { OpenSearchError, runOpenSearchRequest } from './client.js';
import { OPENSEARCH_ENGINE } from './engine.js';
import { writeOperation } from './write-operations.js';
import { openSearchWriteInput, type OpenSearchWriteInput } from './write-schema.js';

const REQUEST_TIMEOUT_MS = 65_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const DESCRIPTION = `Write to an Aiven for OpenSearch service: create, replace, update or delete documents, create an index, or add fields to a mapping. It cannot delete an index or change the type of an existing field.

Documents are applied one by one: check \`failures\`, since some can fail while others succeed. Writing to a missing index usually creates it with guessed field types, so use \`create_index\` first. Data streams accept only the \`create\` action. New documents become searchable after about a second. If an error says the outcome is unknown, check with aiven_opensearch_read before repeating the write. The hosted server cannot reach services that are only on a private network.

Example: request={"operation":"write_documents","index":"products","documents":[{"action":"index","id":"1","document":{"name":"Lamp","price":20}}]}`;

const NOTHING_APPLIED: ReadonlySet<OpenSearchOutcome> = new Set([
  OpenSearchOutcome.AuthFailed,
  OpenSearchOutcome.AccessDenied,
  OpenSearchOutcome.RequestRejected,
  OpenSearchOutcome.TlsFailed,
]);

export function createOpenSearchWriteTool(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition {
  return {
    name: OpenSearchToolName.Write,
    category: ServiceCategory.OpenSearch,
    definition: {
      title: 'Write to OpenSearch',
      description: DESCRIPTION,
      inputSchema: openSearchWriteInput,
      annotations: WRITE_DML_ANNOTATIONS,
    },
    handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
      const call: ServiceCall = {
        client,
        engine: OPENSEARCH_ENGINE,
        transport,
        toolName: OpenSearchToolName.Write,
        context,
      };
      return recordOutcome(call, () => runWrite(call, params as OpenSearchWriteInput));
    },
  };
}

async function runWrite(call: ServiceCall, params: OpenSearchWriteInput): Promise<ToolRun> {
  const requestId = call.context?.requestId;

  const refusal = await refuseWriteUnlessAllowed(call, params.project);
  if (refusal) return refusal;

  const lookup = await lookUpTarget(call, params);
  if (!lookup.ok) return lookup;

  const { send, shape, howToVerify } = writeOperation(params.request);
  let body: unknown;
  try {
    body = await runOpenSearchRequest({
      target: lookup.target,
      send,
      opaqueId: callTag(call),
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxResponseBytes: MAX_RESPONSE_BYTES,
    });
  } catch (err) {
    if (!(err instanceof OpenSearchError)) throw err;
    return fail(err.outcome, errorText(err, howToVerify), requestId);
  }

  const payload = shape(body);
  if (!payload) {
    const message = unknownOutcomeText('OpenSearch sent an unexpected response', howToVerify);
    return fail(OpenSearchOutcome.ServerError, message, requestId);
  }
  return success(OpenSearchToolName.Write, payload);
}

function errorText({ outcome, message }: OpenSearchError, howToVerify: string): string {
  if (NOTHING_APPLIED.has(outcome)) return message;
  const cause =
    outcome === OpenSearchOutcome.ConnectFailed
      ? 'the connection to the OpenSearch service failed'
      : message;
  return unknownOutcomeText(cause, howToVerify);
}

function unknownOutcomeText(cause: string, howToVerify: string): string {
  return (
    `The outcome of the write is unknown: it may have been applied (${cause}). ` +
    `Do not repeat it before checking: ${howToVerify}.`
  );
}
