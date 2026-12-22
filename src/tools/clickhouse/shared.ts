import type { AivenClient } from '../../client.js';
import type {
  AivenConfig,
  ClickHouseOutcome,
  ClickHouseToolName,
  EndpointFailure,
  HandlerContext,
  RequestOptions,
  ToolResult,
} from '../../types.js';
import { ToolOutcome, toolErrorWithRequestId, toolSuccess } from '../../types.js';
import type { McpPolicyAuth } from '../../org-policy.js';
import { errorMessage } from '../../errors.js';
import { redactSensitiveData } from '../../security.js';
import { wrapUntrustedResponse } from '../../untrusted.js';
import { getServiceWithSecrets } from '../../shared/service-info.js';
import { resolveClickHouseEndpoint, type ClickHouseService } from './endpoint.js';
import {
  ClickHouseError,
  runClickHouseQuery,
  type ClickHouseRequest,
  type ClickHouseResult,
  type ClickHouseTarget,
} from './client.js';

export const MCP_DISABLED_MESSAGE =
  'An organization admin has disabled MCP connections for this organization';

type CallOutcome = ToolOutcome | EndpointFailure | ClickHouseOutcome;

export interface ToolRun {
  outcome: CallOutcome;
  result: ToolResult;
}

interface ServiceRef {
  project: string;
  service_name: string;
}

type TargetLookup = { ok: true; target: ClickHouseTarget } | ({ ok: false } & ToolRun);

interface ProjectResponse {
  project: { organization_id: string };
}

export async function recordOutcome(
  toolName: ClickHouseToolName,
  transport: AivenConfig['transport'],
  context: HandlerContext | undefined,
  run: () => Promise<ToolRun>
): Promise<ToolResult> {
  const startedAt = Date.now();
  const { outcome, result } = await run();
  console.error(
    `mcp-aiven: ${toolName} outcome=${outcome} ms=${Date.now() - startedAt} transport=${transport} rid=${context?.requestId ?? '-'}`
  );
  return result;
}

export async function fetchOrganizationId(
  client: AivenClient,
  toolName: ClickHouseToolName,
  project: string,
  context: HandlerContext | undefined
): Promise<string> {
  const response = await client.get<ProjectResponse>(
    `/project/${encodeURIComponent(project)}`,
    apiOptions(toolName, context)
  );
  return response.project.organization_id;
}

export async function lookUpTarget(
  client: AivenClient,
  transport: AivenConfig['transport'],
  toolName: ClickHouseToolName,
  service: ServiceRef,
  context: HandlerContext | undefined
): Promise<TargetLookup> {
  const requestId = context?.requestId;
  let found: ClickHouseService;
  try {
    found = await getServiceWithSecrets<ClickHouseService>(
      client,
      service.project,
      service.service_name,
      apiOptions(toolName, context)
    );
  } catch (err) {
    return { ok: false, ...fail(ToolOutcome.ApiError, errorMessage(err), requestId) };
  }

  const endpoint = resolveClickHouseEndpoint(found, transport);
  if (!endpoint.ok) return { ok: false, ...fail(endpoint.outcome, endpoint.message, requestId) };
  return { ok: true, target: endpoint.target };
}

export async function tryQuery(
  request: ClickHouseRequest
): Promise<ClickHouseResult | ClickHouseError> {
  try {
    return await runClickHouseQuery(request);
  } catch (err) {
    if (err instanceof ClickHouseError) return err;
    throw err;
  }
}

/** Tags the query in system.query_log, so a call can be found by its request id. */
export function buildLogComment(
  toolName: ClickHouseToolName,
  requestId: string | undefined
): string {
  const prefix = `mcp-aiven ${toolName}`;
  return requestId ? `${prefix} ${requestId}` : prefix;
}

export function success(toolName: ClickHouseToolName, payload: Record<string, unknown>): ToolRun {
  return {
    outcome: ToolOutcome.Success,
    result: toolSuccess(wrapUntrustedResponse(redactSensitiveData(payload)), toolName),
  };
}

export function fail(
  outcome: CallOutcome,
  message: string,
  requestId: string | undefined
): ToolRun {
  return { outcome, result: toolErrorWithRequestId(message, requestId) };
}

function apiOptions(
  toolName: ClickHouseToolName,
  context: HandlerContext | undefined
): RequestOptions {
  return {
    token: context?.token,
    mcpClient: context?.mcpClient,
    clientIp: context?.clientIp,
    toolName,
    requestId: context?.requestId,
    toolReasoning: context?.toolReasoning,
  };
}

export function policyAuth(context: HandlerContext | undefined): McpPolicyAuth {
  return { token: context?.token, clientIp: context?.clientIp };
}
