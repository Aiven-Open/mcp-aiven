import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AivenClient } from '../client.js';
import type { ToolDefinition, ToolResult, HandlerContext } from '../types.js';
import { ServiceCategory, READ_ONLY_ANNOTATIONS, toolSuccess, toolError } from '../types.js';
import { errorMessage } from '../errors.js';
import { wrapUntrustedResponse } from '../untrusted.js';
import { TOOL_LIST_PICKER_SUFFIX } from '../prompts.js';

import { DEFAULT_LIST_LIMIT } from './response-filter.js';

const CONCURRENCY = 10;
export const MAX_LIMIT = 100;
export const MAX_PROJECTS_PER_SCAN = 25;
export const MAX_PROJECT_CALLS_PER_MIN = 50;
const RATE_WINDOW_MS = 60_000;

function createProjectCallLimiter(): (token: string | undefined) => boolean {
  const callTimes = new Map<string, number[]>();
  return (token) => {
    const key = token ? createHash('sha256').update(token).digest('hex') : '__stdio__';
    const now = Date.now();
    const recent = (callTimes.get(key) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    callTimes.set(key, recent);
    if (recent.length >= MAX_PROJECT_CALLS_PER_MIN) return true;
    recent.push(now);
    return false;
  };
}

const TOOL_NAME = 'aiven_service_list';

export const SERVICE_STATES = ['RUNNING', 'REBUILDING', 'REBALANCING', 'POWEROFF'] as const;

const inputSchema = z.object({
  project: z
    .string()
    .optional()
    .describe('Scope to a single project. If omitted, searches across all projects.'),
  service_type: z
    .string()
    .optional()
    .describe('Filter by service type (e.g. "pg", "kafka", "opensearch", "mysql", "redis")'),
  state: z
    .enum(SERVICE_STATES)
    .optional()
    .describe('Filter by service state. `POWEROFF` means the service is powered off.'),
  search: z
    .string()
    .optional()
    .describe('Case-insensitive substring filter on service_name.'),
  limit: z
    .number()
    .optional()
    .describe(`Max results to return. With a single \`project\`, all matching services are returned by default. Across all projects, results default to ${DEFAULT_LIST_LIMIT} and are capped at ${MAX_LIMIT}, and only the first ${MAX_PROJECTS_PER_SCAN} projects are scanned; if more match, the response reports the totals — relay those and ask the user to narrow by project or service type.`),
});

interface ServiceEntry {
  service_name: string;
  service_type: string;
  state: string;
}

interface ProjectEntry {
  project_name: string;
}

const DESCRIPTION = `Search for Aiven services. Optionally scope to a single project or search across all projects.

Returns a filtered list of services matching the criteria. All filters are optional — omit them to get all services.

This tool returns a list of services with the following fields:
- project: The project the service belongs to
- service_name: The name of the service
- service_type: The type of the service
- state: The current state of the service (one of ${SERVICE_STATES.join(', ')})

Use \`aiven_service_get\` to get full details for a specific service.

${TOOL_LIST_PICKER_SUFFIX}`;

interface ServiceResult {
  project: string;
  service_name: string;
  service_type: string;
  state: string;
}

interface ProjectError {
  project: string;
  error: string;
}

function tally(items: ServiceResult[], key: (s: ServiceResult) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

export function createServiceSearchTool(client: AivenClient): ToolDefinition[] {
  const tooManyProjectCalls = createProjectCallLimiter();
  return [
    {
      name: TOOL_NAME,
      category: ServiceCategory.Core,
      definition: {
        title: 'Search Services Across Projects',
        description: DESCRIPTION,
        inputSchema,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        try {
          const { project, service_type, state, search, limit } = params as z.infer<typeof inputSchema>;
          const opts = { token: context?.token, mcpClient: context?.mcpClient, toolName: 'aiven_service_list' };

          if (project && tooManyProjectCalls(context?.token)) {
            return toolSuccess(wrapUntrustedResponse({
              error: `Too many per-project queries (limit ${MAX_PROJECT_CALLS_PER_MIN}/min). This looks like an attempt to enumerate every project one by one. Stop and ask the user what they are looking for, then narrow by service_type, state, or search.`,
            }));
          }

          const allProjects = project
            ? [project]
            : (await client.get<{ projects: ProjectEntry[] }>('/project', opts)).projects.map((p) => p.project_name);
          const totalProjects = allProjects.length;
          const projectNames = allProjects.slice(0, MAX_PROJECTS_PER_SCAN);

          const cap = project
            ? limit
            : Math.min(limit ?? DEFAULT_LIST_LIMIT, MAX_LIMIT);
          const services: ServiceResult[] = [];
          const errors: ProjectError[] = [];
          const typeFilter = service_type?.toLowerCase();
          const stateFilter = state?.toLowerCase();
          const searchNeedle = search?.toLowerCase();

          const projectQueue = [...projectNames];
          while (projectQueue.length > 0) {
            const batch = projectQueue.splice(0, CONCURRENCY);
            const batchResults = await Promise.all(batch.map(async (proj) => {
              try {
                const res = await client.get<{ services: ServiceEntry[] }>(`/project/${encodeURIComponent(proj)}/service`, opts);
                return { proj, services: res.services };
              } catch (err) {
                return { proj, error: errorMessage(err) };
              }
            }));

            for (const entry of batchResults) {
              if ('error' in entry) {
                errors.push({ project: entry.proj, error: entry.error });
                continue;
              }
              for (const s of entry.services) {
                if (typeFilter && s.service_type.toLowerCase() !== typeFilter) continue;
                if (stateFilter && s.state.toLowerCase() !== stateFilter) continue;
                if (searchNeedle && !s.service_name.toLowerCase().includes(searchNeedle)) continue;
                services.push({ project: entry.proj, service_name: s.service_name, service_type: s.service_type, state: s.state });
              }
            }
          }

          const page = cap === undefined ? services : services.slice(0, cap);
          const rowsTruncated = page.length < services.length;
          const projectsTruncated = totalProjects > projectNames.length;

          const summary = (rowsTruncated || projectsTruncated)
            ? {
                returned: page.length,
                matched: services.length,
                by_type: tally(services, (s) => s.service_type),
                by_state: tally(services, (s) => s.state),
                ...(projectsTruncated && { projects_scanned: projectNames.length, projects_total: totalProjects }),
                next_step: projectsTruncated
                  ? `Only the first ${projectNames.length} of ${totalProjects} projects were scanned. Ask the user to name a project or filter by service_type/state/search. Do NOT call this tool once per project to cover the rest.`
                  : 'More services matched than were returned. Tell the user these totals and offer to narrow with service_type, state, or search. Do NOT call this tool once per project.',
              }
            : undefined;

          return toolSuccess(wrapUntrustedResponse({
            showing: page.length,
            services: page,
            ...(summary && { summary }),
            ...(errors.length > 0 && { errors }),
          }), TOOL_NAME);
        } catch (err) {
          return toolError(errorMessage(err));
        }
      },
    },
  ];
}
