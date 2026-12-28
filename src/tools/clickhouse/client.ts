/**
 * Sends one SQL query to a ClickHouse server over its HTTPS interface and returns the rows, or
 * throws a ClickHouseError with a typed outcome. This module decides nothing about which
 * statements are allowed or which settings to send; the caller does.
 */
import type { Readable } from 'node:stream';
import { z } from 'zod';
import {
  ClickHouseLogLevel,
  createClient,
  type ClickHouseClient,
  type ExecResult,
  type ResponseHeaders,
} from '@clickhouse/client';
import { VERSION } from '../../config.js';
import { ClickHouseOutcome } from '../../types.js';
import { REDACTED_PLACEHOLDER } from '../../security.js';

export interface ClickHouseTarget {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface ClickHouseRequest {
  target: ClickHouseTarget;
  sql: string;
  /** Sent as ClickHouse settings, except query_id, which is sent as the query's id. */
  settings: Record<string, string | number>;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface ClickHouseResult {
  columns: { name: string; type: string }[];
  /**
   * Typed JSON values as ClickHouse writes them in JSONCompact: numbers, strings, null,
   * arrays and objects. 64-bit (and wider) integers and decimals are quoted strings, so
   * they are never rounded; NULL is a real null.
   */
  rows: unknown[][];
  writtenRows?: number;
}

export class ClickHouseError extends Error {
  constructor(
    readonly outcome: ClickHouseOutcome,
    message: string,
    readonly exceptionCode?: number,
    readonly httpStatus?: number
  ) {
    super(message);
    this.name = 'ClickHouseError';
  }
}

/**
 * Every response must be in this format; a query's own FORMAT clause would change it.
 * JSONCompact (not JSONCompactStrings) because only it writes NULL as a JSON null; the
 * Strings variant writes the text "ᴺᵁᴸᴸ", which cannot be told apart from that string.
 */
const RESULT_FORMAT = 'JSONCompact';

/**
 * Applied over the caller's settings so the caller cannot override them. The two quoting
 * settings keep 64-bit integers and decimals exact by sending them as strings; floats stay
 * JSON numbers, which a JS number holds exactly.
 */
const FORCED_SETTINGS = {
  default_format: RESULT_FORMAT,
  wait_end_of_query: 1,
  output_format_json_quote_64bit_integers: 1,
  output_format_json_quote_decimals: 1,
} as const;

const compactResultSchema = z.object({
  meta: z.array(z.object({ name: z.string(), type: z.string() })),
  // Checked without z.array, which would copy every row of a result that can be 8 MB.
  data: z.custom<unknown[][]>(
    (value) => Array.isArray(value) && value.every((row) => Array.isArray(row))
  ),
});

const MAX_ERROR_TEXT_LENGTH = 500;
const SOCKET_TIMEOUT_MARGIN_MS = 1_000;

type QueryResponse = ExecResult<Readable>;

export const ExceptionCode = {
  SyntaxError: 62,
  TimeoutExceeded: 159,
  Readonly: 164,
  UnknownUser: 192,
  WrongPassword: 193,
  RequiredPassword: 194,
  TooManyRowsOrBytes: 396,
  AccessDenied: 497,
  AuthenticationFailed: 516,
} as const;

const OUTCOME_BY_EXCEPTION_CODE: ReadonlyMap<number, ClickHouseOutcome> = new Map([
  [ExceptionCode.TimeoutExceeded, ClickHouseOutcome.Timeout],
  [ExceptionCode.TooManyRowsOrBytes, ClickHouseOutcome.TooLarge],
  [ExceptionCode.AuthenticationFailed, ClickHouseOutcome.AuthFailed],
  [ExceptionCode.UnknownUser, ClickHouseOutcome.AuthFailed],
  [ExceptionCode.WrongPassword, ClickHouseOutcome.AuthFailed],
  [ExceptionCode.RequiredPassword, ClickHouseOutcome.AuthFailed],
  [ExceptionCode.AccessDenied, ClickHouseOutcome.AccessDenied],
  [ExceptionCode.Readonly, ClickHouseOutcome.ReadonlyViolation],
]);

const TLS_ERROR_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'HOSTNAME_MISMATCH',
]);

/**
 * One client per call, closed when the call ends: no connection is reused across calls or
 * users. TLS is verified against Node's system trust store.
 */
export async function runClickHouseQuery(request: ClickHouseRequest): Promise<ClickHouseResult> {
  const deadline = AbortSignal.timeout(request.timeoutMs);
  let client: ClickHouseClient | undefined;
  try {
    client = openClient(request);
    const response = await sendQuery(client, request, deadline);
    return await readResult(response, request);
  } catch (err) {
    if (err instanceof ClickHouseError) throw err;
    if (deadline.aborted) {
      throw new ClickHouseError(
        ClickHouseOutcome.Timeout,
        `ClickHouse query did not finish within ${request.timeoutMs} ms`
      );
    }
    throw errorForNetworkFailure(err, request.target);
  } finally {
    await client?.close();
  }
}

function openClient({ target, timeoutMs }: ClickHouseRequest): ClickHouseClient {
  return createClient({
    url: `https://${target.host}:${target.port}`,
    username: target.user,
    password: target.password,
    application: `mcp-aiven/${VERSION}`,
    // The caller's deadline decides; the library's per-socket idle timeout is only a backstop.
    request_timeout: timeoutMs + SOCKET_TIMEOUT_MARGIN_MS,
    keep_alive: { enabled: false },
    log: { level: ClickHouseLogLevel.OFF },
  });
}

function sendQuery(
  client: ClickHouseClient,
  request: ClickHouseRequest,
  deadline: AbortSignal
): Promise<QueryResponse> {
  const { query_id: queryId, ...settings } = request.settings;
  return client.exec({
    query: request.sql,
    clickhouse_settings: { ...settings, ...FORCED_SETTINGS },
    ...(queryId === undefined ? {} : { query_id: String(queryId) }),
    abort_signal: deadline,
    ignore_error_response: true,
  });
}

async function readResult(
  response: QueryResponse,
  request: ClickHouseRequest
): Promise<ClickHouseResult> {
  const status = response.http_status_code ?? 0;
  const headers = response.response_headers;
  // A statement without a result (INSERT, DDL) sends no format header and an empty body.
  const format = headerValue(headers, 'x-clickhouse-format');
  if (status === 200 && format !== undefined && format !== RESULT_FORMAT) {
    response.stream.destroy();
    throw formatNotAllowed(format);
  }
  const body = await readBody(response.stream, request.maxResponseBytes, status);
  if (status !== 200) throw errorForResponse(status, headers, body, request.target.password);

  const hasBody = body.trim() !== '';
  if (hasBody && format === undefined) throw formatNotAllowed(format);
  const result = hasBody ? parseRows(body) : { columns: [], rows: [] };
  const writtenRows = toCount(response.summary?.written_rows);
  return writtenRows === undefined ? result : { ...result, writtenRows };
}

async function readBody(stream: Readable, maxBytes: number, status: number): Promise<string> {
  const chunks: Buffer[] = [];
  let receivedBytes = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    receivedBytes += chunk.length;
    if (receivedBytes > maxBytes) {
      stream.destroy();
      throw new ClickHouseError(
        ClickHouseOutcome.TooLarge,
        `ClickHouse response is larger than ${maxBytes} bytes; select fewer rows or columns`,
        undefined,
        status
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function headerValue(headers: ResponseHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function errorForResponse(
  status: number,
  headers: ResponseHeaders,
  body: string,
  password: string
): ClickHouseError {
  const codeHeader = headerValue(headers, 'x-clickhouse-exception-code');
  const exceptionCode = codeHeader === undefined ? undefined : Number.parseInt(codeHeader, 10);

  if (exceptionCode === undefined || Number.isNaN(exceptionCode)) {
    return new ClickHouseError(
      ClickHouseOutcome.ServerError,
      `ClickHouse returned HTTP ${status}`,
      undefined,
      status
    );
  }

  const errorText = redact(exceptionMessage(body).slice(0, MAX_ERROR_TEXT_LENGTH), password);
  return new ClickHouseError(
    outcomeForExceptionCode(exceptionCode, status),
    errorText || `ClickHouse returned HTTP ${status} with exception code ${exceptionCode}`,
    exceptionCode,
    status
  );
}

/**
 * ClickHouse's own message from an error body. Some servers send it as plain text; others,
 * because of default_format, wrap it in a result-shaped JSON document:
 * {"meta": [...], "data": [...], "rows": 0, "exception": "Code: 60. DB::Exception: ..."}.
 * The library's parseError also unwraps this, but cuts the text down to the inner message.
 */
function exceptionMessage(body: string): string {
  const text = body.trim();
  if (!text.startsWith('{')) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'exception' in parsed) {
      const exception = parsed.exception;
      if (typeof exception === 'string' && exception.trim() !== '') return exception.trim();
    }
  } catch {
    // Not a JSON document after all; the text is the best message there is.
  }
  return text;
}

/** Any exception means ClickHouse answered and the statement failed; server_error is for no answer. */
function outcomeForExceptionCode(code: number, status: number): ClickHouseOutcome {
  const known = OUTCOME_BY_EXCEPTION_CODE.get(code);
  if (known) return known;
  return status >= 400 && status < 500 ? ClickHouseOutcome.SqlError : ClickHouseOutcome.QueryFailed;
}

function errorForNetworkFailure(err: unknown, target: ClickHouseTarget): ClickHouseError {
  const cause = err instanceof Error ? err : new Error(String(err));
  const outcome = outcomeForNetworkError(errorCode(cause));
  const failure =
    outcome === ClickHouseOutcome.TlsFailed ? 'TLS verification failed' : 'Could not connect';
  const message = `${failure} to ClickHouse at ${target.host}:${target.port}: ${cause.message}`;
  return new ClickHouseError(outcome, redact(message, target.password));
}

function errorCode(err: Error): string | undefined {
  return 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

function outcomeForNetworkError(code: string | undefined): ClickHouseOutcome {
  if (
    code !== undefined &&
    (TLS_ERROR_CODES.has(code) ||
      code.startsWith('CERT_') ||
      code.startsWith('ERR_TLS_') ||
      code.startsWith('ERR_SSL_'))
  ) {
    return ClickHouseOutcome.TlsFailed;
  }
  return ClickHouseOutcome.ConnectFailed;
}

function parseRows(body: string): ClickHouseResult {
  const result = compactResultSchema.safeParse(parseJson(body));
  if (!result.success) {
    throw unusableBody(`ClickHouse returned an unexpected ${RESULT_FORMAT} body`);
  }
  return { columns: result.data.meta, rows: result.data.data };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw unusableBody('ClickHouse returned a body that is not valid JSON');
  }
}

function unusableBody(message: string): ClickHouseError {
  return new ClickHouseError(ClickHouseOutcome.ServerError, message, undefined, 200);
}

function formatNotAllowed(format: string | undefined): ClickHouseError {
  return new ClickHouseError(
    ClickHouseOutcome.FormatNotAllowed,
    `The query asked for output format ${format ?? '(none)'}; remove the FORMAT clause, results are always returned as ${RESULT_FORMAT}`,
    undefined,
    200
  );
}

function toCount(value: unknown): number | undefined {
  const count = typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN;
  return Number.isFinite(count) ? count : undefined;
}

/** Defence in depth: never let the password leave this module inside an error message. */
function redact(text: string, password: string): string {
  return password === '' ? text : text.split(password).join(REDACTED_PLACEHOLDER);
}
