import { describe, it, expect, vi } from 'vitest';
import { loadApiTools } from '../../src/tools/registry.js';
import type { AivenClient } from '../../src/client.js';

const client = {
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  request: vi.fn(),
} as unknown as AivenClient;

function description(name: string): string {
  const tool = loadApiTools(client).find((t) => t.name === name);
  if (!tool) throw new Error(`${name} not loaded`);
  return tool.definition.description;
}

describe('cloud guidance', () => {
  it('points aiven_list_project_clouds at plan regions as the source of truth', () => {
    const text = description('aiven_list_project_clouds');

    expect(text).toContain('**Not the source of truth for where a service can run.**');
    expect(text).toContain("the plan's `regions` in `aiven_service_type_plans`");
  });

  it('tells aiven_service_create to take clouds from plan regions and how to request more for applications', () => {
    const text = description('aiven_service_create');

    expect(text).toContain('call `aiven_service_type_plans` with `cloud: "-"`');
    expect(text).not.toContain('call `aiven_list_project_clouds`');
    expect(text).toContain('**Application clouds:**');
    expect(text).toContain('Mention this only if the user asks for a cloud the plan does not list');
    expect(text).toContain('https://aiven.io/contact');
  });

  it('sends geography lookups in aiven_service_type_plans to cloud: "-"', () => {
    const text = description('aiven_service_type_plans');

    expect(text).toContain('use `cloud: "-"` to see every cloud the plans run in');
    expect(text).not.toContain('aiven_list_project_clouds');
  });

  it('tells aiven_service_plan_pricing to take clouds from plan regions', () => {
    const text = description('aiven_service_plan_pricing');

    expect(text).toContain('`cloud: "-"` for every cloud');
    expect(text).not.toContain('aiven_list_project_clouds');
  });

  it('tells aiven_service_update to change only to clouds in plan regions', () => {
    const text = description('aiven_service_update');

    expect(text).toContain('**Changing cloud:**');
    expect(text).toContain('https://aiven.io/contact');
  });
});
