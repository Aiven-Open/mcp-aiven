import { describe, expect, it, vi } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import { loadApiTools } from '../../src/tools/registry.js';

describe('aiven_service_query_activity', () => {
  it('sorts by a column PostgreSQL and MySQL accept unless the caller sets order_by', async () => {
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
