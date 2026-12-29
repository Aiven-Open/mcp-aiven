import type { AivenClient } from '../../client.js';
import type { AivenConfig, HandlerContext, ToolDefinition, ToolResult } from '../../types.js';
import {
  ClickHouseOutcome,
  ClickHouseToolName,
  READ_ONLY_ANNOTATIONS,
  ServiceCategory,
  ToolOutcome,
  toolError,
} from '../../types.js';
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
import { checkReadStatement } from './validation.js';
import { ClickHouseError, type ClickHouseResult } from './client.js';
import { clickHouseReadInput, type ClickHouseReadInput } from './schemas.js';
import { CLICKHOUSE_READ_DESCRIPTION } from './descriptions.js';
import { CLICKHOUSE_ENGINE, tryQuery } from './shared.js';

const REQUEST_TIMEOUT_MS = 30_000;
// Below REQUEST_TIMEOUT_MS so the server stops the query and reports it before the client gives up.
const MAX_EXECUTION_TIME_SECONDS = 25;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

// The client's connect_failed message names the host and the socket error, which may carry the resolved address.
const READ_ERROR_TEXT: Partial<Record<ClickHouseOutcome, (err: ClickHouseError) => string>> = {
  [ClickHouseOutcome.Timeout]: () =>
    `The query did not finish within ${MAX_EXECUTION_TIME_SECONDS} seconds. Narrow it: filter to fewer rows, select fewer columns, or aggregate.`,
  [ClickHouseOutcome.QueryFailed]: (err) =>
    `The query failed. ClickHouse returned an error: ${err.message}`,
  [ClickHouseOutcome.ConnectFailed]: () =>
    'The MCP server could not connect to the ClickHouse service.',
};

export function createClickHouseReadTool(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition {
  return {
    name: ClickHouseToolName.Read,
    category: ServiceCategory.ClickHouse,
    definition: {
      title: 'Run Read-Only ClickHouse SQL Query',
      description: CLICKHOUSE_READ_DESCRIPTION,
      inputSchema: clickHouseReadInput,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
      const call: ServiceCall = {
        client,
        engine: CLICKHOUSE_ENGINE,
        transport,
        toolName: ClickHouseToolName.Read,
        context,
      };
      return recordOutcome(call, () => runRead(call, params as ClickHouseReadInput));
    },
  };
}

async function runRead(call: ServiceCall, params: ClickHouseReadInput): Promise<ToolRun> {
  const requestId = call.context?.requestId;

  const statement = checkReadStatement(params.query);
  if (!statement.ok) {
    return { outcome: ToolOutcome.BlockedStatement, result: toolError(statement.reason) };
  }

  const refusal = await refuseReadIfMcpDisabled(call, params.project);
  if (refusal) return refusal;

  const lookup = await lookUpTarget(call, params);
  if (!lookup.ok) return lookup;

  const queryResult = await tryQuery({
    target: lookup.target,
    sql: params.query,
    settings: buildReadSettings({
      limit: params.limit,
      offset: params.offset,
      database: params.database,
      logComment: callTag(call),
    }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  if (queryResult instanceof ClickHouseError) {
    return fail(queryResult.outcome, readErrorMessage(queryResult), requestId);
  }

  return success(ClickHouseToolName.Read, toPage(queryResult, params.limit));
}

/** Exported so the tests can check the exact settings the tool sends. */
export function buildReadSettings(options: {
  limit: number;
  offset: number;
  database: string | undefined;
  logComment: string;
}): Record<string, string | number> {
  return {
    readonly: 1,
    // One extra row tells whether there is another page.
    limit: options.limit + 1,
    offset: options.offset,
    max_execution_time: MAX_EXECUTION_TIME_SECONDS,
    cancel_http_readonly_queries_on_client_close: 1,
    log_comment: options.logComment,
    ...(options.database === undefined ? {} : { database: options.database }),
  };
}

function toPage(
  result: ClickHouseResult,
  limit: number
): { columns: ClickHouseResult['columns']; rows: unknown[][]; rowCount: number; hasMore: boolean } {
  const hasMore = result.rows.length > limit;
  const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
  return { columns: result.columns, rows, rowCount: rows.length, hasMore };
}

function readErrorMessage(err: ClickHouseError): string {
  return READ_ERROR_TEXT[err.outcome]?.(err) ?? err.message;
}
