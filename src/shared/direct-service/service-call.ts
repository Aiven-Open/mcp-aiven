import type { AivenClient } from '../../client.js';
import type {
  AivenConfig,
  ClickHouseOutcome,
  EndpointFailure,
  HandlerContext,
  OpenSearchOutcome,
  RequestOptions,
  ToolResult,
} from '../../types.js';
import { ToolOutcome, toolErrorWithRequestId, toolSuccess } from '../../types.js';
import { errorMessage } from '../../errors.js';
import { redactSensitiveData } from '../../security.js';
import { wrapUntrustedResponse } from '../../untrusted.js';
import { getServiceWithSecrets } from '../service-info.js';
import {
  resolveServiceEndpoint,
  type DirectService,
  type DirectServiceEngine,
  type ServiceTarget,
} from './endpoint.js';

export interface ServiceCall {
  client: AivenClient;
  engine: DirectServiceEngine;
  transport: AivenConfig['transport'];
  toolName: string;
  context: HandlerContext | undefined;
}

type CallOutcome = ToolOutcome | EndpointFailure | ClickHouseOutcome | OpenSearchOutcome;

export interface ToolRun {
  outcome: CallOutcome;
  result: ToolResult;
}

interface ServiceRef {
  project: string;
  service_name: string;
}

type TargetLookup = { ok: true; target: ServiceTarget } | ({ ok: false } & ToolRun);

export async function recordOutcome(
  { toolName, transport, context }: ServiceCall,
  run: () => Promise<ToolRun>
): Promise<ToolResult> {
  const startedAt = Date.now();
  const { outcome, result } = await run();
  console.error(
    `mcp-aiven: ${toolName} outcome=${outcome} ms=${Date.now() - startedAt} transport=${transport} rid=${context?.requestId ?? '-'}`
  );
  return result;
}

export async function lookUpTarget(call: ServiceCall, service: ServiceRef): Promise<TargetLookup> {
  const requestId = call.context?.requestId;
  let found: DirectService;
  try {
    found = await getServiceWithSecrets<DirectService>(
      call.client,
      service.project,
      service.service_name,
      apiOptions(call)
    );
  } catch (err) {
    return { ok: false, ...fail(ToolOutcome.ApiError, errorMessage(err), requestId) };
  }

  const endpoint = resolveServiceEndpoint(found, call.engine, call.transport);
  if (!endpoint.ok) return { ok: false, ...fail(endpoint.outcome, endpoint.message, requestId) };
  return { ok: true, target: endpoint.target };
}

/** Tags the request in the service's own logs, so a call can be found by its request id. */
export function callTag({ toolName, context }: ServiceCall): string {
  const prefix = `mcp-aiven ${toolName}`;
  return context?.requestId ? `${prefix} ${context.requestId}` : prefix;
}

export function success(toolName: string, payload: Record<string, unknown>): ToolRun {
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

export function apiOptions({ toolName, context }: ServiceCall): RequestOptions {
  return {
    token: context?.token,
    mcpClient: context?.mcpClient,
    clientIp: context?.clientIp,
    toolName,
    requestId: context?.requestId,
    toolReasoning: context?.toolReasoning,
  };
}
