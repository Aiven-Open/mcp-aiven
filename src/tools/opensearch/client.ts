import type { ClientRequest, IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { Client, Connection } from '@opensearch-project/opensearch';
import type {
  ApiResponse,
  TransportRequestOptions,
  TransportRequestPromise,
} from '@opensearch-project/opensearch/lib/Transport.js';
import { z } from 'zod';
import { REDACTED_PLACEHOLDER } from '../../security.js';
import type { ServiceTarget } from '../../shared/direct-service/endpoint.js';
import { OpenSearchOutcome, OpenSearchToolName } from '../../types.js';

export type SendRequest = (
  client: Client,
  options: TransportRequestOptions
) => TransportRequestPromise<ApiResponse>;

export interface OpenSearchRequest {
  target: ServiceTarget;
  send: SendRequest;
  opaqueId: string;
  timeoutMs: number;
  maxResponseBytes: number;
}

export class OpenSearchError extends Error {
  constructor(
    readonly outcome: OpenSearchOutcome,
    message: string,
    readonly httpStatus?: number
  ) {
    super(message);
    this.name = 'OpenSearchError';
  }
}

const MAX_ERROR_TEXT_LENGTH = 500;
const SOCKET_TIMEOUT_MARGIN_MS = 1_000;
const TLS_ERROR_MESSAGE = /certificate/i;
const INTEGER_LITERAL = /^-?\d+$/;
const INDEX_NOT_FOUND_TYPE = 'index_not_found_exception';
const INDEX_NOT_FOUND_HINT = `Call ${OpenSearchToolName.Read} with list_indices to see the available indices.`;

const errorCauseSchema = z.object({ type: z.string(), reason: z.string().nullish() });
const errorBodySchema = z.object({
  error: z.union([
    z.string(),
    errorCauseSchema.extend({ root_cause: z.array(errorCauseSchema).optional() }),
  ]),
});
type ErrorBody = z.infer<typeof errorBodySchema>;

type ParseJsonWithSource = (
  text: string,
  reviver: (key: string, value: unknown, context: { source?: string }) => unknown
) => unknown;
const parseJsonWithSource = JSON.parse as ParseJsonWithSource;

export async function runOpenSearchRequest(request: OpenSearchRequest): Promise<unknown> {
  const client = openClient(request);
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, request.timeoutMs);
  let status: number | undefined;
  try {
    const pending = request.send(client, { asStream: true, opaqueId: request.opaqueId });
    deadline.signal.addEventListener('abort', () => {
      pending.abort();
    });
    const response = await pending;
    status = response.statusCode ?? 0;
    const body = await readBody(response.body as Readable, request.maxResponseBytes, status);
    return parseResponse(status, body, request.target.password);
  } catch (err) {
    if (deadline.signal.aborted) throw timeoutError(request.timeoutMs, status);
    if (err instanceof OpenSearchError) throw err;
    throw errorForNetworkFailure(err, request.target.password, status);
  } finally {
    clearTimeout(timer);
    await client.close();
  }
}

class StdoutSafeConnection extends Connection {
  override request(...[params, callback]: Parameters<Connection['request']>): ClientRequest {
    const request = super.request(params, (err: Error | null, response: IncomingMessage | null) => {
      if (response) replaceLoggingErrorListener(request);
      callback(err, response);
    });
    return request;
  }
}

function replaceLoggingErrorListener(request: ClientRequest): void {
  request.removeAllListeners('error');
  request.on('error', () => undefined);
}

function openClient({ target, timeoutMs }: OpenSearchRequest): Client {
  return new Client({
    node: `https://${target.host}:${target.port}`,
    auth: { username: target.user, password: target.password },
    agent: { keepAlive: false },
    maxRetries: 0,
    requestTimeout: timeoutMs + SOCKET_TIMEOUT_MARGIN_MS,
    Connection: StdoutSafeConnection,
  });
}

async function readBody(stream: Readable, maxBytes: number, status: number): Promise<string> {
  const chunks: Buffer[] = [];
  let receivedBytes = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    receivedBytes += chunk.length;
    if (receivedBytes > maxBytes) {
      stream.destroy();
      throw new OpenSearchError(
        OpenSearchOutcome.TooLarge,
        `OpenSearch response is larger than ${maxBytes} bytes; request fewer documents or fields`,
        status
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseResponse(status: number, body: string, password: string): unknown {
  const parsed = parseJson(body);
  const isSuccess = status >= 200 && status < 300;
  if (isSuccess && parsed === undefined) {
    throw new OpenSearchError(
      OpenSearchOutcome.ServerError,
      'OpenSearch returned a body that is not valid JSON',
      status
    );
  }
  if (isSuccess || isDocumentNotFound(status, parsed)) return parsed;
  throw new OpenSearchError(
    outcomeForStatus(status),
    errorText(parsed, password) ?? `OpenSearch returned HTTP ${status}`,
    status
  );
}

function parseJson(body: string): unknown {
  try {
    return parseJsonWithSource(body, (_key, value, { source }) =>
      isRoundedInteger(value, source) ? source : value
    );
  } catch {
    return undefined;
  }
}

function isRoundedInteger(value: unknown, source: string | undefined): boolean {
  return (
    typeof value === 'number' &&
    !Number.isSafeInteger(value) &&
    source !== undefined &&
    INTEGER_LITERAL.test(source)
  );
}

function isDocumentNotFound(status: number, parsed: unknown): boolean {
  return (
    status === 404 &&
    typeof parsed === 'object' &&
    parsed !== null &&
    !Object.hasOwn(parsed, 'error')
  );
}

function outcomeForStatus(status: number): OpenSearchOutcome {
  if (status === 401) return OpenSearchOutcome.AuthFailed;
  if (status === 403) return OpenSearchOutcome.AccessDenied;
  if (status >= 400 && status < 500) return OpenSearchOutcome.RequestRejected;
  return OpenSearchOutcome.ServerError;
}

function errorText(parsed: unknown, password: string): string | undefined {
  const result = errorBodySchema.safeParse(parsed);
  if (!result.success) return undefined;
  const { error } = result.data;
  const text = redact(describeError(error), password).slice(0, MAX_ERROR_TEXT_LENGTH);
  return isIndexNotFound(error) ? `${text}. ${INDEX_NOT_FOUND_HINT}` : text;
}

function isIndexNotFound(error: ErrorBody['error']): boolean {
  return typeof error !== 'string' && error.type === INDEX_NOT_FOUND_TYPE;
}

function describeError(error: ErrorBody['error']): string {
  if (typeof error === 'string') return error;
  const reason = error.root_cause?.[0]?.reason ?? error.reason;
  return reason ? `${error.type}: ${reason}` : error.type;
}

function timeoutError(timeoutMs: number, status: number | undefined): OpenSearchError {
  return new OpenSearchError(
    OpenSearchOutcome.Timeout,
    `OpenSearch request did not finish within ${timeoutMs} ms`,
    status
  );
}

function errorForNetworkFailure(
  err: unknown,
  password: string,
  status: number | undefined
): OpenSearchError {
  const cause = err instanceof Error ? err.message : String(err);
  const isTlsFailure = TLS_ERROR_MESSAGE.test(cause);
  const failure = isTlsFailure ? 'TLS verification failed for' : 'Connection failed to';
  return new OpenSearchError(
    isTlsFailure ? OpenSearchOutcome.TlsFailed : OpenSearchOutcome.ConnectFailed,
    redact(`${failure} OpenSearch: ${cause}`, password),
    status
  );
}

function redact(text: string, password: string): string {
  return password === '' ? text : text.split(password).join(REDACTED_PLACEHOLDER);
}
