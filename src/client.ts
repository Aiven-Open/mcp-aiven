import createClient from 'openapi-fetch';
import type { paths } from './generated/aiven-api.js';
import type { AivenConfig, HttpMethod, RequestOptions } from './types.js';
import { AivenError } from './errors.js';
import { VERSION, API_BASE_URL } from './config.js';

/**
 * The only Aiven GET endpoints that accept the `include_secrets` flag: service list, service get,
 * service user get and integration endpoint get. When the flag is absent the API result depends on
 * the caller's role and the project settings.
 */
const SECRETS_AWARE_GET_PATHS: readonly RegExp[] = [
  /^\/project\/[^/]+\/service$/,
  /^\/project\/[^/]+\/service\/[^/]+$/,
  /^\/project\/[^/]+\/service\/[^/]+\/user\/[^/]+$/,
  /^\/project\/[^/]+\/integration_endpoint\/[^/]+$/,
];

/**
 * Send the flag explicitly as `false` unless the caller set it. Callers that need the full
 * response (the allow_secrets connection info tool, Kafka Connect `source_service`) pass `true`.
 */
function withDefaultIncludeSecrets(
  method: HttpMethod,
  path: string,
  query: RequestOptions['query']
): RequestOptions['query'] {
  if (method !== 'GET') return query;
  if (query?.['include_secrets'] !== undefined) return query;
  if (!SECRETS_AWARE_GET_PATHS.some((re) => re.test(path))) return query;
  return { ...query, include_secrets: false };
}

export class AivenClient {
  private readonly token: string | undefined;
  private readonly mcpAcornSecret: string | undefined;
  private readonly defaultTimeout: number;
  private readonly transport: 'stdio' | 'http';
  private readonly fetchClient: ReturnType<typeof createClient<paths>>;

  constructor(config: AivenConfig) {
    this.token = config.token;
    this.mcpAcornSecret = config.mcpAcornSecret;
    this.defaultTimeout = 30000;
    this.transport = config.transport;
    this.fetchClient = createClient<paths>({
      baseUrl: API_BASE_URL,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': `mcp-aiven/${VERSION}`,
      },
    });
  }

  async request<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    options?: RequestOptions
  ): Promise<T> {
    const token = options?.token ?? this.token;
    if (!token) {
      throw new AivenError(401, 'No authentication token available');
    }

    const timeout = options?.timeout ?? this.defaultTimeout;
    const perRequestHeaders = this.buildHeaders(token, options);
    const query = withDefaultIncludeSecrets(method, path, options?.query);

    const result = (await this.fetchClient.request(
      method.toLowerCase() as never,
      path as never,
      {
        params: query ? { query } : undefined,
        body: body as never,
        headers: perRequestHeaders,
        signal: AbortSignal.timeout(timeout),
      } as never,
    )) as {
      data?: unknown;
      error?: {
        message?: string;
        error_code?: string;
        more_info?: string;
        errors?: { error_code?: string }[];
      };
      response: Response;
    };

    if (result.error) {
      throw new AivenError(
        result.response.status,
        `${result.error.message ?? result.response.statusText} [${method} ${API_BASE_URL}${path}]`,
        // Most API errors carry the code only in `errors`, which typically has one element
        result.error.error_code ?? result.error.errors?.[0]?.error_code,
        result.error.more_info,
      );
    }

    if (result.response.status === 204 || result.data === undefined) {
      return {} as T;
    }

    return result.data as T;
  }

  private buildHeaders(token: string, options?: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'X-MCP-Transport': this.transport,
    };
    if (options?.toolName) {
      headers['X-MCP-Tool-Name'] = options.toolName;
    }
    if (options?.mcpClient) {
      headers['X-MCP-Client'] = options.mcpClient;
    }
    if (options?.clientIp) {
      headers['X-MCP-Client-IP'] = options.clientIp;
    }
    if (options?.requestId) {
      headers['X-MCP-Request-ID'] = options.requestId;
    }
    if (options?.toolReasoning) {
      headers['X-MCP-Tool-Reasoning'] = options.toolReasoning;
    }
    if (options?.mcpAcornAuth) {
      if (this.mcpAcornSecret) {
        headers['X-MCP-Acorn-Authorization'] = this.mcpAcornSecret;
      } else if (this.transport === 'http') {
        throw new AivenError(
          500,
          'MCP_ACORN_SECRET environment variable is required for PG Editor run-query'
        );
      }
    }
    return headers;
  }

  async get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, options);
  }

  async post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('POST', path, body, options);
  }

  async put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  async delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, undefined, options);
  }
}
