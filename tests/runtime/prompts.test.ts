import { describe, it, expect } from 'vitest';
import {
  MANAGED_AGENTS_INSTRUCTIONS,
  MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS,
  readOnlyInstructions,
} from '../../src/prompts.js';

describe('readOnlyInstructions', () => {
  describe('without a write allowlist', () => {
    it('states no writes are possible', () => {
      const text = readOnlyInstructions('http');
      expect(text).toContain('READ-ONLY mode');
      expect(text).toContain('CANNOT create, update, or delete any resources');
    });

    it('treats an empty allowlist the same as none', () => {
      const text = readOnlyInstructions('http', new Set());
      expect(text).toContain('CANNOT create, update, or delete any resources');
      expect(text).not.toContain('write allowlist');
    });

    it('gives the http reconnect hint', () => {
      const text = readOnlyInstructions('http');
      expect(text).toContain('reconnect without the `read_only=true` query parameter');
    });

    it('gives the stdio env-var hint', () => {
      const text = readOnlyInstructions('stdio');
      expect(text).toContain('AIVEN_READ_ONLY=false');
    });
  });

  describe('with a write allowlist', () => {
    it('names the re-enabled write tools and does not claim writes are impossible', () => {
      const text = readOnlyInstructions('http', new Set(['aiven_service_create']));
      expect(text).toContain('write allowlist');
      expect(text).toContain('aiven_service_create');
      expect(text).toContain('you CAN use');
      expect(text).not.toContain('CANNOT create, update, or delete any resources');
    });

    it('lists multiple allowlisted tools sorted for stable output', () => {
      const text = readOnlyInstructions(
        'http',
        new Set(['aiven_service_create', 'aiven_kafka_topic_create'])
      );
      expect(text).toContain('aiven_kafka_topic_create, aiven_service_create');
    });

    it('still explains how to fully disable read-only mode', () => {
      const text = readOnlyInstructions('stdio', new Set(['aiven_service_create']));
      expect(text).toContain('AIVEN_READ_ONLY=false');
    });
  });
});

describe('MANAGED_AGENTS_INSTRUCTIONS', () => {
  it('tells the model to list projects first and not ask for organization_id', () => {
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('call `aiven_project_list` first');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('Do not ask the user for `organization_id`');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('If there is one project, use it');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('ask which one to use');
  });

  it('tells the model to show the limited-availability notice before enabling Agents', () => {
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('limited availability');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('does not require a payment method');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('Agents can make mistakes');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain('including scheduled actions');
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain("aren't authorized to share");
    expect(MANAGED_AGENTS_INSTRUCTIONS).toContain(
      'Wait for the user to confirm before creating the environment'
    );
  });

  it('does not repeat tool-specific create, connect, or schedule rules', () => {
    expect(MANAGED_AGENTS_INSTRUCTIONS).not.toContain(
      'aiven_managed_agents_environment_integration_list'
    );
    expect(MANAGED_AGENTS_INSTRUCTIONS).not.toContain('aiven_managed_agents_agent_aiven_connect');
    expect(MANAGED_AGENTS_INSTRUCTIONS).not.toContain('After creating an agent');
    expect(MANAGED_AGENTS_INSTRUCTIONS).not.toContain('Do you want to try it?');
    expect(MANAGED_AGENTS_INSTRUCTIONS).not.toContain('suggest once per conversation');
  });
});

describe('MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS', () => {
  it('tells the model to suggest a free scheduled agent for managed-agent use cases', () => {
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('Kafka consumer lag');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('hot partitions');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('PostgreSQL slow queries');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('Kafka health check');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('application log summary');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain(
      'anything else an Aiven managed agent can help with'
    );
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('answer their question first');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('suggest once per conversation');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain(
      'Always say this sentence, and do not paraphrase it'
    );
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain(
      'Aiven can create a free agent that does this on a schedule on Aiven infrastructure, connect it to your data, and send alerts to Slack. Do you want to try it?'
    );
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain('Ready to set up an agent?');
    expect(MANAGED_AGENTS_SUGGESTION_INSTRUCTIONS).toContain(
      'Do not create an environment or agent until the user agrees'
    );
  });
});
