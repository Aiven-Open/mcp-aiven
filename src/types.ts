import type { z } from 'zod';
import type { CallToolResult, TextContent } from '@modelcontextprotocol/sdk/types.js';
import { applyToolResultCharCap } from './tool-result-limit.js';
import type { McpPolicyResult } from './org-policy.js';

export enum ServiceCategory {
  Core = 'core',
  Pg = 'pg',
  Kafka = 'kafka',
  Application = 'application',
  Integrations = 'integrations',
  OpenSearch = 'opensearch',
  Context = 'context',
  ClickHouse = 'clickhouse',
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface AivenConfig {
  readonly token: string | undefined;
  readonly readOnly: boolean;
  readonly transport: 'stdio' | 'http';
  readonly categories: ReadonlySet<ServiceCategory> | undefined;
  readonly allowSecrets: boolean;
  readonly writeAllowlist: ReadonlySet<string> | undefined;
  readonly mcpAcornSecret: string | undefined;
}

export interface McpRequestOptions {
  readonly readOnly: boolean;
  readonly categories: ReadonlySet<ServiceCategory> | undefined;
  readonly allowSecrets: boolean;
  readonly writeAllowlist: ReadonlySet<string> | undefined;
  readonly clientIp?: string | undefined;
  /** Every MCP-enabled organization of the user restricts MCP to read-only (see org-policy.ts). */
  readonly orgReadOnly?: boolean | undefined;
}

export type McpServerFactory = (
  options: McpRequestOptions
) => import('@modelcontextprotocol/sdk/server/mcp.js').McpServer;

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined> | undefined;
  timeout?: number | undefined;
  token?: string | undefined;
  toolName?: string | undefined;
  mcpClient?: string | undefined;
  clientIp?: string | undefined;
  requestId?: string | undefined;
  toolReasoning?: string | null | undefined;
  mcpAcornAuth?: boolean | undefined;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const CREATE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

export const UPDATE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const DELETE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

export const WRITE_DML_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

export type ToolResult = CallToolResult;

export interface HandlerContext {
  token?: string | undefined;
  mcpClient?: string | undefined;
  clientIp?: string | undefined;
  requestId?: string | undefined;
  toolReasoning?: string | null | undefined;
  confirm?: ((message: string) => Promise<boolean>) | undefined;
  /** The MCP policy read for this call before a write tool's handler runs (see guardWriteTool). */
  orgPolicy?: McpPolicyResult | undefined;
}

export interface ToolDefinition<TInput extends z.ZodType = z.ZodType> {
  name: string;
  category: ServiceCategory;
  definition: {
    title: string;
    description: string;
    inputSchema: TInput;
    annotations: ToolAnnotations;
    outputSchema?: z.ZodType | undefined;
  };
  handler: (params: z.infer<TInput>, context?: HandlerContext) => Promise<ToolResult>;
}

function textContent(text: string): TextContent {
  return { type: 'text' as const, text };
}

export function toolSuccess(data: string | Record<string, unknown>, toolName?: string): ToolResult {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  const capped = applyToolResultCharCap(text, toolName);
  return {
    content: [textContent(capped)],
  };
}

export function toolError(message: string): ToolResult {
  return {
    content: [textContent(message)],
    isError: true,
  };
}

export function toolErrorWithRequestId(message: string, requestId?: string): ToolResult {
  const text = requestId
    ? `${message}\nRequest ID: ${requestId} (share this for support)\n` +
      'If this is an Aiven MCP bug or the user needs something Aiven does not support, ' +
      'call `aiven_send_feedback` if available; the user approves the call.'
    : message;
  return toolError(text);
}

export interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  default?: unknown;
  nullable?: boolean;
  additionalProperties?: boolean | JsonSchema;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  format?: string;
}

export interface ResponseFilterConfig {
  key: string;
  fields?: string[];
  search_fields?: string[];
  default_limit?: number;
}

export type ToolSpec = ApiToolConfig;

export interface ApiToolConfig {
  name: string;
  title: string;
  description: string;
  category: ServiceCategory;
  method: HttpMethod;
  path: string;
  inputSchema: z.ZodType;
  annotations: ToolAnnotations;
  defaults?: Record<string, unknown> | undefined;
  /** Send the non-path params as an object under this key. `defaults` stay at the top level. */
  bodyKey?: string | undefined;
  responseFilter?: ResponseFilterConfig | undefined;
  /** Validate or enrich request context before the Aiven API mutation is sent. */
  validateParams?:
    | ((args: Record<string, unknown>, context?: HandlerContext) => void | Promise<void>)
    | undefined;
  /** Response redaction override for tools with typed, known-safe configuration fields. */
  redactResponse?: ((data: Record<string, unknown>) => Record<string, unknown>) | undefined;
  /** Transform applied to the redacted response before `responseFilter`, so its filtering is
   *  reflected in search, `total`, and pagination. Receives the input args. */
  preFilter?:
    | ((data: Record<string, unknown>, args: Record<string, unknown>) => Record<string, unknown>)
    | undefined;
  /** Transform applied to the (redacted, filtered) response before it is returned. Receives
   *  the input args so it can scope the response to what the caller requested. */
  postProcess?:
    | ((data: Record<string, unknown>, args: Record<string, unknown>) => Record<string, unknown>)
    | undefined;
  /** Server-authored guidance placed before the untrusted response. It must not echo values from
   *  the response or the input args. */
  guidance?: ((args: Record<string, unknown>) => string | undefined) | undefined;
  /** Input params consumed client-side (by preFilter or postProcess) — never forwarded to the Aiven API. */
  clientOnlyParams?: readonly string[] | undefined;
}

export interface ServiceConnectionInfo {
  host: string;
  port: number;
  user: string;
  password: string;
  dbname: string;
}

export enum PgToolName {
  OptimizeQuery = 'aiven_pg_optimize_query',
  Read = 'aiven_pg_read',
  Write = 'aiven_pg_write',
}

export enum PgQueryMode {
  ReadOnly = 'read-only',
  ReadWrite = 'read-write',
}

export interface ExecutePgQueryOptions {
  project: string;
  service_name: string;
  query: string;
  database?: string | undefined;
  schema?: string | undefined;
  mode: PgQueryMode;
  limit?: number | undefined;
  offset?: number | undefined;
  token?: string | undefined;
  mcpClient?: string | undefined;
  clientIp?: string | undefined;
  toolName?: string | undefined;
  requestId?: string | undefined;
  toolReasoning?: string | null | undefined;
}

// ---------- Direct service connections ----------

/** How a call to a directly connected service ended, apart from the engine's own outcomes; logged as outcome=<value>. */
export enum ToolOutcome {
  Success = 'success',
  BlockedStatement = 'blocked_statement',
  ApiError = 'api_error',
  PolicyReadOnly = 'policy_read_only',
  PolicyMcpDisabled = 'policy_mcp_disabled',
  PolicyUnknown = 'policy_unknown',
  FailedMidExecution = 'failed_mid_execution',
}

export enum EndpointFailure {
  WrongServiceType = 'wrong_service_type',
  NotRunning = 'not_running',
  NoEndpoint = 'no_endpoint',
  NoCredentials = 'no_credentials',
  PrivateNetwork = 'private_network',
}

// ---------- ClickHouse ----------

export enum ClickHouseToolName {
  Read = 'aiven_clickhouse_read',
  Write = 'aiven_clickhouse_write',
}

export enum ClickHouseOutcome {
  Timeout = 'timeout',
  TooLarge = 'too_large',
  AuthFailed = 'auth_failed',
  AccessDenied = 'access_denied',
  ReadonlyViolation = 'readonly_violation',
  FormatNotAllowed = 'format_not_allowed',
  SqlError = 'sql_error',
  QueryFailed = 'query_failed',
  ServerError = 'server_error',
  ConnectFailed = 'connect_failed',
  TlsFailed = 'tls_failed',
}

// ---------- OpenSearch ----------

export enum OpenSearchToolName {
  Read = 'aiven_opensearch_read',
  Write = 'aiven_opensearch_write',
}

export enum OpenSearchOutcome {
  Timeout = 'timeout',
  TooLarge = 'too_large',
  AuthFailed = 'auth_failed',
  AccessDenied = 'access_denied',
  RequestRejected = 'request_rejected',
  ServerError = 'server_error',
  ConnectFailed = 'connect_failed',
  TlsFailed = 'tls_failed',
}

// ---------- Application ----------

export enum ApplicationToolName {
  Create = 'aiven_application_create',
  Deploy = 'aiven_application_deploy',
  Redeploy = 'aiven_application_redeploy',
  CustomDomainVerify = 'aiven_application_custom_domain_verify',
  VcsIntegrationInitialize = 'aiven_vcs_integration_initialize',
  VcsIntegrationList = 'aiven_vcs_integration_list',
  VcsIntegrationRepositoryList = 'aiven_vcs_integration_repository_list',
  VcsIntegrationRepositoryBranchList = 'aiven_vcs_integration_repository_branch_list',
  VcsIntegrationRepositoryContainerManifestFilesList = 'aiven_vcs_integration_repository_container_manifest_files_list',
  VcsIntegrationRepositoryScanContainerManifest = 'aiven_vcs_integration_repository_scan_container_manifest',
}

// ---------- Kafka ----------

export enum KafkaToolName {
  ConnectCreateConnector = 'aiven_kafka_connect_create_connector',
  ConnectEditConnector = 'aiven_kafka_connect_edit_connector',
}

// ---------- Docs ----------

export enum DocsToolName {
  Search = 'aiven_docs_search',
}
