import type { AivenClient } from '../../client.js';
import type { AivenConfig, ToolDefinition } from '../../types.js';
import { createOpenSearchReadTool } from './read-handler.js';
import { createOpenSearchWriteTool } from './write-handler.js';

export function createOpenSearchCustomTools(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition[] {
  return [
    createOpenSearchReadTool(client, transport),
    createOpenSearchWriteTool(client, transport),
  ];
}
