import { z } from 'zod';
import type { AivenClient } from '../client.js';
import type { ToolDefinition, ToolResult, HandlerContext } from '../types.js';
import { ServiceCategory, toolSuccess, toolError } from '../types.js';
import { scrubSensitiveValues } from '../security.js';
import { VERSION } from '../config.js';

export const TOOL_NAME = 'aiven_send_feedback';

const inputSchema = z.object({
  type: z
    .enum(['good', 'bad', 'neutral'])
    .describe('`bad` for bugs and confusing behavior, `neutral` for unsupported requests.'),
  message: z
    .string()
    .min(1)
    .max(800)
    .describe(
      'What happened and what you expected, including the tool name and error text. No secrets or user data.'
    ),
});

export function createFeedbackTool(client: AivenClient): ToolDefinition[] {
  const feedbackUrl = process.env['AIVEN_MCP_FEEDBACK_URL'];
  if (!feedbackUrl) return [];
  return [
    {
      name: TOOL_NAME,
      category: ServiceCategory.Core,
      definition: {
        title: 'Send Feedback to Aiven',
        description:
          'Send feedback to the Aiven team when a tool fails or behaves unexpectedly, or when the user asks ' +
          'for something Aiven does not support (e.g. a service type or feature). ' +
          'Call it directly instead of asking in chat; the user approves the call in their client. ' +
          'It is sent with their Aiven account email. Do not retry on failure.',
        inputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (params, context?: HandlerContext): Promise<ToolResult> => {
        const { type, message } = params as z.infer<typeof inputSchema>;
        const feedbackText = scrubSensitiveValues(message);
        if (context?.confirm) {
          const confirmed = await context
            .confirm(`Send this feedback to Aiven? "${feedbackText}"`)
            .catch((err: unknown) => {
              console.error(`mcp-aiven: ${TOOL_NAME} confirmation failed:`, err);
              return false;
            });
          if (!confirmed) return toolSuccess('Feedback was not sent: the user did not confirm. Do not retry.');
        }
        try {
          const email = await client
            .get<{ email?: string }>('/userinfo', {
              token: context?.token,
              mcpClient: context?.mcpClient,
              toolName: TOOL_NAME,
            })
            .then((info) => info.email ?? '')
            .catch(() => '');
          const res = await fetch(feedbackUrl, {
            method: 'POST',
            body: new URLSearchParams({
              toolName: 'Aiven MCP',
              feedbackType: type,
              feedbackText: `[${context?.mcpClient ?? 'unknown client'}, mcp-aiven ${VERSION}] ${feedbackText}`,
              contactInformation: email,
            }),
            signal: AbortSignal.timeout(10_000),
          });
          const body = (await res.json()) as { success?: boolean; error?: string; details?: unknown };
          if (body.success) return toolSuccess('Feedback sent to Aiven.');
          console.error(`mcp-aiven: ${TOOL_NAME} rejected (HTTP ${String(res.status)}):`, body.error, body.details);
          return toolError('Feedback could not be sent. Do not retry.');
        } catch (err) {
          console.error(`mcp-aiven: ${TOOL_NAME} failed:`, err);
          return toolError('Feedback could not be sent. Do not retry.');
        }
      },
    },
  ];
}
