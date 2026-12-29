import { describe, expect, it } from 'vitest';
import {
  resolveServiceEndpoint,
  type DirectService,
} from '../../src/shared/direct-service/endpoint.js';
import { CLICKHOUSE_ENGINE } from '../../src/tools/clickhouse/shared.js';

const resolveClickHouseEndpoint = (
  found: DirectService,
  transport: 'stdio' | 'http'
): ReturnType<typeof resolveServiceEndpoint> =>
  resolveServiceEndpoint(found, CLICKHOUSE_ENGINE, transport);

type Component = NonNullable<DirectService['components']>[number];

function https(route: string, host: string, overrides: Partial<Component> = {}): Component {
  return {
    component: 'clickhouse_https',
    host,
    port: 12691,
    route,
    usage: 'primary',
    ...overrides,
  };
}

const DYNAMIC = https('dynamic', 'ch-dynamic.aivencloud.com');
const PUBLIC = https('public', 'public-ch.aivencloud.com');

function service(overrides: Partial<DirectService> = {}): DirectService {
  return {
    service_type: 'clickhouse',
    state: 'RUNNING',
    project_vpc_id: null,
    components: [
      {
        component: 'clickhouse',
        host: 'ch-dynamic.aivencloud.com',
        port: 12690,
        route: 'dynamic',
        usage: 'primary',
      },
      DYNAMIC,
    ],
    service_uri_params: { user: 'avnadmin', password: 'AVNS_secret' },
    ...overrides,
  };
}

const VPC_ONLY = service({
  project_vpc_id: 'vpc-1',
  components: [DYNAMIC, https('privatelink', 'privatelink-ch.aivencloud.com')],
});

describe('resolveClickHouseEndpoint', () => {
  it('uses the dynamic component of a public, non-VPC service', () => {
    expect(resolveClickHouseEndpoint(service(), 'http')).toEqual({
      ok: true,
      target: {
        host: 'ch-dynamic.aivencloud.com',
        port: 12691,
        user: 'avnadmin',
        password: 'AVNS_secret',
      },
    });
  });

  it('prefers the public component of a VPC service with public access, in both transports', () => {
    const vpcWithPublic = service({ project_vpc_id: 'vpc-1', components: [DYNAMIC, PUBLIC] });
    for (const transport of ['http', 'stdio'] as const) {
      const result = resolveClickHouseEndpoint(vpcWithPublic, transport);
      expect(result).toMatchObject({ ok: true, target: { host: 'public-ch.aivencloud.com' } });
    }
  });

  it('returns private_network for a VPC-only service in hosted mode', () => {
    const result = resolveClickHouseEndpoint(VPC_ONLY, 'http');
    expect(result).toMatchObject({ ok: false, outcome: 'private_network' });
    if (result.ok) return;
    expect(result.message).toMatch(/private network/);
    expect(result.message).toMatch(/hosted/i);
    expect(result.message).toMatch(/locally/);
  });

  it('falls through to the dynamic component for a VPC-only service in stdio mode', () => {
    expect(resolveClickHouseEndpoint(VPC_ONLY, 'stdio')).toMatchObject({
      ok: true,
      target: { host: 'ch-dynamic.aivencloud.com' },
    });
  });

  it('never uses a privatelink component', () => {
    const onlyPrivatelink = service({
      components: [https('privatelink', 'privatelink-ch.aivencloud.com')],
    });
    expect(resolveClickHouseEndpoint(onlyPrivatelink, 'stdio')).toMatchObject({
      ok: false,
      outcome: 'no_endpoint',
    });
  });

  it('ignores replica and other non-primary components', () => {
    const replicaOnly = service({
      components: [
        https('public', 'replica-public.aivencloud.com', { usage: 'replica' }),
        https('dynamic', 'replica-dynamic.aivencloud.com', { usage: 'replica' }),
        DYNAMIC,
      ],
    });
    expect(resolveClickHouseEndpoint(replicaOnly, 'http')).toMatchObject({
      ok: true,
      target: { host: 'ch-dynamic.aivencloud.com' },
    });
  });

  it('rejects a service that is not ClickHouse', () => {
    expect(resolveClickHouseEndpoint(service({ service_type: 'pg' }), 'stdio')).toMatchObject({
      ok: false,
      outcome: 'wrong_service_type',
    });
  });

  it('rejects a service that is not running', () => {
    const result = resolveClickHouseEndpoint(service({ state: 'REBUILDING' }), 'stdio');
    expect(result).toMatchObject({ ok: false, outcome: 'not_running' });
    if (!result.ok) expect(result.message).toContain('REBUILDING');
  });

  it.each([
    ['missing', { user: 'avnadmin' }],
    ['empty', { user: 'avnadmin', password: '' }],
    ['redacted', { user: 'avnadmin', password: '[REDACTED]' }],
    ['redacted without brackets', { user: 'avnadmin', password: 'redacted' }],
    ['no user', { password: 'AVNS_secret' }],
  ])('returns no_credentials when the password is %s', (_label, params) => {
    const result = resolveClickHouseEndpoint(service({ service_uri_params: params }), 'stdio');
    expect(result).toMatchObject({ ok: false, outcome: 'no_credentials' });
    if (!result.ok) expect(result.message).toMatch(/cannot read service credentials/);
  });

  it('returns no_credentials when service_uri_params is absent', () => {
    const withoutParams = service();
    delete withoutParams.service_uri_params;
    expect(resolveClickHouseEndpoint(withoutParams, 'stdio')).toMatchObject({
      ok: false,
      outcome: 'no_credentials',
    });
  });

  it.each([0, 65536, 12.5, Number.NaN])('rejects port %s', (port) => {
    const badPort = service({ components: [https('dynamic', 'ch.aivencloud.com', { port })] });
    expect(resolveClickHouseEndpoint(badPort, 'stdio')).toMatchObject({
      ok: false,
      outcome: 'no_endpoint',
    });
  });
});
