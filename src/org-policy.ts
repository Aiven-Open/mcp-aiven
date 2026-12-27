import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AivenClient } from './client.js';
import { AivenError, errorMessage } from './errors.js';
import { TOOL_NAME as FEEDBACK_TOOL } from './tools/feedback.js';
import type { HandlerContext, ToolDefinition, ToolResult } from './types.js';
import { toolErrorWithRequestId } from './types.js';

// ---------- Reading the policy ----------

export interface OrgMcpPolicy {
  organization_id: string;
  /** False when MCP is not available to the organization at all. Older API versions omit it. */
  mcp_agent_access?: boolean | undefined;
  mcp_enabled: boolean;
  mcp_read_only: boolean;
}

export interface McpPolicyAuth {
  token: string | undefined;
  clientIp?: string | undefined;
}

const POLICY_PATH = '/mcp/policy';
const POLICY_TIMEOUT_MS = 2_000;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 1_000;

const policyResponseSchema = z.object({
  organizations: z.array(
    z.object({
      organization_id: z.string(),
      mcp_agent_access: z.boolean().optional(),
      mcp_enabled: z.boolean(),
      mcp_read_only: z.boolean(),
    })
  ),
});

export enum PolicyRead {
  Known = 'known',
  NoEndpoint = 'no_endpoint',
  Failed = 'failed',
}

export interface McpPolicyResult {
  status: PolicyRead;
  /** Set only when the status is Known. */
  policies: OrgMcpPolicy[] | undefined;
}

/**
 * Uncached. Never throws. An invalid token counts as Failed: the next tool call reports it as usual.
 */
async function readMcpPolicyStatus(
  client: AivenClient,
  auth: McpPolicyAuth
): Promise<McpPolicyResult> {
  try {
    const body = await client.get<unknown>(POLICY_PATH, { ...auth, timeout: POLICY_TIMEOUT_MS });
    const parsed = policyResponseSchema.safeParse(body);
    if (!parsed.success) {
      console.error('mcp-aiven: MCP policy response has an unexpected shape, ignoring it');
      return { status: PolicyRead.Failed, policies: undefined };
    }
    return { status: PolicyRead.Known, policies: parsed.data.organizations };
  } catch (err) {
    // 404: older API versions have no policy endpoint. Expected, so not logged.
    if (err instanceof AivenError && err.status === 404) {
      return { status: PolicyRead.NoEndpoint, policies: undefined };
    }
    console.error(`mcp-aiven: could not read MCP policy: ${errorMessage(err)}`);
    return { status: PolicyRead.Failed, policies: undefined };
  }
}

/** Uncached; undefined when the status is not Known. */
export async function fetchMcpPolicyUncached(
  client: AivenClient,
  auth: McpPolicyAuth
): Promise<OrgMcpPolicy[] | undefined> {
  return (await readMcpPolicyStatus(client, auth)).policies;
}

interface CacheEntry {
  expiresAt: number;
  policies: Promise<OrgMcpPolicy[] | undefined>;
}

/** Keyed by a SHA-256 hash of the token, never the token itself. Map order = insertion order. */
const cache = new Map<string, CacheEntry>();

/**
 * fetchMcpPolicyUncached behind a cache, for building the tool list on every hosted request.
 * Caches the promise, so unknown results are cached too and concurrent callers share one request.
 * Without a token (stdio, the server's own token) it is not cached.
 */
export async function getMcpPolicyCached(
  client: AivenClient,
  auth: McpPolicyAuth
): Promise<OrgMcpPolicy[] | undefined> {
  if (auth.token === undefined) return fetchMcpPolicyUncached(client, auth);
  const key = createHash('sha256').update(auth.token).digest('hex');
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.policies;

  cache.delete(key);
  const oldestKey = cache.keys().next().value;
  if (cache.size >= CACHE_MAX_ENTRIES && oldestKey !== undefined) cache.delete(oldestKey);

  const policies = fetchMcpPolicyUncached(client, auth);
  cache.set(key, { expiresAt: now + CACHE_TTL_MS, policies });
  return policies;
}

// ---------- Deciding ----------

/** The API refuses MCP requests to an organization that lacks agent access or disabled MCP. */
function acceptsMcp(policy: OrgMcpPolicy): boolean {
  return policy.mcp_enabled && policy.mcp_agent_access !== false;
}

export function isReadOnlyByPolicy(policies: OrgMcpPolicy[] | undefined): boolean {
  const usable = (policies ?? []).filter(acceptsMcp);
  return usable.length > 0 && usable.every((p) => p.mcp_read_only);
}

export function hasMcpDisabledOrg(policies: OrgMcpPolicy[] | undefined): boolean {
  return (policies ?? []).some((p) => !p.mcp_enabled);
}

export enum OrgMcpDecision {
  Allowed = 'allowed',
  ReadOnly = 'read_only',
  McpDisabled = 'mcp_disabled',
  Unknown = 'unknown',
}

/**
 * What the policy allows for direct database access to a project owned by this organization.
 * Unknown when the organization has no entry; a write proceeds only on Allowed (fails closed).
 */
export function orgMcpDecision(
  policies: OrgMcpPolicy[] | undefined,
  organizationId: string
): OrgMcpDecision {
  const policy = policies?.find((p) => p.organization_id === organizationId);
  if (!policy) return OrgMcpDecision.Unknown;
  if (!policy.mcp_enabled) return OrgMcpDecision.McpDisabled;
  return policy.mcp_read_only ? OrgMcpDecision.ReadOnly : OrgMcpDecision.Allowed;
}

// ---------- Guarding a write call ----------

export function isOrgGuardedTool(tool: ToolDefinition): boolean {
  return !tool.definition.annotations.readOnlyHint && tool.name !== FEEDBACK_TOOL;
}

enum WriteGuardDecision {
  Allowed = 'allowed',
  OrgReadOnly = 'org_read_only',
  PolicyUnknown = 'policy_unknown',
}

const WRITE_GUARD_REFUSAL = {
  [WriteGuardDecision.OrgReadOnly]:
    'An organization admin restricted MCP connections to read-only, so this tool was not run.',
  [WriteGuardDecision.PolicyUnknown]:
    "The organization's MCP policy could not be confirmed, so this tool was not run.",
} satisfies Record<Exclude<WriteGuardDecision, WriteGuardDecision.Allowed>, string>;

/**
 * Allowed without the endpoint (an older API cannot have the setting turned on); refused
 * when the policy could not be read, so an API failure never lets a write through.
 */
function writeGuardDecision(policy: McpPolicyResult): WriteGuardDecision {
  if (policy.status === PolicyRead.Failed) return WriteGuardDecision.PolicyUnknown;
  return isReadOnlyByPolicy(policy.policies)
    ? WriteGuardDecision.OrgReadOnly
    : WriteGuardDecision.Allowed;
}

interface WriteGuardResult {
  refusal?: ToolResult | undefined;
  policy?: McpPolicyResult | undefined;
}

/**
 * Runs before every tool call. For a write tool it reads the policy, uncached, and refuses
 * the call while the organization restricts MCP to read-only. The tool list hides write tools
 * from a policy that can be a minute old, or as old as the session.
 */
export async function guardWriteTool(
  client: AivenClient,
  tool: ToolDefinition,
  context: HandlerContext
): Promise<WriteGuardResult> {
  if (!isOrgGuardedTool(tool)) return {};
  const policy = await readMcpPolicyStatus(client, {
    token: context.token,
    clientIp: context.clientIp,
  });
  const decision = writeGuardDecision(policy);
  if (decision === WriteGuardDecision.Allowed) return { policy };
  console.error(`mcp-aiven: ${tool.name} refused=${decision} rid=${context.requestId ?? '-'}`);
  return {
    refusal: toolErrorWithRequestId(WRITE_GUARD_REFUSAL[decision], context.requestId),
    policy,
  };
}
