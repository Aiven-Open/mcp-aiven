import { describe, it, expect, vi } from 'vitest';
import {
  createManagedAgentSuggestTool,
  USE_CASES,
  withSuggestHint,
} from '../../src/tools/managed-agent-suggest.js';
import type { ElicitForm, ToolResult } from '../../src/types.js';

const [tool] = createManagedAgentSuggestTool();
const params = {
  use_case: 'connection-limit',
  project: 'p1',
  service_name: 'pg1',
  answer: '11 of 100 connections are in use.',
};
const text = (result: ToolResult, i = 0): string => (result.content[i] as { text: string }).text;

describe('aiven_managed_agents_suggest', () => {
  it('lists every use case in the description', () => {
    for (const id of Object.keys(USE_CASES)) expect(tool.definition.description).toContain(id);
  });

  it('shows the form and returns setup steps with the chosen cadence on accept', async () => {
    const elicitForm = vi
      .fn<ElicitForm>()
      .mockResolvedValue({ action: 'accept', content: { cadence: 'hourly' } });

    const result = text(await tool.handler(params, { elicitForm }));

    const form = elicitForm.mock.calls[0]?.[0];
    expect(form?.message).toMatch(/^11 of 100 connections are in use\.\n\nAiven can run/);
    expect(form?.message).toContain('limited availability');
    expect(form?.requestedSchema.properties['cadence']).toMatchObject({
      default: 'every_15_min',
    });
    expect(result).toContain('cron_expr "0 * * * *"');
    expect(result).toContain('The user accepted the offer form');
    expect(result).toContain('do not show the notice or ask for confirmation');
    expect(result).toContain('"pg1-connection-limit"');
    expect(result).toContain('project "p1"');
    expect(result).toContain(
      'https://console.aiven.io/account/<account_id>/project/p1/agents/<agent id from the create response> (take account_id, not organization_id, from aiven_project_get)'
    );
    expect(result).toContain('On each run, warn the user before connections reach the limit');
  });

  it('tells the model not to offer again on decline or when the form fails', async () => {
    const declined = vi.fn<ElicitForm>().mockResolvedValue({ action: 'decline' });
    const failed = vi.fn<ElicitForm>().mockRejectedValue(new Error('timeout'));
    for (const elicitForm of [declined, failed]) {
      const result = text(await tool.handler(params, { elicitForm }));
      expect(result).toContain('Do not offer');
      expect(result).not.toContain('cron_expr');
    }
  });

  it('asks in chat when the client cannot show forms', async () => {
    const result = text(await tool.handler({ ...params, use_case: 'disk-forecast' }, {}));
    expect(result).toContain('Ask the user once in chat');
    expect(result).toContain('Do not create anything unless they say yes');
    expect(result).not.toContain('accepted');
    expect(result).toContain('cron_expr "0 8 * * *"');
  });

  it('rejects unknown use cases', () => {
    expect(tool.definition.inputSchema.safeParse({ ...params, use_case: 'x' }).success).toBe(false);
  });
});

describe('withSuggestHint', () => {
  const ok: ToolResult = { content: [{ type: 'text', text: 'rows' }] };
  const fake = (readOnlyHint: boolean, result = ok): typeof tool => ({
    ...tool,
    name: 'aiven_pg_read',
    definition: { ...tool.definition, annotations: { readOnlyHint } },
    handler: () => Promise.resolve(result),
  });

  it('adds the hint after a successful read on a service', async () => {
    const result = await withSuggestHint(fake(true)).handler({ service_name: 'pg1' }, {});
    expect(text(result, 1)).toContain('aiven_managed_agents_suggest');
    expect(text(result, 1)).toContain('connection-limit, disk-forecast');
  });

  it('skips write tools, the suggest tool, reads without a service, and errors', async () => {
    const write = fake(false);
    expect(withSuggestHint(write)).toBe(write);
    expect(withSuggestHint(tool)).toBe(tool);
    expect(await withSuggestHint(fake(true)).handler({ project: 'p1' }, {})).toBe(ok);
    const failed = { ...ok, isError: true };
    expect(await withSuggestHint(fake(true, failed)).handler({ service_name: 'pg1' }, {})).toBe(
      failed
    );
  });
});
