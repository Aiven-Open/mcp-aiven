import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  loadConfig,
  loadHttpMcpRateLimit,
  isMaintenanceMode,
  isExtraProtectionEnabled,
  loadEdgeAuthSecret,
  parseScopes,
  parseWriteAllowlist,
} from '../../src/config.js';
import { ServiceCategory } from '../../src/types.js';

describe('loadConfig', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should throw error when AIVEN_TOKEN is missing in stdio mode', () => {
    delete process.env['AIVEN_TOKEN'];

    expect(() => loadConfig()).toThrow('AIVEN_TOKEN environment variable is required');
    expect(() => loadConfig('stdio')).toThrow('AIVEN_TOKEN environment variable is required');
  });

  it('should allow missing AIVEN_TOKEN in http mode', () => {
    delete process.env['AIVEN_TOKEN'];

    const config = loadConfig('http');

    expect(config.token).toBeUndefined();
  });

  it('should use AIVEN_TOKEN in http mode when provided', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';

    const config = loadConfig('http');

    expect(config.token).toBe('test-token');
  });

  it('should load config with required token', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';

    const config = loadConfig();

    expect(config.token).toBe('test-token');
    expect(config.readOnly).toBe(false);
  });

  it('should disable read-only mode by default when AIVEN_READ_ONLY is unset', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    delete process.env['AIVEN_READ_ONLY'];

    const config = loadConfig();

    expect(config.readOnly).toBe(false);
  });

  it('should enable read-only mode when AIVEN_READ_ONLY is "true"', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_READ_ONLY'] = 'true';

    const config = loadConfig();

    expect(config.readOnly).toBe(true);
  });

  it('should disable read-only mode when AIVEN_READ_ONLY is "false"', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_READ_ONLY'] = 'false';

    const config = loadConfig();

    expect(config.readOnly).toBe(false);
  });

  it('should disable allowSecrets by default when AIVEN_ALLOW_SECRETS is unset', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    delete process.env['AIVEN_ALLOW_SECRETS'];

    const config = loadConfig();

    expect(config.allowSecrets).toBe(false);
  });

  it('should enable allowSecrets when AIVEN_ALLOW_SECRETS is "true"', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_ALLOW_SECRETS'] = 'true';

    const config = loadConfig();

    expect(config.allowSecrets).toBe(true);
  });

  it('should disable allowSecrets for non-exact values like "TRUE" or "1"', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';

    process.env['AIVEN_ALLOW_SECRETS'] = 'TRUE';
    expect(loadConfig().allowSecrets).toBe(false);

    process.env['AIVEN_ALLOW_SECRETS'] = '1';
    expect(loadConfig().allowSecrets).toBe(false);
  });

  it('should leave categories undefined when AIVEN_SERVICES_SCOPE is unset', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    delete process.env['AIVEN_SERVICES_SCOPE'];

    const config = loadConfig();

    expect(config.categories).toBeUndefined();
  });

  it('should parse AIVEN_SERVICES_SCOPE into a category set with implicit core', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_SERVICES_SCOPE'] = 'kafka';

    const config = loadConfig();

    expect(config.categories).toEqual(new Set([ServiceCategory.Core, ServiceCategory.Kafka]));
  });

  it('should throw on unknown scope in AIVEN_SERVICES_SCOPE', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_SERVICES_SCOPE'] = 'postgres';

    expect(() => loadConfig()).toThrow(/AIVEN_SERVICES_SCOPE.*Unknown scope/);
  });

  it('parses AIVEN_SERVICES_SCOPE=opensearch with implicit core', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_SERVICES_SCOPE'] = 'opensearch';

    const config = loadConfig();

    expect(config.categories).toEqual(
      new Set([ServiceCategory.Core, ServiceCategory.OpenSearch])
    );
  });

  it('parses AIVEN_SERVICES_SCOPE=context with implicit core', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_SERVICES_SCOPE'] = 'context';

    const config = loadConfig();

    expect(config.categories).toEqual(
      new Set([ServiceCategory.Core, ServiceCategory.Context])
    );
  });

  it('parses AIVEN_SERVICES_SCOPE=managed-agents with implicit core', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_SERVICES_SCOPE'] = 'managed-agents';

    const config = loadConfig();

    expect(config.categories).toEqual(
      new Set([ServiceCategory.Core, ServiceCategory.ManagedAgents])
    );
  });

  it('leaves writeAllowlist undefined when AIVEN_WRITE_ALLOWLIST is unset', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    delete process.env['AIVEN_WRITE_ALLOWLIST'];

    const config = loadConfig();

    expect(config.writeAllowlist).toBeUndefined();
  });

  it('parses AIVEN_WRITE_ALLOWLIST into a set of tool names', () => {
    process.env['AIVEN_TOKEN'] = 'test-token';
    process.env['AIVEN_WRITE_ALLOWLIST'] = 'aiven_kafka_topic_create, aiven_kafka_topic_update';

    const config = loadConfig();

    expect(config.writeAllowlist).toEqual(
      new Set(['aiven_kafka_topic_create', 'aiven_kafka_topic_update'])
    );
  });
});

describe('parseWriteAllowlist', () => {
  it('returns undefined when input is undefined', () => {
    expect(parseWriteAllowlist(undefined)).toBeUndefined();
  });

  it('returns undefined for an empty string', () => {
    expect(parseWriteAllowlist('')).toBeUndefined();
  });

  it('parses a single tool name', () => {
    expect(parseWriteAllowlist('aiven_kafka_topic_create')).toEqual(
      new Set(['aiven_kafka_topic_create'])
    );
  });

  it('parses comma-separated tool names and trims whitespace', () => {
    expect(parseWriteAllowlist(' aiven_kafka_topic_create , aiven_kafka_topic_update ')).toEqual(
      new Set(['aiven_kafka_topic_create', 'aiven_kafka_topic_update'])
    );
  });

  it('drops empty entries from trailing/duplicate commas', () => {
    expect(parseWriteAllowlist('aiven_kafka_topic_create,,')).toEqual(
      new Set(['aiven_kafka_topic_create'])
    );
  });
});

describe('parseScopes', () => {
  it('returns undefined categories when input is undefined', () => {
    expect(parseScopes(undefined)).toEqual({ categories: undefined });
  });

  it('parses single scope and includes core', () => {
    expect(parseScopes('pg')).toEqual({
      categories: new Set([ServiceCategory.Core, ServiceCategory.Pg]),
    });
  });

  it('parses multiple scopes', () => {
    expect(parseScopes('kafka,pg,application,integrations')).toEqual({
      categories: new Set([
        ServiceCategory.Core,
        ServiceCategory.Kafka,
        ServiceCategory.Pg,
        ServiceCategory.Application,
        ServiceCategory.Integrations,
      ]),
    });
  });

  it('trims whitespace around entries', () => {
    expect(parseScopes(' kafka , pg ')).toEqual({
      categories: new Set([ServiceCategory.Core, ServiceCategory.Kafka, ServiceCategory.Pg]),
    });
  });

  it('rejects empty string', () => {
    const r = parseScopes('');
    expect(r).toMatchObject({ error: expect.stringContaining('Empty scope list') });
  });

  it('rejects unknown scope', () => {
    const r = parseScopes('postgres');
    expect(r).toMatchObject({ error: expect.stringContaining('Unknown scope(s): postgres') });
  });

  it('rejects mix of known and unknown, listing only the unknown', () => {
    const r = parseScopes('pg,postgres,foo');
    expect(r).toMatchObject({ error: expect.stringContaining('postgres, foo') });
  });

  it('returns undefined categories for explicit "all"', () => {
    expect(parseScopes('all')).toEqual({ categories: undefined });
  });

  it('parses opensearch with implicit core', () => {
    expect(parseScopes('opensearch')).toEqual({
      categories: new Set([ServiceCategory.Core, ServiceCategory.OpenSearch]),
    });
  });

  it('allows opensearch combined with other scopes', () => {
    expect(parseScopes('opensearch,kafka')).toEqual({
      categories: new Set([
        ServiceCategory.Core,
        ServiceCategory.OpenSearch,
        ServiceCategory.Kafka,
      ]),
    });
  });

  it('parses the context scope and includes core', () => {
    expect(parseScopes('context')).toEqual({
      categories: new Set([ServiceCategory.Core, ServiceCategory.Context]),
    });
  });

  it('allows context combined with other scopes', () => {
    expect(parseScopes('context,kafka')).toEqual({
      categories: new Set([
        ServiceCategory.Core,
        ServiceCategory.Context,
        ServiceCategory.Kafka,
      ]),
    });
  });

  it('parses the managed-agents scope and includes core', () => {
    expect(parseScopes('managed-agents')).toEqual({
      categories: new Set([ServiceCategory.Core, ServiceCategory.ManagedAgents]),
    });
  });

  it('allows managed-agents combined with other scopes', () => {
    expect(parseScopes('managed-agents,kafka')).toEqual({
      categories: new Set([
        ServiceCategory.Core,
        ServiceCategory.ManagedAgents,
        ServiceCategory.Kafka,
      ]),
    });
  });

  it('rejects "all" combined with other scopes', () => {
    const r = parseScopes('all,kafka');
    expect(r).toMatchObject({ error: expect.stringContaining(`'all' cannot be combined`) });
  });
});

describe('loadHttpMcpRateLimit', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env['MCP_HTTP_RATE_LIMIT_WINDOW_MS'];
    delete process.env['MCP_HTTP_RATE_LIMIT_MAX'];
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should use defaults when env is unset', () => {
    expect(loadHttpMcpRateLimit()).toEqual({ windowMs: 60_000, limit: 1000 });
  });

  it('should read MCP_HTTP_RATE_LIMIT_WINDOW_MS and MCP_HTTP_RATE_LIMIT_MAX', () => {
    process.env['MCP_HTTP_RATE_LIMIT_WINDOW_MS'] = '30000';
    process.env['MCP_HTTP_RATE_LIMIT_MAX'] = '60';

    expect(loadHttpMcpRateLimit()).toEqual({ windowMs: 30_000, limit: 60 });
  });

  it('should fall back to defaults for invalid env values', () => {
    process.env['MCP_HTTP_RATE_LIMIT_WINDOW_MS'] = '0';
    process.env['MCP_HTTP_RATE_LIMIT_MAX'] = '-1';

    expect(loadHttpMcpRateLimit()).toEqual({ windowMs: 60_000, limit: 1000 });
  });
});

describe('isMaintenanceMode', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env['MAINTENANCE_MODE'];
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should be false when MAINTENANCE_MODE is unset', () => {
    expect(isMaintenanceMode()).toBe(false);
  });

  it('should be false when MAINTENANCE_MODE is "false"', () => {
    process.env['MAINTENANCE_MODE'] = 'false';
    expect(isMaintenanceMode()).toBe(false);
  });

  it('should be true when MAINTENANCE_MODE is "true"', () => {
    process.env['MAINTENANCE_MODE'] = 'true';
    expect(isMaintenanceMode()).toBe(true);
  });

  it('should be false for non-exact values like "TRUE" or "1"', () => {
    process.env['MAINTENANCE_MODE'] = 'TRUE';
    expect(isMaintenanceMode()).toBe(false);

    process.env['MAINTENANCE_MODE'] = '1';
    expect(isMaintenanceMode()).toBe(false);
  });
});

describe('isExtraProtectionEnabled', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env['EXTRA_PROTECTION'];
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should be false when EXTRA_PROTECTION is unset', () => {
    expect(isExtraProtectionEnabled()).toBe(false);
  });

  it('should be true only when EXTRA_PROTECTION is exactly "true"', () => {
    process.env['EXTRA_PROTECTION'] = 'true';
    expect(isExtraProtectionEnabled()).toBe(true);

    process.env['EXTRA_PROTECTION'] = 'TRUE';
    expect(isExtraProtectionEnabled()).toBe(false);
  });
});

describe('loadEdgeAuthSecret', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env['MCP_EDGE_AUTH_SECRET'];
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should return undefined when MCP_EDGE_AUTH_SECRET is unset or empty', () => {
    expect(loadEdgeAuthSecret()).toBeUndefined();
    process.env['MCP_EDGE_AUTH_SECRET'] = '';
    expect(loadEdgeAuthSecret()).toBeUndefined();
  });

  it('should return MCP_EDGE_AUTH_SECRET when set', () => {
    process.env['MCP_EDGE_AUTH_SECRET'] = 'cf-rule-secret';
    expect(loadEdgeAuthSecret()).toBe('cf-rule-secret');
  });
});
