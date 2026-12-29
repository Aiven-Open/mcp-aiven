import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { ElicitForm } from './types.js';

export const CONFIRM_TIMEOUT_MS = 2 * 60_000;

export function createElicitForm(
  mcpServer: McpServer,
  extra: { requestId: RequestId; signal: AbortSignal }
): ElicitForm | undefined {
  const { server } = mcpServer;
  if (!server.getClientCapabilities()?.elicitation?.form) return undefined;
  return (params) =>
    server.elicitInput(params, {
      relatedRequestId: extra.requestId,
      signal: extra.signal,
      timeout: CONFIRM_TIMEOUT_MS,
    });
}

export function createConfirm(
  mcpServer: McpServer,
  extra: { requestId: RequestId; signal: AbortSignal }
): ((message: string) => Promise<boolean>) | undefined {
  const elicitForm = createElicitForm(mcpServer, extra);
  if (!elicitForm) return undefined;
  return async (message) => {
    const result = await elicitForm({
      message,
      requestedSchema: { type: 'object', properties: {} },
    });
    return result.action === 'accept';
  };
}
