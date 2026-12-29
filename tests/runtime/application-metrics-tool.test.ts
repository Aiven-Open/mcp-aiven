import { describe, expect, it } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { loadApiTools } from '../../src/tools/registry.js';

const REMOVED_TOOL = 'aiven_service_application_metrics_get';

describe('application metrics', () => {
  it('does not register or mention the removed application metrics tool', () => {
    const tools = loadApiTools({} as AivenClient);

    expect(tools.map((t) => t.name)).toContain('aiven_service_metrics_fetch');
    expect(tools.map((t) => t.name)).not.toContain(REMOVED_TOOL);
    for (const tool of tools) {
      expect(tool.definition.description, tool.name).not.toContain(REMOVED_TOOL);
    }
  });
});
