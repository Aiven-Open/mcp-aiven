import type { ApiToolConfig } from '../types.js';

const INTEGRATION_LIST_TOOL_NAME = 'aiven_managed_agents_environment_integration_list';

const INTEGRATION_FIELDS = ['integration_name', 'label', 'status', 'status_detail'] as const;
const TOOL_FIELDS = ['id', 'name'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickFields(
  item: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in item) picked[field] = item[field];
  }
  return picked;
}

function compactTool(tool: unknown): Record<string, unknown> | undefined {
  if (!isRecord(tool)) return undefined;
  return pickFields(tool, TOOL_FIELDS);
}

/**
 * Drop nested tool descriptions from the environment integration list.
 *
 * The API returns every discovered tool, including the MCP server's full description.
 * A project with integrations such as Ahrefs can exceed MCP_MAX_TOOL_RESULT_CHARS.
 * Create and update still need `tools[].id`, so this keeps tool identity and drops
 * `description` and `display_name`.
 */
export function compactIntegrationListResponse(
  data: Record<string, unknown>
): Record<string, unknown> {
  const integrations = data['integrations'];
  if (!Array.isArray(integrations)) return data;

  return {
    ...data,
    integrations: integrations.map((item) => {
      if (!isRecord(item)) return item;
      const tools = Array.isArray(item['tools'])
        ? item['tools']
            .map(compactTool)
            .filter((tool): tool is Record<string, unknown> => tool !== undefined)
        : [];
      return {
        ...pickFields(item, INTEGRATION_FIELDS),
        tools,
      };
    }),
  };
}

export function managedAgentsConfigOverrides(
  toolName: string
): Partial<Pick<ApiToolConfig, 'postProcess'>> {
  if (toolName !== INTEGRATION_LIST_TOOL_NAME) return {};
  return { postProcess: compactIntegrationListResponse };
}
