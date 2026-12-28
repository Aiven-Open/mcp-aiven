import type { AivenClient } from '../../client.js';
import type { AivenConfig, ToolDefinition } from '../../types.js';
import { createClickHouseReadTool } from './read-handler.js';
import { createClickHouseWriteTool } from './write-handler.js';

export function createClickHouseCustomTools(
  client: AivenClient,
  transport: AivenConfig['transport']
): ToolDefinition[] {
  return [
    createClickHouseReadTool(client, transport),
    createClickHouseWriteTool(client, transport),
  ];
}
