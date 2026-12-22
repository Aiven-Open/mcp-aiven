import { describe, it, expect, vi } from 'vitest';
import type { AivenConfig } from '../../src/types.js';

const requestMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ data: {}, response: { status: 200 } })
);

vi.mock('openapi-fetch', () => ({
  default: (): { request: typeof requestMock } => ({ request: requestMock }),
}));

import { AivenClient } from '../../src/client.js';
import { AivenError } from '../../src/errors.js';

const baseConfig: Omit<AivenConfig, 'transport' | 'mcpAcornSecret'> = {
  token: 'tok',
  readOnly: false,
  categories: undefined,
  allowSecrets: false,
};

describe('PG Editor acorn auth', () => {
  it('requires MCP_ACORN_SECRET in http transport', async () => {
    const client = new AivenClient({ ...baseConfig, transport: 'http', mcpAcornSecret: undefined });

    await expect(
      client.post('/project/p/service/s/pg-editor/run-query', {}, { mcpAcornAuth: true, token: 'tok' })
    ).rejects.toThrow('MCP_ACORN_SECRET');

    expect(requestMock).not.toHaveBeenCalled();
  });

  it('allows pg-editor call in stdio without MCP_ACORN_SECRET', async () => {
    requestMock.mockClear();
    const client = new AivenClient({ ...baseConfig, transport: 'stdio', mcpAcornSecret: undefined });

    await client.post('/project/p/service/s/pg-editor/run-query', {}, { mcpAcornAuth: true, token: 'tok' });

    expect(requestMock).toHaveBeenCalledWith(
      'post',
      '/project/p/service/s/pg-editor/run-query',
      expect.objectContaining({
        headers: expect.not.objectContaining({
          'X-MCP-Acorn-Authorization': expect.anything(),
        }),
      })
    );
  });

  it('sends X-MCP-Acorn-Authorization when MCP_ACORN_SECRET is set', async () => {
    requestMock.mockClear();
    const client = new AivenClient({
      ...baseConfig,
      transport: 'stdio',
      mcpAcornSecret: 'acorn-secret',
    });

    await client.post('/project/p/service/s/pg-editor/run-query', {}, { mcpAcornAuth: true, token: 'tok' });

    expect(requestMock).toHaveBeenCalledWith(
      'post',
      '/project/p/service/s/pg-editor/run-query',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-MCP-Acorn-Authorization': 'acorn-secret',
        }),
      })
    );
  });
});

describe('API error responses', () => {
  it('reads the error code from the first entry of errors', async () => {
    const message =
      'Free MySQL plans are no longer available. Use the MySQL developer-1 plan instead.';
    requestMock.mockResolvedValueOnce({
      error: {
        errors: [{ error_code: 'mysql_free_tier_discontinued', message, status: 403 }],
        message,
      },
      response: { status: 403, statusText: 'Forbidden' },
    });
    const client = new AivenClient({
      ...baseConfig,
      transport: 'stdio',
      mcpAcornSecret: undefined,
    });

    const error = await client.post('/project/p/service', {}).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(AivenError);
    expect(error).toMatchObject({
      status: 403,
      errorCode: 'mysql_free_tier_discontinued',
    });
    expect((error as AivenError).message).toContain('error code mysql_free_tier_discontinued');
    expect((error as AivenError).message).not.toContain('lacks permission');
  });

  it('still reads a top-level error code', async () => {
    requestMock.mockResolvedValueOnce({
      error: { message: 'Unable to parse query', error_code: 'unable_to_parse_query' },
      response: { status: 400, statusText: 'Bad Request' },
    });
    const client = new AivenClient({
      ...baseConfig,
      transport: 'stdio',
      mcpAcornSecret: undefined,
    });

    const error = await client.post('/pg/query/optimize', {}).catch((err: unknown) => err);

    expect(error).toMatchObject({ status: 400, errorCode: 'unable_to_parse_query' });
  });
});

describe('include_secrets default', () => {
  const client = new AivenClient({ ...baseConfig, transport: 'stdio', mcpAcornSecret: undefined });

  async function queryFor(
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    query?: Record<string, string | number | boolean | undefined>
  ): Promise<unknown> {
    requestMock.mockClear();
    const opts = { token: 'tok', ...(query ? { query } : {}) };
    if (method === 'get') await client.get(path, opts);
    else if (method === 'post') await client.post(path, {}, opts);
    else if (method === 'put') await client.put(path, {}, opts);
    else await client.delete(path, opts);
    const call = requestMock.mock.calls[0] as [string, string, { params?: { query?: unknown } }];
    return call[2].params?.query;
  }

  it.each([
    '/project/p/service',
    '/project/p/service/s',
    '/project/p/service/s/user/u',
    '/project/p/integration_endpoint/e',
  ])('sends include_secrets=false on GET %s', async (path) => {
    expect(await queryFor('get', path)).toEqual({ include_secrets: false });
  });

  it('keeps other query params', async () => {
    expect(await queryFor('get', '/project/p/service', { view: 'basic' })).toEqual({
      view: 'basic',
      include_secrets: false,
    });
  });

  it('does not override an explicit include_secrets=true', async () => {
    expect(await queryFor('get', '/project/p/service/s', { include_secrets: true })).toEqual({
      include_secrets: true,
    });
  });

  it('does not override an explicit include_secrets=false', async () => {
    expect(await queryFor('get', '/project/p/service/s', { include_secrets: false })).toEqual({
      include_secrets: false,
    });
  });

  it.each([
    '/project',
    '/project/p/service/s/topic',
    '/project/p/service/s/connectors',
    '/project/p/service/s/logs',
    '/project/p/integration_endpoint_types',
    '/project/p/service/s/user',
  ])('does not add include_secrets to GET %s', async (path) => {
    expect(await queryFor('get', path)).toBeUndefined();
  });

  it('does not add include_secrets to non-GET requests', async () => {
    expect(await queryFor('put', '/project/p/service/s')).toBeUndefined();
    expect(await queryFor('delete', '/project/p/service/s')).toBeUndefined();
  });
});
