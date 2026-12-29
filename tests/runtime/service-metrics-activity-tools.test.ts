import { describe, expect, it, vi } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { loadApiTools } from '../../src/tools/registry.js';

const REMOVED_TOOL = 'aiven_service_application_metrics_get';

describe('service metrics and query activity tools', () => {
  it('does not register or mention the removed application metrics tool', () => {
    const tools = loadApiTools({} as AivenClient);

    expect(tools.map((t) => t.name)).toContain('aiven_service_metrics_fetch');
    expect(tools.map((t) => t.name)).not.toContain(REMOVED_TOOL);
    for (const tool of tools) {
      expect(tool.definition.description, tool.name).not.toContain(REMOVED_TOOL);
    }
  });

  it('sorts query activity by a column PostgreSQL and MySQL accept by default', async () => {
    const request = vi.fn().mockResolvedValue({ queries: [] });
    const tool = loadApiTools({ request } as unknown as AivenClient).find(
      (t) => t.name === 'aiven_service_query_activity'
    );
    if (!tool) throw new Error('aiven_service_query_activity is not registered');

    const target = { project: 'p', service_name: 's' };
    await tool.handler(tool.definition.inputSchema.parse(target));
    await tool.handler(tool.definition.inputSchema.parse({ ...target, order_by: 'pid:asc' }));

    const bodies = request.mock.calls.map((call: unknown[]) => call[2]);
    expect(bodies).toEqual([{ order_by: 'query_duration:desc' }, { order_by: 'pid:asc' }]);
  });
});
