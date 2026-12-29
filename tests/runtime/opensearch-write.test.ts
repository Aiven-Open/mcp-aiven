import { Client } from '@opensearch-project/opensearch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PolicyRead, type McpPolicyResult } from '../../src/org-policy.js';
import { OpenSearchError, runOpenSearchRequest } from '../../src/tools/opensearch/client.js';
import { createOpenSearchWriteTool } from '../../src/tools/opensearch/write-handler.js';
import { openSearchWriteInput } from '../../src/tools/opensearch/write-schema.js';
import type { DirectService } from '../../src/shared/direct-service/endpoint.js';
import {
  OpenSearchOutcome,
  WRITE_DML_ANNOTATIONS,
  type HandlerContext,
  type ToolResult,
} from '../../src/types.js';
import {
  GUARD_ALLOWED,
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

const runRequest = vi.mocked(runOpenSearchRequest);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const HOST = 'os-proj.aivencloud.com';

const SERVICE: DirectService = {
  service_type: 'opensearch',
  state: 'RUNNING',
  project_vpc_id: null,
  components: [
    { component: 'opensearch', host: HOST, port: 12691, route: 'dynamic', usage: 'primary' },
  ],
  service_uri_params: { user: 'avnadmin', password: PASSWORD },
};

const DELETE_ONE = {
  operation: 'write_documents',
  index: 'products',
  documents: [{ action: 'delete', id: '1' }],
};

const BULK_OK = { items: [{ delete: { _id: '1', status: 200, result: 'deleted' } }] };

interface Options {
  api?: Api;
  policy?: McpPolicyResult;
  transport?: 'stdio' | 'http';
}

function call(
  request: Record<string, unknown> = DELETE_ONE,
  { api = {}, policy = GUARD_ALLOWED, transport = 'stdio' }: Options = {}
): Promise<ToolResult> {
  const { client } = mockClient({ service: SERVICE, ...api });
  const context: HandlerContext = { token: 'tok', requestId: REQUEST_ID, orgPolicy: policy };
  return callTool(createOpenSearchWriteTool(client, transport), { request }, context);
}

async function sentToSdk(): Promise<unknown> {
  const sdk = new Client({ node: 'http://localhost:9200' });
  const request = vi.fn().mockResolvedValue({ body: {} });
  sdk.transport.request = request;
  await runRequest.mock.calls[0]?.[0].send(sdk, { opaqueId: 'tag' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[1]).toEqual({ opaqueId: 'tag' });
  return request.mock.calls[0]?.[0];
}

beforeEach(() => {
  runRequest.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('openSearchWriteInput', () => {
  const parse = (request: unknown, extra: Record<string, unknown> = {}): boolean =>
    openSearchWriteInput.safeParse({
      project: 'proj',
      service_name: 'os',
      reasoning: 'test',
      request,
      ...extra,
    }).success;

  const documents = (count: number): unknown => ({
    ...DELETE_ONE,
    documents: Array.from({ length: count }, (_, i) => ({ action: 'delete', id: String(i) })),
  });

  const withItem = (item: unknown): unknown => ({ ...DELETE_ONE, documents: [item] });

  it.each<[string, unknown]>([
    ['create without id', withItem({ action: 'create', document: {} })],
    ['100 documents', documents(100)],
    ['create_index without a body', { operation: 'create_index', index: 'a' }],
    ['put_mapping', { operation: 'put_mapping', index: 'a', properties: {} }],
  ])('accepts %s', (_name, request) => {
    expect(parse(request)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['0 documents', documents(0)],
    ['101 documents', documents(101)],
    ['delete_index', { operation: 'delete_index', index: 'a' }],
    ['a wildcard index', { ...DELETE_ONE, index: 'logs-*' }],
    ['a system index', { ...DELETE_ONE, index: '.kibana' }],
    ['an unknown request key', { ...DELETE_ONE, refresh: true }],
    ['an unknown item key', withItem({ action: 'delete', id: '1', routing: 'x' })],
    ['index without id', withItem({ action: 'index', document: {} })],
    ['update without id', withItem({ action: 'update', document: {} })],
    ['delete without id', withItem({ action: 'delete' })],
  ])('refuses %s', (_name, request) => {
    expect(parse(request)).toBe(false);
  });

  it('refuses an integer too large to be exact and says where it is', () => {
    const document = { id: 9007199254740991, price: 1.5, nested: [{ id: -9007199254740992 }] };
    const result = openSearchWriteInput.safeParse({
      project: 'proj',
      service_name: 'os',
      reasoning: 'test',
      request: withItem({ action: 'index', id: '1', document }),
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['request', 'documents', '0', 'document', 'nested', '0', 'id'],
        message: expect.stringContaining('Send it as a string'),
      }),
    ]);
  });

  it('refuses an unknown top-level key', () => {
    expect(parse(DELETE_ONE, { pipeline: 'x' })).toBe(false);
  });
});

describe('aiven_opensearch_write', () => {
  it('is a destructive write tool', () => {
    const tool = createOpenSearchWriteTool(mockClient().client, 'stdio');

    expect(tool.definition.annotations).toEqual(WRITE_DML_ANNOTATIONS);
  });

  it('sends one tagged, limited request to the service', async () => {
    runRequest.mockResolvedValue(BULK_OK);

    await call();

    expect(runRequest).toHaveBeenCalledTimes(1);
    expect(runRequest.mock.calls[0]?.[0]).toMatchObject({
      target: { host: HOST, port: 12691, user: 'avnadmin', password: PASSWORD },
      opaqueId: `mcp-aiven aiven_opensearch_write ${REQUEST_ID}`,
      timeoutMs: 65_000,
      maxResponseBytes: 8 * 1024 * 1024,
    });
  });

  it('sends every document action as bulk lines', async () => {
    runRequest.mockResolvedValue(BULK_OK);

    await call({
      ...DELETE_ONE,
      documents: [
        { action: 'create', id: 'a', document: { n: 1 } },
        { action: 'index', id: 'b', document: { n: 2 } },
        { action: 'update', id: 'c', document: { n: 3 } },
        { action: 'delete', id: 'd' },
      ],
    });

    expect(await sentToSdk()).toEqual({
      method: 'PUT',
      path: '/products/_bulk',
      querystring: { timeout: '60s' },
      bulkBody: [
        { create: { _id: 'a' } },
        { n: 1 },
        { index: { _id: 'b' } },
        { n: 2 },
        { update: { _id: 'c' } },
        { doc: { n: 3 } },
        { delete: { _id: 'd' } },
      ],
    });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      'create_index',
      { operation: 'create_index', index: 'a', mappings: { dynamic: false }, settings: { x: 1 } },
      { method: 'PUT', path: '/a', body: { mappings: { dynamic: false }, settings: { x: 1 } } },
    ],
    [
      'create_index without a body',
      { operation: 'create_index', index: 'a' },
      { method: 'PUT', path: '/a', body: {} },
    ],
    [
      'put_mapping',
      { operation: 'put_mapping', index: 'a', properties: { p: { type: 'float' } } },
      { method: 'POST', path: '/a/_mapping', body: { properties: { p: { type: 'float' } } } },
    ],
  ])('sends %s', async (_name, request, sent) => {
    runRequest.mockResolvedValue({ acknowledged: true, shards_acknowledged: true });

    await call(request);

    expect(await sentToSdk()).toEqual({ ...sent, querystring: { timeout: '60s' } });
  });

  it('sends a generated id for a create without one, and names it if the outcome is unknown', async () => {
    runRequest.mockRejectedValue(new OpenSearchError(OpenSearchOutcome.Timeout, 'timed out'));

    const result = await call({ ...DELETE_ONE, documents: [{ action: 'create', document: {} }] });

    const sent = (await sentToSdk()) as { bulkBody: [{ create: { _id: string } }] };
    const id = sent.bulkBody[0].create._id;
    expect(id).toMatch(UUID);
    expect(text(result)).toContain(id);
  });

  it('reports the items that failed beside those that succeeded', async () => {
    runRequest.mockResolvedValue({
      errors: true,
      items: [
        { index: { _id: 'a', status: 201, result: 'created' } },
        {
          create: {
            _id: 'b',
            status: 409,
            error: { type: 'version_conflict_engine_exception', reason: 'document already exists' },
          },
        },
        { delete: { _id: 'c', status: 404, result: 'not_found' } },
      ],
    });

    const result = await call();

    expect(result.isError).toBeUndefined();
    expect(payload(result)).toEqual({
      succeeded: 1,
      failed: 2,
      createdIds: ['a'],
      failures: [
        { id: 'b', action: 'create', status: 409, reason: 'document already exists' },
        { id: 'c', action: 'delete', status: 404, reason: 'not_found' },
      ],
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['create_index', { acknowledged: true, shards_acknowledged: false }],
    ['put_mapping', { acknowledged: true }],
  ])('returns the acknowledgement of %s', async (operation, body) => {
    runRequest.mockResolvedValue({ ...body, extra: 'ignored' });

    const result = await call({
      operation,
      index: 'a',
      ...(operation === 'put_mapping' ? { properties: {} } : {}),
    });

    expect(payload(result)).toEqual(body);
  });

  it.each<[string, McpPolicyResult]>([
    ['read-only', { status: PolicyRead.Known, policies: [{ ...WRITABLE, mcp_read_only: true }] }],
    ['disabled', { status: PolicyRead.Known, policies: [{ ...WRITABLE, mcp_enabled: false }] }],
    ['unknown', { status: PolicyRead.Failed, policies: undefined }],
  ])('sends nothing when the policy is %s', async (_name, policy) => {
    const result = await call(DELETE_ONE, { policy });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('the write was not sent');
    expect(runRequest).not.toHaveBeenCalled();
  });

  it.each<[string, Options, RegExp]>([
    [
      'another service type',
      { api: { service: { ...SERVICE, service_type: 'pg' } } },
      /not an Aiven for OpenSearch service/,
    ],
    [
      'a private service from the hosted server',
      { api: { service: { ...SERVICE, project_vpc_id: 'vpc' } }, transport: 'http' },
      /private network/,
    ],
  ])('sends nothing to %s', async (_name, options, message) => {
    const result = await call(DELETE_ONE, options);

    expect(text(result)).toMatch(message);
    expect(runRequest).not.toHaveBeenCalled();
  });

  it.each([
    OpenSearchOutcome.AuthFailed,
    OpenSearchOutcome.AccessDenied,
    OpenSearchOutcome.RequestRejected,
    OpenSearchOutcome.TlsFailed,
  ])('gives only the client message on %s', async (outcome) => {
    runRequest.mockRejectedValue(new OpenSearchError(outcome, 'refused: mapping'));

    const result = await call();

    expect(result.isError).toBe(true);
    expect(text(result).startsWith('refused: mapping\nRequest ID')).toBe(true);
  });

  it.each([OpenSearchOutcome.Timeout, OpenSearchOutcome.ServerError, OpenSearchOutcome.TooLarge])(
    'reports %s as an unknown outcome without retrying',
    async (outcome) => {
      runRequest.mockRejectedValue(new OpenSearchError(outcome, 'it broke'));

      const result = await call();

      expect(runRequest).toHaveBeenCalledTimes(1);
      expect(text(result)).toContain('outcome of the write is unknown');
      expect(text(result)).toContain('it broke');
      expect(text(result)).toContain('Do not repeat it before checking');
      expect(text(result)).toContain(
        'search on index "products", size 1 and query {"ids":{"values":["1"]}}'
      );
    }
  );

  it('leaves the host out when the connection fails', async () => {
    runRequest.mockRejectedValue(
      new OpenSearchError(OpenSearchOutcome.ConnectFailed, `connect ECONNREFUSED ${HOST}`)
    );

    const result = await call();

    expect(text(result)).toContain('outcome of the write is unknown');
    expect(text(result)).not.toContain(HOST);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['write_documents', DELETE_ONE, 'search on index'],
    ['create_index', { operation: 'create_index', index: 'a' }, 'get_mapping on index "a"'],
    ['put_mapping', { operation: 'put_mapping', index: 'a', properties: {} }, 'get_mapping'],
  ])(
    'reports an unreadable %s response as an unknown outcome',
    async (_name, request, howToCheck) => {
      runRequest.mockResolvedValue('<html>');

      const result = await call(request);

      expect(result.isError).toBe(true);
      expect(text(result)).toContain('outcome of the write is unknown');
      expect(text(result)).toContain(howToCheck);
    }
  );
});
