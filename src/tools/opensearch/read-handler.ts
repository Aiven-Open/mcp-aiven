import { z } from 'zod';
import type { AivenClient } from '../../client.js';
import type { AivenConfig, HandlerContext, ToolDefinition, ToolResult } from '../../types.js';
import {
  OpenSearchOutcome,
  OpenSearchToolName,
  READ_ONLY_ANNOTATIONS,
  ServiceCategory,
} from '../../types.js';
import { UNTRUSTED_DATA_SUFFIX } from '../../prompts.js';
import { refuseReadIfMcpDisabled } from '../../shared/direct-service/org-access.js';
import {
  callTag,
  fail,
  lookUpTarget,
  recordOutcome,
  success,
  type ServiceCall,
  type ToolRun,
} from '../../shared/direct-service/service-call.js';
import { OpenSearchError, runOpenSearchRequest, type OpenSearchRequest } from './client.js';
import { OPENSEARCH_ENGINE } from './engine.js';
import { readOperation, type ReadOperation } from './read-operations.js';
import { openSearchReadInput, type OpenSearchReadInput } from './read-schema.js';

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const DESCRIPTION = `Read data and health from an Aiven for OpenSearch service: search, count, get a document, list indices and shards, get mappings and index settings, cluster health, node stats, and top queries by latency, CPU or memory.

Call \`list_indices\` and \`get_mapping\` first to learn index and field names. \`query\`, \`aggs\` and \`sort\` use the OpenSearch query DSL. For the next page, pass the last hit's \`sort\` values as \`search_after\` (requires \`sort\`; include a unique field in it, or ties can be skipped). \`partial\` in a result means some shards failed or the search timed out. For a yellow or red cluster, use \`list_shards\` and \`explain_unassigned_shard\`. For a slow query, set \`profile\` on \`search\`. \`node_stats\` counters add up since the node started. The hosted server cannot reach services that are only on a private network.

Example: request={"operation":"search","index":"logs-*","query":{"match":{"level":"error"}},"sort":[{"@timestamp":"desc"}],"size":20}

${UNTRUSTED_DATA_SUFFIX}`;

const READ_ERROR_TEXT: Partial<Record<OpenSearchOutcome, string>> = {
  [OpenSearchOutcome.Timeout]: `The request did not finish within ${REQUEST_TIMEOUT_MS / 1000} seconds. Narrow the query: filter to fewer documents, return fewer fields, or aggregate over less data.`,
  [OpenSearchOutcome.ConnectFailed]: 'The MCP server could not connect to the OpenSearch service.',
};

const UNEXPECTED_BODY_MESSAGE = 'OpenSearch returned a response in an unexpected format.';

export function createOpenSearchReadTool(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition {
  return {
    name: OpenSearchToolName.Read,
    category: ServiceCategory.OpenSearch,
    definition: {
      title: 'Query OpenSearch',
      description: DESCRIPTION,
      inputSchema: openSearchReadInput,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
      const call: ServiceCall = {
        client,
        engine: OPENSEARCH_ENGINE,
        transport,
        toolName: OpenSearchToolName.Read,
        context,
      };
      return recordOutcome(call, () => runRead(call, params as OpenSearchReadInput));
    },
  };
}

async function runRead(call: ServiceCall, params: OpenSearchReadInput): Promise<ToolRun> {
  const refusal = await refuseReadIfMcpDisabled(call, params.project);
  if (refusal) return refusal;

  const lookup = await lookUpTarget(call, params);
  if (!lookup.ok) return lookup;

  const operation = readOperation(params.request);
  return runOperation(call, operation, {
    target: lookup.target,
    send: operation.send,
    opaqueId: callTag(call),
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
}

async function runOperation(
  call: ServiceCall,
  { shape, answerFromError }: ReadOperation,
  request: OpenSearchRequest
): Promise<ToolRun> {
  const requestId = call.context?.requestId;
  try {
    return success(call.toolName, shape(await runOpenSearchRequest(request)));
  } catch (err) {
    if (err instanceof OpenSearchError) {
      const answer = answerFromError?.(err.message);
      if (answer) return success(call.toolName, answer);
      return fail(err.outcome, READ_ERROR_TEXT[err.outcome] ?? err.message, requestId);
    }
    if (err instanceof z.ZodError) {
      return fail(OpenSearchOutcome.ServerError, UNEXPECTED_BODY_MESSAGE, requestId);
    }
    throw err;
  }
}
