import { errorMessage } from '../../errors.js';
import {
  OrgMcpDecision,
  getMcpPolicyCached,
  hasMcpDisabledOrg,
  orgMcpDecision,
} from '../../org-policy.js';
import { ToolOutcome } from '../../types.js';
import { apiOptions, fail, type ServiceCall, type ToolRun } from './service-call.js';

interface ProjectResponse {
  project: { organization_id: string };
}

const MCP_DISABLED_MESSAGE =
  'An organization admin has disabled MCP connections for this organization';

const WRITE_REFUSAL = {
  [OrgMcpDecision.ReadOnly]: {
    outcome: ToolOutcome.PolicyReadOnly,
    message:
      'An organization admin restricted MCP connections to read-only, so the write was not sent.',
  },
  [OrgMcpDecision.McpDisabled]: {
    outcome: ToolOutcome.PolicyMcpDisabled,
    message: `${MCP_DISABLED_MESSAGE}, so the write was not sent.`,
  },
  [OrgMcpDecision.Unknown]: {
    outcome: ToolOutcome.PolicyUnknown,
    message: "The organization's MCP policy could not be confirmed, so the write was not sent.",
  },
} satisfies Record<
  Exclude<OrgMcpDecision, OrgMcpDecision.Allowed>,
  { outcome: ToolOutcome; message: string }
>;

/**
 * Refuses only when the policy is known and disables MCP for the project's organization; an
 * unknown policy or an unreadable project lets the read through.
 */
export async function refuseReadIfMcpDisabled(
  call: ServiceCall,
  project: string
): Promise<ToolRun | undefined> {
  const { client, context } = call;
  const policies = await getMcpPolicyCached(client, {
    token: context?.token,
    clientIp: context?.clientIp,
  });
  if (!hasMcpDisabledOrg(policies)) return undefined;

  let organizationId: string;
  try {
    organizationId = await fetchOrganizationId(call, project);
  } catch {
    return undefined;
  }
  if (orgMcpDecision(policies, organizationId) !== OrgMcpDecision.McpDisabled) return undefined;
  return fail(
    ToolOutcome.PolicyMcpDisabled,
    `${MCP_DISABLED_MESSAGE}, so the query was not run.`,
    context?.requestId
  );
}

/**
 * Decides from the policy the write guard read for this call (see guardWriteTool). Without one
 * the decision is Unknown: refused.
 */
export async function refuseWriteUnlessAllowed(
  call: ServiceCall,
  project: string
): Promise<ToolRun | undefined> {
  const { context } = call;
  let organizationId: string;
  try {
    organizationId = await fetchOrganizationId(call, project);
  } catch (err) {
    return fail(ToolOutcome.ApiError, errorMessage(err), context?.requestId);
  }

  const decision = orgMcpDecision(context?.orgPolicy?.policies, organizationId);
  if (decision === OrgMcpDecision.Allowed) return undefined;
  const { outcome, message } = WRITE_REFUSAL[decision];
  return fail(outcome, message, context?.requestId);
}

async function fetchOrganizationId(call: ServiceCall, project: string): Promise<string> {
  const response = await call.client.get<ProjectResponse>(
    `/project/${encodeURIComponent(project)}`,
    apiOptions(call)
  );
  return response.project.organization_id;
}
