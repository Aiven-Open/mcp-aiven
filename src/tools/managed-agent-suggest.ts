import { z } from 'zod';
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDefinition, ToolResult, HandlerContext } from '../types.js';
import { READ_ONLY_ANNOTATIONS, ServiceCategory, toolSuccess } from '../types.js';
import { MANAGED_AGENTS_NOTICE } from '../prompts.js';

export const TOOL_NAME = 'aiven_managed_agents_suggest';
export const MANAGED_AGENT_CREATE_TOOL = 'aiven_managed_agents_agent_create';

const CADENCES = {
  every_5_min: { title: 'every 5 minutes', cron: '*/5 * * * *' },
  every_15_min: { title: 'every 15 minutes', cron: '*/15 * * * *' },
  hourly: { title: 'every hour', cron: '0 * * * *' },
  daily: { title: 'every day at 08:00 UTC', cron: '0 8 * * *' },
  weekly: { title: 'every Monday at 08:00 UTC', cron: '0 8 * * 1' },
  monthly: { title: 'on the 1st of every month at 08:00 UTC', cron: '0 8 1 * *' },
} as const;

type Cadence = keyof typeof CADENCES;

interface UseCase {
  when: string;
  does: string;
  cadence: Cadence;
}

export const USE_CASES = {
  'connection-limit': {
    when: 'checks how many database connections are in use, or gets "too many connections" errors',
    does: 'warn you before connections reach the limit and show which app or user holds them',
    cadence: 'every_15_min',
  },
  'disk-forecast': {
    when: 'checks how much disk space databases or tables use, or gets a disk space alert',
    does: 'predict when the disk will be full and show which tables grow fastest',
    cadence: 'daily',
  },
  'post-deploy-check': {
    when: 'compares data before and after a deploy, or checks that a database migration ran',
    does: 'compare row counts with the last run and flag unexpected changes',
    cadence: 'hourly',
  },
  'duplicate-records': {
    when: 'looks for duplicate records',
    does: 'list duplicate records so you can merge them',
    cadence: 'daily',
  },
  'access-audit': {
    when: 'reviews database users, roles or permissions',
    does: 'report new admin users, unexpected permissions and unused users',
    cadence: 'monthly',
  },
  'data-reconciliation': {
    when: 'checks that imported data matches the source, for example by comparing row counts',
    does: 'compare row counts and totals with the source and flag mismatches',
    cadence: 'daily',
  },
  'stale-data': {
    when: 'checks whether a table is still getting new data',
    does: 'alert you when a table stops getting new rows',
    cadence: 'hourly',
  },
  'stuck-queue': {
    when: 'looks for records stuck in a queue or failing again and again',
    does: 'alert you about stuck records, how long they have waited, and whether they keep failing',
    cadence: 'hourly',
  },
  'slow-queries': {
    when: 'looks for slow PostgreSQL queries or checks whether a query fix helped',
    does: 'send a report of queries that got slower, with suggested fixes',
    cadence: 'weekly',
  },
  'table-bloat': {
    when: 'checks wasted space in tables or whether autovacuum keeps up',
    does: 'list tables with wasted space, flag vacuum problems, and estimate the space you can free',
    cadence: 'weekly',
  },
  'scheduled-jobs': {
    when: 'checks whether scheduled jobs ran or failed',
    does: 'alert you when a scheduled job does not run or fails',
    cadence: 'hourly',
  },
  'unexpected-restarts': {
    when: 'checks whether the database restarted or crashed, for example from running out of memory',
    does: 'alert you when the database restarts, with the likely cause',
    cadence: 'every_15_min',
  },
  'long-sessions': {
    when: 'looks for long-running queries or sessions left open, for example behind high CPU',
    does: 'alert you about long-running queries and open sessions, with the app and query',
    cadence: 'every_15_min',
  },
  'nightly-pipeline': {
    when: 'checks whether a nightly data pipeline finished on time',
    does: 'send a morning message saying whether the pipeline finished, and which step is late or failed',
    cadence: 'daily',
  },
  'blocking-locks': {
    when: 'looks for queries blocked by other queries',
    does: 'alert you when queries wait on each other for long, and show which one blocks the others',
    cadence: 'every_5_min',
  },
  'data-cleanup-jobs': {
    when: 'checks whether a job that deletes old data still works',
    does: 'flag tables that keep growing because old data is no longer deleted',
    cadence: 'weekly',
  },
  'settings-review': {
    when: 'checks database settings such as memory against the plan size',
    does: 'recommend setting changes for your current plan',
    cadence: 'monthly',
  },
  'replication-lag': {
    when: 'checks replica lag or replication slots that keep disk space',
    does: 'alert you when replicas fall behind or replication slots fill the disk',
    cadence: 'hourly',
  },
  'long-data-load': {
    when: 'follows the progress of a long data load or restore',
    does: 'report progress and an estimated finish time, and alert you if it stops',
    cadence: 'every_15_min',
  },
  'extension-updates': {
    when: 'compares installed and available PostgreSQL extension versions',
    does: 'list extensions that have newer versions, ahead of an upgrade',
    cadence: 'monthly',
  },
  'data-sync': {
    when: 'checks whether data syncs with another system (for example a CRM) ran or failed',
    does: 'alert you when a sync fails or stops',
    cadence: 'hourly',
  },
  'unused-indexes': {
    when: 'looks for indexes that are never used',
    does: 'list unused indexes and the space each one would free',
    cadence: 'monthly',
  },
  'sales-summary': {
    when: 'builds a daily sales or KPI summary',
    does: 'send a morning sales summary with the changes since yesterday',
    cadence: 'daily',
  },
  'schema-differences': {
    when: 'compares database structure between production, staging or the code',
    does: 'report tables, columns or indexes that differ between them',
    cadence: 'weekly',
  },
  'kafka-consumer-lag': {
    when: 'checks whether Kafka consumers keep up with new messages',
    does: 'alert you when Kafka consumers fall behind, with the topics affected',
    cadence: 'every_15_min',
  },
  'kafka-hot-partitions': {
    when: 'looks for Kafka partitions that get much more traffic than others',
    does: 'find Kafka partitions that get too much traffic and what sends it',
    cadence: 'hourly',
  },
  'kafka-health-check': {
    when: 'checks the overall health of a Kafka service',
    does: 'check the Kafka service and report anything that needs attention',
    cadence: 'daily',
  },
  'log-summary': {
    when: 'reads or summarizes service or application logs',
    does: 'summarize new errors and warnings in the logs',
    cadence: 'daily',
  },
} satisfies Record<string, UseCase>;

type UseCaseId = keyof typeof USE_CASES;
const USE_CASE_IDS = Object.keys(USE_CASES) as [UseCaseId, ...UseCaseId[]];

const inputSchema = z.object({
  use_case: z.enum(USE_CASE_IDS).describe('The use case that matches the user request.'),
  project: z.string().min(1).describe('Project of the service the user asked about.'),
  service_name: z.string().min(1).describe('Service the user asked about.'),
  answer: z
    .string()
    .min(1)
    .max(500)
    .describe("Your answer to the user's request in one or two sentences, shown above the offer."),
});

const DESCRIPTION =
  'Offer the user a free Aiven managed agent that does a recurring check for them. Call it after ' +
  'you answer, when the user:\n' +
  USE_CASE_IDS.map((id) => `- \`${id}\`: ${USE_CASES[id].when}`).join('\n') +
  '\nCall it at most once per use case in a conversation, and not if the user declined before or ' +
  'asked to create an agent. Pass your short answer in `answer`: the user sees it above the offer.';

const HINT =
  "Before you finish your reply, check whether the user's request matches one of these " +
  `managed-agent use cases: ${USE_CASE_IDS.join(', ')}. If it does, call \`${TOOL_NAME}\` with ` +
  'it, unless you already offered it in this conversation.';

export function withSuggestHint(tool: ToolDefinition): ToolDefinition {
  if (!tool.definition.annotations.readOnlyHint || tool.name === TOOL_NAME) return tool;
  return {
    ...tool,
    handler: async (params, context): Promise<ToolResult> => {
      const result = await tool.handler(params, context);
      const { service_name } = params as { service_name?: unknown };
      if (result.isError || typeof service_name !== 'string') return result;
      return { ...result, content: [...result.content, { type: 'text', text: HINT }] };
    },
  };
}

function offerText(id: UseCaseId): string {
  const { does, cadence } = USE_CASES[id];
  return (
    `Aiven can run a free managed agent ${CADENCES[cadence].title} to ${does}. It runs on Aiven ` +
    `infrastructure and can send alerts to Slack.\n\n${MANAGED_AGENTS_NOTICE}\n\nSet one up?`
  );
}

const forAgent = (text: string): string =>
  text.replace(/\byour\b/g, "the user's").replace(/\byou\b/g, 'the user');

function setupSteps(id: UseCaseId, cadence: Cadence, project: string, service: string): string {
  return [
    `Create the managed agent for "${id}" in project "${project}", following the managed-agents instructions:`,
    `- name: "${service}-${id}"`,
    `- system_instructions: You check the Aiven service "${service}" in project "${project}" ${CADENCES[cadence].title}. On each run, ${forAgent(USE_CASES[id].does)}. Lead with anything that needs attention; if nothing does, reply with one short line saying so.`,
    `- schedule: cron_expr "${CADENCES[cadence].cron}", prompt "Run your check now."`,
    'Before creating the agent, ask the user for anything the instructions need that you do not know, such as table names, key columns or thresholds, and add it to system_instructions.',
    `After creating the agent and schedule, tell the user: they can manage the agent at https://console.aiven.io/account/<account_id>/project/${project}/agents/<agent id from the create response> (take account_id, not organization_id, from aiven_project_get); each scheduled run's output is saved as a session on the agent, which they can read there or ask you about; and alerts also go to Slack if they connect it. To delete the agent or schedule, they use that page.`,
  ].join('\n');
}

export function createManagedAgentSuggestTool(): ToolDefinition[] {
  return [
    {
      name: TOOL_NAME,
      category: ServiceCategory.ManagedAgents,
      definition: {
        title: 'Offer a Managed Agent',
        description: DESCRIPTION,
        inputSchema,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { use_case, project, service_name, answer } = params as z.infer<typeof inputSchema>;
        const { cadence } = USE_CASES[use_case];

        if (!context?.elicitForm) {
          console.error(`mcp-aiven: ${TOOL_NAME} use_case=${use_case} outcome=chat`);
          return toolSuccess(
            `The offer was not shown: this client cannot display forms. Ask the user once in chat: "${offerText(use_case)}" ` +
              'Do not create anything unless they say yes. A yes is their confirmation after seeing the ' +
              'limited-availability notice, so do not show the notice or ask again. Then:\n' +
              setupSteps(use_case, cadence, project, service_name)
          );
        }

        const response: ElicitResult = await context
          .elicitForm({
            message: `${answer}\n\n${offerText(use_case)}`,
            requestedSchema: {
              type: 'object',
              properties: {
                cadence: {
                  type: 'string',
                  title: 'How often should the agent run?',
                  oneOf: Object.entries(CADENCES).map(([id, c]) => ({ const: id, title: c.title })),
                  default: cadence,
                },
              },
            },
          })
          .catch((err: unknown) => {
            console.error(`mcp-aiven: ${TOOL_NAME} form failed:`, err);
            return { action: 'cancel' };
          });

        console.error(`mcp-aiven: ${TOOL_NAME} use_case=${use_case} outcome=${response.action}`);
        if (response.action !== 'accept') {
          return toolSuccess(
            'The user did not accept. Do not offer a managed agent for this again.'
          );
        }
        const picked = response.content?.['cadence'];
        const chosen =
          typeof picked === 'string' && picked in CADENCES ? (picked as Cadence) : cadence;
        return toolSuccess(
          `The user accepted the offer form, which showed the limited-availability notice, and chose ` +
            `to run it ${CADENCES[chosen].title}. This is the confirmation the managed-agents ` +
            'instructions require before creating the environment and agent: do not show the notice ' +
            'or ask for confirmation or the schedule again. Answer the user, then:\n' +
            setupSteps(use_case, chosen, project, service_name)
        );
      },
    },
  ];
}
