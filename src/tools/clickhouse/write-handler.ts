import { randomUUID } from 'node:crypto';
import type { AivenClient } from '../../client.js';
import type { AivenConfig, HandlerContext, ToolDefinition, ToolResult } from '../../types.js';
import {
  ClickHouseOutcome,
  ClickHouseToolName,
  ServiceCategory,
  ToolOutcome,
  WRITE_DML_ANNOTATIONS,
  toolError,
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
import { checkWriteStatement } from './validation.js';
import { ClickHouseError, ExceptionCode } from './client.js';
import { clickHouseWriteInput, type ClickHouseWriteInput } from './schemas.js';
import { CLICKHOUSE_WRITE_DESCRIPTION } from './descriptions.js';
import { CLICKHOUSE_ENGINE, tryQuery } from './shared.js';

// The client deadline is above the server limit so the server stops the statement first.
// A statement can lift the server limit with its own SETTINGS; the deadline still ends the call.
const REQUEST_TIMEOUT_MS = 65_000;
const MAX_EXECUTION_TIME_SECONDS = 60;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export function createClickHouseWriteTool(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition {
  return {
    name: ClickHouseToolName.Write,
    category: ServiceCategory.ClickHouse,
    definition: {
      title: 'Execute ClickHouse SQL Write Statement',
      description: CLICKHOUSE_WRITE_DESCRIPTION,
      inputSchema: clickHouseWriteInput,
      annotations: WRITE_DML_ANNOTATIONS,
    },
    handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
      const call: ServiceCall = {
        client,
        engine: CLICKHOUSE_ENGINE,
        transport,
        toolName: ClickHouseToolName.Write,
        context,
      };
      return recordOutcome(call, () => runWrite(call, params as ClickHouseWriteInput));
    },
  };
}

async function runWrite(call: ServiceCall, params: ClickHouseWriteInput): Promise<ToolRun> {
  const requestId = call.context?.requestId;

  const statement = checkWriteStatement(params.query);
  if (!statement.ok) {
    return { outcome: ToolOutcome.BlockedStatement, result: toolError(statement.reason) };
  }

  const refusal = await refuseWriteUnlessAllowed(call, params.project);
  if (refusal) return refusal;

  const lookup = await lookUpTarget(call, params);
  if (!lookup.ok) return lookup;

  const queryId = randomUUID();
  const queryResult = await tryQuery({
    target: lookup.target,
    sql: params.query,
    settings: buildWriteSettings({
      queryId,
      database: params.database,
      logComment: callTag(call),
    }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  if (queryResult instanceof ClickHouseError) {
    const errorClass = writeErrorClass(queryResult);
    return fail(errorClass, WRITE_ERROR_TEXT[errorClass](queryResult, queryId), requestId);
  }

  const { writtenRows } = queryResult;
  return success(ClickHouseToolName.Write, {
    ...(writtenRows === undefined ? {} : { writtenRows }),
    queryId,
  });
}

/** Exported so the tests can check the exact settings the tool sends. */
export function buildWriteSettings(options: {
  queryId: string;
  database: string | undefined;
  logComment: string;
}): Record<string, string | number> {
  return {
    query_id: options.queryId,
    max_execution_time: MAX_EXECUTION_TIME_SECONDS,
    log_comment: options.logComment,
    ...(options.database === undefined ? {} : { database: options.database }),
  };
}

type WriteErrorClass =
  | Exclude<ClickHouseOutcome, ClickHouseOutcome.QueryFailed | ClickHouseOutcome.FormatNotAllowed>
  | ToolOutcome.FailedMidExecution;

/** query_failed and format_not_allowed always come after execution started. */
function writeErrorClass(err: ClickHouseError): WriteErrorClass {
  const { outcome } = err;
  if (
    outcome === ClickHouseOutcome.QueryFailed ||
    outcome === ClickHouseOutcome.FormatNotAllowed ||
    failedMidExecution(err)
  ) {
    return ToolOutcome.FailedMidExecution;
  }
  return outcome;
}

/**
 * ClickHouse answered, and not with a refusal raised before execution, so a non-atomic
 * statement may have applied part of its blocks. A 200 means the statement ran to the end.
 */
function failedMidExecution(err: ClickHouseError): boolean {
  if (err.exceptionCode === undefined) {
    return err.httpStatus === 200 && err.outcome !== ClickHouseOutcome.ServerError;
  }
  return !refusedBeforeExecution(err);
}

/** Parse, name-resolution and permission failures; any other code can be raised mid-execution. */
const REFUSED_BEFORE_EXECUTION: ReadonlySet<ClickHouseOutcome> = new Set([
  ClickHouseOutcome.AuthFailed,
  ClickHouseOutcome.AccessDenied,
  ClickHouseOutcome.ReadonlyViolation,
]);

function refusedBeforeExecution(err: ClickHouseError): boolean {
  return (
    REFUSED_BEFORE_EXECUTION.has(err.outcome) ||
    (err.outcome === ClickHouseOutcome.SqlError &&
      (err.exceptionCode === ExceptionCode.SyntaxError || err.httpStatus === 404))
  );
}

function checkBeforeRepeating(queryId: string): string {
  return (
    `Query id: ${queryId}. Do not repeat it before checking with aiven_clickhouse_read: ` +
    `SELECT type, written_rows, exception FROM system.query_log WHERE query_id = '${queryId}' ` +
    '(entries appear after a few seconds; a statement still running is in system.processes).'
  );
}

// ---------- Error texts ----------

type WriteErrorText = (err: ClickHouseError, queryId: string) => string;

// No answer from ClickHouse about the statement: the client gave up or the response was not usable.
const outcomeUnknown: WriteErrorText = (err, queryId) =>
  `The outcome of the write is unknown: the statement may still be running or may have completed (${err.message}). ` +
  checkBeforeRepeating(queryId);

const verbatim: WriteErrorText = (err) => err.message;

const WRITE_ERROR_TEXT: Record<WriteErrorClass, WriteErrorText> = {
  [ToolOutcome.FailedMidExecution]: (err, queryId) =>
    `The write failed while it may already have been running, so part of it may have been applied. ClickHouse returned an error: ${err.message} ` +
    checkBeforeRepeating(queryId),
  [ClickHouseOutcome.Timeout]: outcomeUnknown,
  [ClickHouseOutcome.ServerError]: outcomeUnknown,
  [ClickHouseOutcome.SqlError]: (err) =>
    `The write failed. ClickHouse returned an error: ${err.message}`,
  // The client's message names the host and the socket error, so it is left out. The
  // connection may have dropped after the statement was sent.
  [ClickHouseOutcome.ConnectFailed]: (_err, queryId) =>
    'The connection to the ClickHouse service failed. If it dropped after the statement was sent, the statement may still have run. ' +
    checkBeforeRepeating(queryId),
  [ClickHouseOutcome.AccessDenied]: (err) =>
    `ClickHouse refused the statement: the service's main user does not have the privilege it needs. ${err.message}`,
  [ClickHouseOutcome.TooLarge]: verbatim,
  [ClickHouseOutcome.AuthFailed]: verbatim,
  [ClickHouseOutcome.ReadonlyViolation]: verbatim,
  [ClickHouseOutcome.TlsFailed]: verbatim,
};
