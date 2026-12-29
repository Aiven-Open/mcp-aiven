import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadApiTools } from '../../src/tools/registry.js';
import { ServiceCategory, type ToolDefinition } from '../../src/types.js';
import type { AivenClient } from '../../src/client.js';
import { redactSensitiveData, REDACTED_PLACEHOLDER } from '../../src/security.js';
import { unwrapUntrustedResponse } from '../../src/untrusted.js';

const READ_TOOLS = [
  'aiven_managed_agents_environment_list',
  'aiven_managed_agents_environment_get',
  'aiven_managed_agents_environment_model_list',
  'aiven_managed_agents_agent_list',
  'aiven_managed_agents_agent_get',
  'aiven_managed_agents_session_list',
  'aiven_managed_agents_message_list',
  'aiven_managed_agents_integration_catalog',
  'aiven_managed_agents_environment_integration_list',
  'aiven_managed_agents_aiven_tier_list',
  'aiven_managed_agents_agent_aiven_get',
];
const WRITE_TOOLS = [
  'aiven_managed_agents_environment_create',
  'aiven_managed_agents_agent_create',
  'aiven_managed_agents_agent_update',
  'aiven_managed_agents_session_create',
  'aiven_managed_agents_message_send',
  'aiven_managed_agents_agent_aiven_connect',
  'aiven_managed_agents_schedule_create',
  'aiven_managed_agents_schedule_update',
];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS].sort();

function mockClient(data: unknown = { ok: true }): {
  client: AivenClient;
  request: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn().mockResolvedValue(data);
  const get = vi.fn().mockResolvedValue(data);
  const client = { get, post: request, put: request, delete: request, patch: request, request };
  return { client: client as unknown as AivenClient, request, get };
}

function managedAgentsTools(client: AivenClient = mockClient().client): ToolDefinition[] {
  return loadApiTools(client).filter((tool) => tool.category === ServiceCategory.ManagedAgents);
}

function managedAgentsTool(name: string, client?: AivenClient): ToolDefinition {
  const tool = managedAgentsTools(client).find((t) => t.name === name);
  if (!tool) throw new Error(`${name} not loaded`);
  return tool;
}

function rootShape(tool: ToolDefinition): z.ZodRawShape {
  const schema = tool.definition.inputSchema;
  if (!(schema instanceof z.ZodObject))
    throw new Error(`${tool.name} root schema is not an object`);
  return (schema as z.AnyZodObject).shape;
}

function parseResult(result: { content: Array<{ type: string; text?: string }> }): unknown {
  const first = result.content[0];
  const text = first?.type === 'text' ? (first.text ?? '') : '';
  return JSON.parse(unwrapUntrustedResponse(text));
}

describe('managed-agents manifest', () => {
  it('loads the 19 allowlisted tools in the managed-agents category', () => {
    expect(
      managedAgentsTools()
        .map((t) => t.name)
        .sort()
    ).toEqual(ALL_TOOLS);
  });

  it('does not expose third-party integration create', () => {
    expect(managedAgentsTools().map((t) => t.name)).not.toContain(
      'aiven_managed_agents_environment_integration_create'
    );
  });

  it('marks read and write tools', () => {
    for (const tool of managedAgentsTools()) {
      const isWrite = WRITE_TOOLS.includes(tool.name);
      expect(tool.definition.annotations.readOnlyHint, tool.name).toBe(!isWrite);
    }
  });

  it('hides stream on message send and rejects unknown keys', () => {
    const schema = managedAgentsTool('aiven_managed_agents_message_send').definition.inputSchema;
    expect(
      rootShape(managedAgentsTool('aiven_managed_agents_message_send'))['stream']
    ).toBeUndefined();
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        session_id: 'sess1',
        message: 'hello',
      }).success
    ).toBe(true);
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        session_id: 'sess1',
        message: 'hello',
        stream: true,
      }).success
    ).toBe(false);
  });

  it('sends stream false when sending a message', async () => {
    const { client, request } = mockClient({ messages: [] });

    await managedAgentsTool('aiven_managed_agents_message_send', client).handler({
      organization_id: 'org1',
      project: 'proj',
      agent_id: 'agent1',
      session_id: 'sess1',
      message: 'hello',
    });

    expect(request).toHaveBeenCalledWith(
      'POST',
      '/organization/org1/project/proj/managed-agents/agent/agent1/session/sess1/message',
      { message: 'hello', stream: false },
      expect.objectContaining({
        toolName: 'aiven_managed_agents_message_send',
        timeout: 120000,
      })
    );
    expect(
      rootShape(managedAgentsTool('aiven_managed_agents_message_send'))['timeout']
    ).toBeUndefined();
  });

  it('keeps the default timeout on other managed-agents tools', async () => {
    const { client, request, get } = mockClient({ id: 'agent1', name: 'pricing-agent' });

    await managedAgentsTool('aiven_managed_agents_agent_get', client).handler({
      organization_id: 'org1',
      project: 'proj',
      agent_id: 'agent1',
    });

    expect(request).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledWith(
      '/organization/org1/project/proj/managed-agents/agent/agent1',
      expect.objectContaining({
        toolName: 'aiven_managed_agents_agent_get',
      })
    );
    expect(get.mock.calls[0]?.[1]).not.toHaveProperty('timeout', 120000);
    expect((get.mock.calls[0]?.[1] as { timeout?: number } | undefined)?.timeout).toBeUndefined();
  });

  it('requires environment when connecting Aiven to an agent', () => {
    const schema = managedAgentsTool('aiven_managed_agents_agent_aiven_connect').definition
      .inputSchema;
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        environment: 'managed-agents-abc',
      }).success
    ).toBe(true);
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
      }).success
    ).toBe(false);
  });

  it('tells the model not to poll while an environment is deploying', () => {
    for (const name of [
      'aiven_managed_agents_environment_list',
      'aiven_managed_agents_environment_create',
      'aiven_managed_agents_environment_get',
      'aiven_managed_agents_environment_model_list',
      'aiven_managed_agents_agent_create',
    ]) {
      const description = managedAgentsTool(name).definition.description;
      expect(description, name).toMatch(/Do NOT poll/);
      expect(description, name).not.toMatch(/\bPoll `aiven_managed_agents_environment_get`/);
    }

    expect(
      managedAgentsTool('aiven_managed_agents_environment_create').definition.description
    ).toMatch(/takes a few minutes/);
    expect(
      managedAgentsTool('aiven_managed_agents_environment_create').definition.description
    ).toMatch(/when to check the status/);
  });

  it('tells the model to show the limited-availability notice before creating an environment', () => {
    const description = managedAgentsTool('aiven_managed_agents_environment_create').definition
      .description;
    expect(description).toMatch(/limited availability/);
    expect(description).toMatch(/does not require a payment method/);
    expect(description).toMatch(/Agents can make mistakes/);
    expect(description).toMatch(/including scheduled actions/);
    expect(description).toMatch(/aren't authorized to share/);
    expect(description).toMatch(/Wait for the user to confirm before creating the environment/);
  });

  it('tells the model to connect Aiven read-only for service use cases and ask before write access', () => {
    for (const name of [
      'aiven_managed_agents_agent_create',
      'aiven_managed_agents_agent_aiven_connect',
    ]) {
      const description = managedAgentsTool(name).definition.description;
      expect(description, name).toMatch(/read_only/);
      expect(description, name).toMatch(/consumer lag/);
      expect(description, name).toMatch(/slow queries/);
      expect(description, name).toMatch(/ask the user before granting it/);
      expect(description, name).toMatch(/runs SQL queries on PostgreSQL needs `read_write`/);
    }
  });

  it('tells the model to list environment models before create or a model change', () => {
    expect(managedAgentsTool('aiven_managed_agents_agent_create').definition.description).toMatch(
      /Always call `aiven_managed_agents_environment_model_list` before creating an agent/
    );
    expect(managedAgentsTool('aiven_managed_agents_agent_update').definition.description).toMatch(
      /If changing `model`, always call `aiven_managed_agents_environment_model_list` first/
    );
  });

  it('does not repeat the project-list lookup in every tool description', () => {
    for (const tool of managedAgentsTools()) {
      expect(tool.definition.description, tool.name).not.toMatch(/aiven_project_list/);
    }
  });

  it('lists connected integrations before sending third-party connect requests to Console', () => {
    for (const name of [
      'aiven_managed_agents_integration_catalog',
      'aiven_managed_agents_environment_integration_list',
      'aiven_managed_agents_agent_create',
      'aiven_managed_agents_agent_update',
    ]) {
      const description = managedAgentsTool(name).definition.description;
      if (name === 'aiven_managed_agents_environment_integration_list') {
        expect(description, name).toMatch(/Call this tool first/);
      } else {
        expect(description, name).toMatch(/aiven_managed_agents_environment_integration_list/);
      }
      expect(description, name).toMatch(/already connected/);
      expect(description, name).toMatch(/ask which tools to connect/);
      expect(description, name).toMatch(/until the user chooses/);
      expect(description, name).toMatch(/Console/);
      expect(description, name).toMatch(/Agents/);
      expect(description, name).toMatch(/paste/i);
    }
  });

  it('tells the model to ask about a schedule and integrations after creating an agent', () => {
    const createDescription = managedAgentsTool('aiven_managed_agents_agent_create').definition
      .description;
    expect(createDescription).toMatch(/After creating the agent/);
    expect(createDescription).toMatch(/run on a schedule/);
    expect(createDescription).toMatch(/every few minutes/);
    expect(createDescription).toMatch(/Do not create a schedule until the user agrees/);
    expect(createDescription).toMatch(/whether they want to connect one/);

    const scheduleDescription = managedAgentsTool('aiven_managed_agents_schedule_create').definition
      .description;
    expect(scheduleDescription).toMatch(/Do not create a schedule unless the user asked/);
    expect(scheduleDescription).toMatch(/run on a schedule/);
  });

  it('says schedule list, get, and delete are unavailable through MCP', () => {
    for (const name of [
      'aiven_managed_agents_schedule_create',
      'aiven_managed_agents_schedule_update',
    ]) {
      expect(managedAgentsTool(name).definition.description, name).toMatch(
        /Listing, getting, and deleting schedules is not available through MCP/
      );
    }
  });

  it('returns a compact agent list without attached tools', async () => {
    const { client } = mockClient({
      agents: [
        {
          id: 'agent-1',
          name: 'pricing-agent',
          model: 'gemini',
          created_at: '2026-01-01T00:00:00Z',
          tools: [{ id: 'tool-1', name: 'aiven_project_list', description: 'List projects' }],
        },
      ],
    });

    const result = await managedAgentsTool('aiven_managed_agents_agent_list', client).handler({
      organization_id: 'org1',
      project: 'proj',
    });

    expect(parseResult(result)).toEqual({
      showing: 1,
      total: 1,
      agents: [
        {
          id: 'agent-1',
          name: 'pricing-agent',
          model: 'gemini',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });
    expect(rootShape(managedAgentsTool('aiven_managed_agents_agent_list'))['search']).toBeDefined();
  });

  it('returns compact integration tools without descriptions', async () => {
    const { client } = mockClient({
      integrations: [
        {
          catalog_type: 'ahrefs',
          integration_name: 'ahrefs',
          label: 'Ahrefs',
          status: 'connected',
          status_detail: null,
          tools: [
            {
              id: 'ahrefs_batch-analysis',
              name: 'ahrefs_batch-analysis',
              display_name: 'Batch-Analysis',
              description: 'Compares SEO metrics across multiple URLs.',
            },
          ],
        },
      ],
    });

    const result = await managedAgentsTool(
      'aiven_managed_agents_environment_integration_list',
      client
    ).handler({
      organization_id: 'org1',
      project: 'proj',
      environment: 'managed-agents-abc',
    });

    expect(parseResult(result)).toEqual({
      integrations: [
        {
          integration_name: 'ahrefs',
          label: 'Ahrefs',
          status: 'connected',
          status_detail: null,
          tools: [{ id: 'ahrefs_batch-analysis', name: 'ahrefs_batch-analysis' }],
        },
      ],
    });
  });

  it('returns a compact integration catalog', async () => {
    const { client, get } = mockClient({
      integrations: [
        {
          name: 'slack',
          label: 'Slack',
          description: 'Send messages, manage channels',
          mcp_url: 'https://mcp.slack.com/mcp',
          command: 'npx -y slack-mcp-server@latest --transport stdio',
          auth_type: 'bearer',
          token_required: true,
          fields: [{ name: 'token', label: 'Slack Bot Token', type: 'password' }],
        },
      ],
    });

    const result = await managedAgentsTool(
      'aiven_managed_agents_integration_catalog',
      client
    ).handler({
      organization_id: 'org1',
      project: 'proj',
    });

    expect(get).toHaveBeenCalled();
    expect(parseResult(result)).toEqual({
      integrations: [
        {
          name: 'slack',
          label: 'Slack',
          description: 'Send messages, manage channels',
        },
      ],
    });
  });

  it('redacts service_uri on environment responses', () => {
    const redacted = redactSensitiveData({
      environments: [
        { name: 'managed-agents-abc', service_uri: 'https://user:pass@example.invalid' },
      ],
    });
    expect(redacted).toEqual({
      environments: [{ name: 'managed-agents-abc', service_uri: REDACTED_PLACEHOLDER }],
    });
  });
});
