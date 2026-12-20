import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';

export const CONFIRM_TIMEOUT_MS = 2 * 60_000;

export function createConfirm(
  mcpServer: McpServer,
  extra: { requestId: RequestId; signal: AbortSignal }
): ((message: string) => Promise<boolean>) | undefined {
  const { server } = mcpServer;
  if (!server.getClientCapabilities()?.elicitation?.form) return undefined;
  return async (message) => {
    const result = await server.elicitInput(
      { message, requestedSchema: { type: 'object', properties: {} } },
      { relatedRequestId: extra.requestId, signal: extra.signal, timeout: CONFIRM_TIMEOUT_MS }
    );
    return result.action === 'accept';
  };
}
