import { Client } from '@opensearch-project/opensearch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OpenSearchOutcome,
  READ_ONLY_ANNOTATIONS,
  type ToolDefinition,
  type ToolResult,
} from '../../src/types.js';
import { OpenSearchError, runOpenSearchRequest } from '../../src/tools/opensearch/client.js';
import { createOpenSearchReadTool } from '../../src/tools/opensearch/read-handler.js';
import { readOperation } from '../../src/tools/opensearch/read-operations.js';
import { openSearchReadInput } from '../../src/tools/opensearch/read-schema.js';
import {
  ORG,
  PASSWORD,
  REQUEST_ID,
  WRITABLE,
  callTool,
  mockClient,
  payload,
  text,
  type Api,
} from '../support/clickhouse-tool.js';

vi.mock('../../src/tools/opensearch/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/tools/opensearch/client.js')>();
  return { ...actual, runOpenSearchRequest: vi.fn() };
});

vi.mock('../../src/org-policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/org-policy.js')>();
  return { ...actual, getMcpPolicyCached: vi.fn(actual.fetchMcpPolicyUncached) };
});

const runRequest = vi.mocked(runOpenSearchRequest);

const RUNNING_OPENSEARCH = {
  service_type: 'opensearch',
  state: 'RUNNING',
  project_vpc_id: null,
  components: [
    {
      component: 'opensearch',
      host: 'os-proj.aivencloud.com',
      port: 12691,
      route: 'dynamic',
      usage: 'primary',
    },
  ],
  service_uri_params: { user: 'avnadmin', password: PASSWORD },
};

const SHARDS_OK = { failed: 0 };

function readTool(api: Api = {}, transport: 'stdio' | 'http' = 'stdio'): ToolDefinition {
  const { client } = mockClient({ service: RUNNING_OPENSEARCH, ...api });
  return createOpenSearchReadTool(client, transport);
}

function call(request: Record<string, unknown>, tool = readTool()): Promise<ToolResult> {
  return callTool(tool, { request });
}

function parseRequest(request: unknown): ReturnType<typeof openSearchReadInput.safeParse> {
  return openSearchReadInput.safeParse({
    project: 'proj',
    service_name: 'os',
    reasoning: 'test',
    request,
  });
}

beforeEach(() => {
  runRequest.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('openSearchReadInput', () => {
  it.each([
    { operation: 'search', index: 'logs-*,metrics', size: 0 },
    { operation: 'search', index: 'logs', size: 100, search_after: [1, 'a', true, null] },
    { operation: 'count', index: 'logs', query: { term: { id: '9007199254740993' } } },
    { operation: 'count', index: 'logs' },
    { operation: 'get_document', index: 'logs', id: '1' },
    { operation: 'list_indices' },
    { operation: 'get_mapping', index: 'logs' },
    { operation: 'get_index_settings', index: 'logs-*' },
    { operation: 'list_shards' },
    { operation: 'list_shards', index: 'logs' },
    { operation: 'cluster_health' },
    { operation: 'explain_unassigned_shard' },
    { operation: 'node_stats' },
    { operation: 'search', index: 'logs', profile: true },
    { operation: 'top_queries', type: 'cpu' },
  ])('accepts %o', (request) => {
    expect(parseRequest(request).success).toBe(true);
  });

  it.each([
    { operation: 'delete', index: 'logs' },
    { operation: 'search', index: 'logs', from: 10 },
    { operation: 'search', index: 'logs', size: 101 },
    { operation: 'search', index: 'logs', size: -1 },
    { operation: 'search', index: 'logs', size: 1.5 },
    { operation: 'search', index: '_all' },
    { operation: 'search', index: 'a/b' },
    { operation: 'get_document', index: 'logs-*', id: '1' },
    { operation: 'get_document', index: '.kibana', id: '1' },
    { operation: 'get_document', index: 'logs', id: '' },
    { operation: 'cluster_health', index: 'logs' },
    { operation: 'top_queries', type: 'disk' },
    { operation: 'get_index_settings' },
    { operation: 'explain_unassigned_shard', index: 'logs' },
    { operation: 'node_stats', metric: 'os' },
    { operation: 'search', index: 'logs', profile: 'yes' },
    { operation: 'count', index: 'logs', query: { term: { id: 9007199254740992 } } },
    { operation: 'search', index: 'logs', sort: ['id'], search_after: [9007199254740992] },
  ])('refuses %o', (request) => {
    expect(parseRequest(request).success).toBe(false);
  });

  it.each([
    [{ operation: 'search', index: '_all' }, 'first character cannot be _'],
    [{ operation: 'get_document', index: 'logs-*', id: '1' }, 'one exact index name'],
    [{ operation: 'get_document', index: 'logs', id: '..' }, 'document _id cannot be'],
  ])('explains why it refuses %o', (request, reason) => {
    expect(parseRequest(request).error?.issues).toEqual([
      expect.objectContaining({ message: expect.stringContaining(reason) }),
    ]);
  });

  it('refuses unknown top-level keys', () => {
    const input = { project: 'p', service_name: 's', reasoning: 'r', body: {} };
    expect(
      openSearchReadInput.safeParse({ ...input, request: { operation: 'cluster_health' } }).success
    ).toBe(false);
  });
});

describe('readOperation send', () => {
  const sendCases: [Record<string, unknown>, Record<string, unknown>][] = [
    [
      {
        operation: 'search',
        index: 'logs-*',
        query: { match_all: {} },
        aggs: { a: {} },
        sort: ['@timestamp'],
        _source: ['level'],
        search_after: [5],
      },
      {
        method: 'POST',
        path: '/logs-*/_search',
        querystring: { cancel_after_time_interval: '25s' },
        body: {
          query: { match_all: {} },
          aggs: { a: {} },
          sort: ['@timestamp'],
          _source: ['level'],
          search_after: [5],
          size: 10,
          timeout: '25s',
        },
      },
    ],
    [
      { operation: 'count', index: 'logs' },
      { method: 'GET', path: '/logs/_count', querystring: {}, body: '' },
    ],
    [
      { operation: 'count', index: 'a,b', query: { match_all: {} } },
      { method: 'POST', path: '/a%2Cb/_count', body: { query: { match_all: {} } } },
    ],
    [
      { operation: 'get_document', index: 'logs', id: 'a/b?c' },
      { method: 'GET', path: '/logs/_doc/a%2Fb%3Fc', querystring: {}, body: '' },
    ],
    [
      { operation: 'list_indices' },
      {
        method: 'GET',
        path: '/_cat/indices/*',
        querystring: {
          format: 'json',
          h: ['health', 'status', 'index', 'pri', 'rep', 'docs.count', 'store.size'],
        },
        body: '',
      },
    ],
    [
      { operation: 'get_mapping', index: 'logs' },
      { method: 'GET', path: '/logs/_mapping', querystring: {}, body: '' },
    ],
    [
      { operation: 'search', index: 'logs', profile: true },
      { method: 'POST', body: { size: 10, timeout: '25s', profile: true } },
    ],
    [
      { operation: 'get_index_settings', index: 'logs' },
      { method: 'GET', path: '/logs/_settings', querystring: { flat_settings: true }, body: '' },
    ],
    [
      { operation: 'list_shards' },
      {
        method: 'GET',
        path: '/_cat/shards',
        querystring: {
          format: 'json',
          h: ['index', 'shard', 'prirep', 'state', 'docs', 'store', 'node', 'unassigned.reason'],
          s: ['state', 'store:desc'],
        },
        body: '',
      },
    ],
    [
      { operation: 'list_shards', index: 'logs' },
      { method: 'GET', path: '/_cat/shards/logs' },
    ],
    [
      { operation: 'explain_unassigned_shard' },
      { method: 'GET', path: '/_cluster/allocation/explain', querystring: {} },
    ],
    [
      { operation: 'node_stats' },
      {
        method: 'GET',
        path: '/_nodes/stats/os%2Cjvm%2Cfs%2Cthread_pool%2Cbreaker%2Cindices/query_cache%2Crequest_cache%2Cfielddata',
        querystring: {},
        body: '',
      },
    ],
    [
      { operation: 'cluster_health' },
      { method: 'GET', path: '/_cluster/health', querystring: {}, body: '' },
    ],
    [
      { operation: 'top_queries' },
      {
        method: 'GET',
        path: '/_insights/top_queries',
        querystring: { type: 'latency' },
        body: '',
      },
    ],
  ];

  it.each(sendCases)('sends %o', (request, expected) => {
    const client = new Client({ node: 'http://localhost:9200' });
    const transport = vi.spyOn(client.transport, 'request').mockReturnValue({} as never);
    const options = { opaqueId: 'tag' };

    const input = parseRequest(request);
    if (!input.success) throw input.error;
    void readOperation(input.data.request).send(client, options);

    expect(transport).toHaveBeenCalledWith(expect.objectContaining(expected), options, undefined);
  });
});

describe('aiven_opensearch_read', () => {
  it('is read-only', () => {
    expect(readTool().definition.annotations).toEqual(READ_ONLY_ANNOTATIONS);
  });

  it('sends the request with the target, tag and limits', async () => {
    runRequest.mockResolvedValue({ top_queries: [] });

    await call({ operation: 'top_queries' });

    expect(runRequest.mock.calls[0]?.[0]).toMatchObject({
      target: { host: 'os-proj.aivencloud.com', port: 12691, user: 'avnadmin', password: PASSWORD },
      opaqueId: `mcp-aiven aiven_opensearch_read ${REQUEST_ID}`,
      timeoutMs: 30_000,
      maxResponseBytes: 8 * 1024 * 1024,
    });
  });

  const hit = { _index: 'logs', _id: '1', _score: null, sort: [5], _source: { level: 'error' } };
  const searchBody = {
    took: 1,
    timed_out: false,
    _shards: SHARDS_OK,
    hits: { total: { value: 10000, relation: 'gte' }, hits: [hit] },
  };

  const shapeCases: [string, Record<string, unknown>, unknown, unknown][] = [
    [
      'search',
      { operation: 'search', index: 'logs' },
      searchBody,
      { total: 10000, totalIsLowerBound: true, hits: [hit] },
    ],
    [
      'partial search with aggregations',
      { operation: 'search', index: 'logs' },
      {
        took: 1,
        timed_out: true,
        _shards: { failed: 2 },
        hits: { total: { value: 0, relation: 'eq' }, hits: [] },
        aggregations: { levels: { buckets: [] } },
      },
      {
        total: 0,
        totalIsLowerBound: false,
        hits: [],
        aggregations: { levels: { buckets: [] } },
        partial: { timedOut: true, failedShards: 2 },
      },
    ],
    [
      'count',
      { operation: 'count', index: 'logs' },
      { count: 3, _shards: SHARDS_OK },
      { count: 3 },
    ],
    [
      'partial count',
      { operation: 'count', index: 'logs' },
      { count: 3, _shards: { failed: 1 } },
      { count: 3, partial: { timedOut: false, failedShards: 1 } },
    ],
    [
      'found document',
      { operation: 'get_document', index: 'logs', id: '1' },
      { found: true, _source: { a: 1 } },
      { found: true, document: { a: 1 } },
    ],
    [
      'missing document',
      { operation: 'get_document', index: 'logs', id: '1' },
      { found: false },
      { found: false },
    ],
    [
      'indices',
      { operation: 'list_indices' },
      [
        {
          health: 'green',
          status: 'open',
          index: 'logs',
          pri: '1',
          rep: '0',
          'docs.count': '2',
          'store.size': '1kb',
        },
      ],
      {
        indices: [
          {
            health: 'green',
            status: 'open',
            name: 'logs',
            primaryShards: '1',
            replicasPerPrimary: '0',
            docCount: '2',
            size: '1kb',
          },
        ],
      },
    ],
    [
      'mapping',
      { operation: 'get_mapping', index: 'logs' },
      {
        logs: {
          mappings: {
            properties: {
              title: { type: 'text', fields: { keyword: { type: 'keyword' } } },
              user: { properties: { password: { type: 'keyword' } } },
              tags: { type: 'nested', properties: { name: { type: 'keyword' } } },
            },
          },
        },
        empty: { mappings: {} },
      },
      {
        indices: [
          {
            index: 'logs',
            fields: [
              { field: 'title', type: 'text' },
              { field: 'title.keyword', type: 'keyword' },
              { field: 'user', type: 'object' },
              { field: 'user.password', type: 'keyword' },
              { field: 'tags', type: 'nested' },
              { field: 'tags.name', type: 'keyword' },
            ],
          },
          { index: 'empty', fields: [] },
        ],
      },
    ],
    [
      'index settings',
      { operation: 'get_index_settings', index: 'logs' },
      { logs: { settings: { 'index.refresh_interval': '30s' } } },
      { indices: [{ index: 'logs', settings: { 'index.refresh_interval': '30s' } }] },
    ],
    [
      'shards',
      { operation: 'list_shards' },
      [
        {
          index: 'logs',
          shard: '0',
          prirep: 'r',
          state: 'UNASSIGNED',
          docs: null,
          store: null,
          node: null,
          'unassigned.reason': 'INDEX_CREATED',
        },
        {
          index: 'logs',
          shard: '0',
          prirep: 'p',
          state: 'STARTED',
          docs: '5',
          store: '4.6kb',
          node: 'node-1',
          'unassigned.reason': null,
        },
      ],
      {
        shards: [
          {
            index: 'logs',
            shard: '0',
            primary: false,
            state: 'UNASSIGNED',
            docCount: null,
            size: null,
            node: null,
            unassignedReason: 'INDEX_CREATED',
          },
          {
            index: 'logs',
            shard: '0',
            primary: true,
            state: 'STARTED',
            docCount: '5',
            size: '4.6kb',
            node: 'node-1',
          },
        ],
      },
    ],
    [
      'top queries',
      { operation: 'top_queries' },
      { top_queries: [{ id: 'q' }], extra: 1 },
      { top_queries: [{ id: 'q' }] },
    ],
    [
      'no top queries',
      { operation: 'top_queries', type: 'cpu' },
      { top_queries: [] },
      { top_queries: [], note: expect.stringContaining('`cpu.enabled`') },
    ],
  ];

  it.each(shapeCases)('shapes %s', async (_name, request, body, expected) => {
    runRequest.mockResolvedValue(body);

    expect(payload(await call(request))).toEqual(expected);
  });

  it('keeps only the useful cluster health fields', async () => {
    const health = {
      cluster_name: 'c',
      status: 'green',
      timed_out: false,
      number_of_nodes: 3,
      number_of_data_nodes: 3,
      active_primary_shards: 1,
      active_shards: 2,
      relocating_shards: 0,
      initializing_shards: 0,
      unassigned_shards: 0,
      delayed_unassigned_shards: 0,
      number_of_pending_tasks: 0,
      active_shards_percent_as_number: 100,
    };
    runRequest.mockResolvedValue({ ...health, discovered_master: true });

    expect(payload(await call({ operation: 'cluster_health' }))).toEqual(health);
  });

  it('explains an unassigned shard without node addresses', async () => {
    const decider = { decider: 'same_shard', decision: 'NO', explanation: 'already allocated' };
    const explanation = {
      index: 'logs',
      shard: 0,
      primary: false,
      unassigned_info: {
        reason: 'INDEX_CREATED',
        at: '2026-12-28T13:38:02.883Z',
        last_allocation_status: 'no_attempt',
      },
      can_allocate: 'no',
      allocate_explanation: 'not permitted to any of the nodes',
    };
    const decision = { node_name: 'node-1', node_decision: 'no', deciders: [decider] };
    runRequest.mockResolvedValue({
      ...explanation,
      node_allocation_decisions: [{ ...decision, transport_address: '172.17.0.3:9300' }],
    });

    expect(payload(await call({ operation: 'explain_unassigned_shard' }))).toEqual({
      ...explanation,
      node_allocation_decisions: [decision],
    });
  });

  it('answers that every shard is assigned instead of failing', async () => {
    runRequest.mockRejectedValue(
      new OpenSearchError(
        OpenSearchOutcome.RequestRejected,
        'illegal_argument_exception: unable to find any unassigned shards to explain [ClusterAllocationExplainRequest[useAnyUnassignedShard=true]',
        400
      )
    );

    const result = await call({ operation: 'explain_unassigned_shard' });

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({
      note: 'Every shard is assigned, so there is nothing to explain.',
    });
  });

  it('still fails when explaining a shard fails for another reason', async () => {
    runRequest.mockRejectedValue(
      new OpenSearchError(OpenSearchOutcome.AccessDenied, 'no permissions', 403)
    );

    const result = await call({ operation: 'explain_unassigned_shard' });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('no permissions');
  });

  it('keeps only the useful node stats and the pools and breakers with a problem', async () => {
    const cache = { memory_size_in_bytes: 10, hit_count: 1, miss_count: 2, evictions: 0 };
    const fielddata = { memory_size_in_bytes: 192, evictions: 0 };
    const idle = { threads: 8, active: 1, queue: 0, rejected: 0, largest: 8, completed: 8 };
    const collectors = { young: { collection_count: 15, collection_time_in_millis: 54 } };
    const cpu = { percent: 4, load_average: { '1m': 0.44 } };
    const heap = { heap_used_percent: 23, heap_max_in_bytes: 536870912 };
    const disk = { total_in_bytes: 100, available_in_bytes: 40 };
    runRequest.mockResolvedValue({
      _nodes: { total: 2, successful: 1, failed: 1 },
      nodes: {
        id: {
          name: 'node-1',
          ip: '172.17.0.3:9300',
          roles: ['data'],
          os: { cpu, mem: { total_in_bytes: 200, used_percent: 77, free_percent: 23 } },
          jvm: { uptime_in_millis: 25664, mem: { ...heap, pools: {} }, gc: { collectors } },
          fs: { total: { ...disk, free_in_bytes: 50 } },
          indices: { query_cache: cache, request_cache: cache, fielddata },
          breakers: { parent: { tripped: 2, overhead: 1 }, request: { tripped: 0, overhead: 1 } },
          thread_pool: {
            search: idle,
            write: { ...idle, rejected: 3 },
            get: { ...idle, queue: 1 },
          },
        },
      },
    });

    expect(payload(await call({ operation: 'node_stats' }))).toEqual({
      nodes: [
        {
          name: 'node-1',
          roles: ['data'],
          uptime_in_millis: 25664,
          cpu,
          memory: { total_in_bytes: 200, used_percent: 77 },
          heap,
          garbage_collection: collectors,
          disk,
          caches: { query_cache: cache, request_cache: cache, fielddata },
          tripped_breakers: { parent: { tripped: 2 } },
          busy_thread_pools: {
            write: { active: 1, queue: 0, rejected: 3 },
            get: { active: 1, queue: 1, rejected: 0 },
          },
        },
      ],
      failedNodes: 1,
    });
  });

  it('returns the slowest shards of a profiled search without the raw breakdown', async () => {
    const part = (type: string, nanos: number): Record<string, unknown> => ({
      type,
      description: 'name:red',
      time_in_nanos: nanos,
      breakdown: { score: 1 },
    });
    const shard = (id: string, nanos: number): Record<string, unknown> => ({
      id,
      searches: [{ query: [part('TermQuery', nanos)], rewrite_time: 0, collector: [] }],
      aggregations: [],
    });
    const slowest = {
      id: 'slowest',
      searches: [
        {
          query: [{ ...part('BooleanQuery', 9_000_000), children: [part('TermQuery', 1_500_000)] }],
          rewrite_time: 500_000,
        },
      ],
      aggregations: [part('Terms', 300_000)],
      fetch: [part('fetch', 200_000)],
    };
    const others = [1, 2, 3, 4, 5].map((ms) => shard(`shard-${ms}`, ms * 1_000_000));
    runRequest.mockResolvedValue({
      ...searchBody,
      took: 12,
      profile: { shards: [...others, slowest] },
    });

    const { profile } = payload(
      await call({ operation: 'search', index: 'logs', profile: true })
    ) as { profile: { slowestShards: { shard: string }[] } };

    const described = { description: 'name:red' };
    expect(profile).toMatchObject({ tookMs: 12, profiledShards: 6 });
    expect(profile.slowestShards.map(({ shard: id }) => id)).toEqual([
      'slowest',
      'shard-5',
      'shard-4',
      'shard-3',
      'shard-2',
    ]);
    expect(profile.slowestShards[0]).toEqual({
      shard: 'slowest',
      totalMs: 10,
      rewriteMs: 0.5,
      query: [
        {
          ...described,
          type: 'BooleanQuery',
          ms: 9,
          children: [{ ...described, type: 'TermQuery', ms: 1.5 }],
        },
      ],
      aggregations: [{ ...described, type: 'Terms', ms: 0.3 }],
      fetch: [{ ...described, type: 'fetch', ms: 0.2 }],
    });
  });

  it('refuses when MCP is disabled for the organization', async () => {
    const policy = {
      organizations: [{ ...WRITABLE, organization_id: ORG, mcp_enabled: false }],
    };

    const result = await call({ operation: 'cluster_health' }, readTool({ policy }));

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/disabled MCP connections/);
    expect(runRequest).not.toHaveBeenCalled();
  });

  it('refuses a service that is not OpenSearch', async () => {
    const service = { ...RUNNING_OPENSEARCH, service_type: 'pg' };

    const result = await call({ operation: 'cluster_health' }, readTool({ service }));

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/not an Aiven for OpenSearch service/);
    expect(runRequest).not.toHaveBeenCalled();
  });

  it.each<[OpenSearchOutcome, string, RegExp]>([
    [OpenSearchOutcome.Timeout, 'timed out', /Narrow the query/],
    [OpenSearchOutcome.ConnectFailed, 'os-proj.aivencloud.com refused', /could not connect/],
    [OpenSearchOutcome.RequestRejected, 'parsing_exception', /parsing_exception/],
  ])('reports the %s error', async (outcome, message, expected) => {
    runRequest.mockRejectedValue(new OpenSearchError(outcome, message));

    const result = await call({ operation: 'cluster_health' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(expected);
    expect(text(result)).not.toContain('os-proj');
    expect(text(result)).toContain(REQUEST_ID);
  });

  it('fails cleanly on an unexpected body', async () => {
    runRequest.mockResolvedValue({ error: 'x' });

    const result = await call({ operation: 'cluster_health' });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/unexpected format/);
  });
});
