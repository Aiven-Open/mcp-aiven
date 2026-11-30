import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AivenClient } from '../../src/client.js';
import type { ToolDefinition } from '../../src/types.js';
import { formatPgRunQueryResult, MAX_ROWS } from '../../src/tools/pg/query.js';

function firstTextContent(
  content: Array<{ type: string; text?: string }> | undefined
): string | undefined {
  const c = content?.[0];
  return c?.type === 'text' ? c.text : undefined;
}

function parseResultPayload(text: string): unknown {
  const match = text.match(
    /<untrusted-aiven-response-[^>]+>\n([\s\S]*?)\n<\/untrusted-aiven-response-/
  );
  if (!match) throw new Error('Could not find untrusted-aiven-response boundary in output');
  return JSON.parse(match[1] ?? '');
}

const DEFAULT_PG_PARAMS = {
  database: 'defaultdb',
  schema: 'public',
  reasoning: 'test',
};

function createMockClient(opts: { postResponse?: unknown }): AivenClient {
  const postMock = vi.fn().mockResolvedValue(opts.postResponse ?? { results: [], row_count: 0 });
  return {
    get: vi.fn(),
    post: postMock,
    put: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
    request: vi.fn(),
  } as unknown as AivenClient;
}

function getTool(tools: ToolDefinition[], name: string): ToolDefinition {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} tool not found`);
  return tool;
}

describe('formatPgRunQueryResult', () => {
  it('paginates rows and builds metadata', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: i }));
    const { meta, rows: paged } = formatPgRunQueryResult(
      { rows, row_count: 50, fields: ['id'] },
      { limit: 10, offset: 20, mode: 'read-only' as never }
    );
    expect(meta.returnedRows).toBe(10);
    expect(meta.offset).toBe(20);
    expect(meta.hasMore).toBe(true);
    expect(paged[0]).toEqual({ id: 20 });
  });

  // Shape returned by pg-editor/run-query (observed live): rows as objects with keys in
  // alphabetical order, no column metadata
  const runQueryResponse = (
    results: Record<string, unknown>[],
    extra = {}
  ): Record<string, unknown> => ({
    results,
    row_count: results.length,
    truncated: false,
    truncated_cells: false,
    byte_size: 123,
    elapsed_time: 4,
    mode: 'read_only',
    ...extra,
  });
  const readOnly = { limit: 100, offset: 0, mode: 'read-only' as never };

  it('reports a complete result as not truncated', () => {
    const { meta } = formatPgRunQueryResult(runQueryResponse([{ id: 1 }]), readOnly);
    expect(meta.truncated).toBe(false);
    expect(meta.truncatedCells).toBe(false);
  });

  it('marks the result truncated when the API says so, even under the row cap', () => {
    const { meta } = formatPgRunQueryResult(
      runQueryResponse([{ id: 1 }, { id: 2 }], { truncated: true }),
      readOnly
    );
    expect(meta.truncated).toBe(true);
  });

  // Observed live: SELECT g FROM generate_series(1, 5000) g returns the first 1000 rows,
  // row_count=1000 (rows returned, not total) and truncated=true
  it('marks the result truncated when the API caps it at the row limit', () => {
    const rows = Array.from({ length: MAX_ROWS }, (_, i) => ({ g: i + 1 }));
    const { meta } = formatPgRunQueryResult(runQueryResponse(rows, { truncated: true }), readOnly);
    expect(meta.rowCount).toBe(MAX_ROWS);
    expect(meta.truncated).toBe(true);
    expect(meta.hasMore).toBe(true);
  });

  it('marks cells truncated when the API truncated them', () => {
    const { meta } = formatPgRunQueryResult(
      runQueryResponse([{ id: 1 }], { truncated_cells: true }),
      readOnly
    );
    expect(meta.truncatedCells).toBe(true);
    expect(meta.truncated).toBe(false);
  });

  it('marks cells truncated when a cell is cut locally', () => {
    const { meta, rows } = formatPgRunQueryResult(
      runQueryResponse([{ body: 'x'.repeat(5000), id: 1 }]),
      readOnly
    );
    expect(meta.truncatedCells).toBe(true);
    expect(String(rows[0]?.['body'])).toMatch(/\.\.\. \(truncated\)$/);
  });

  it('ignores truncated cells outside the requested page', () => {
    const rows = [
      { body: 'x'.repeat(5000), id: 1 },
      { body: 'short', id: 2 },
    ];
    const { meta } = formatPgRunQueryResult(runQueryResponse(rows), { ...readOnly, offset: 1 });
    expect(meta.truncatedCells).toBe(false);
  });
});

describe('aiven_pg_read', () => {
  let createPgCustomTools: (client: AivenClient) => ToolDefinition[];

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('../../src/tools/pg/index.js');
    createPgCustomTools = mod.createPgCustomTools;
  });

  it('should have correct tool metadata', () => {
    const client = createMockClient({});
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_read');

    expect(tool.definition.annotations.readOnlyHint).toBe(true);
    expect(tool.definition.description).toContain('pg-editor/run-query');
  });

  it('should reject multiple statements without calling API', async () => {
    const client = createMockClient({});
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_read');

    const result = await tool.handler({
      project: 'proj',
      service_name: 'svc',
      query: 'SELECT 1; DROP TABLE users',
      ...DEFAULT_PG_PARAMS,
    });

    expect(result.isError).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
  });

  it('should POST query, database, schema_name, expect_readonly, and mode to pg-editor/run-query', async () => {
    const postResponse = {
      results: [{ id: 1, name: 'test' }],
      row_count: 1,
      truncated: false,
      truncated_cells: false,
      byte_size: 24,
      elapsed_time: 3,
      mode: 'read_only',
    };
    const client = createMockClient({ postResponse });
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_read');

    const result = await tool.handler(
      {
        project: 'my project',
        service_name: 'my/service',
        query: 'SELECT id, name FROM users',
        database: 'defaultdb',
        schema: 'public',
        reasoning: 'test',
      },
      { token: 'tok', clientIp: '203.0.113.7' }
    );

    expect(result.isError).toBeUndefined();
    expect(client.post).toHaveBeenCalledWith(
      '/project/my%20project/service/my%2Fservice/pg-editor/run-query',
      {
        query: 'SELECT id, name FROM users',
        database: 'defaultdb',
        schema_name: 'public',
        expect_readonly: true,
        mode: 'object',
      },
      expect.objectContaining({
        toolName: 'aiven_pg_read',
        clientIp: '203.0.113.7',
        token: 'tok',
        mcpAcornAuth: true,
      })
    );

    const parsed = parseResultPayload(firstTextContent(result.content) ?? '') as {
      meta: { rowCount: number; fields: string[] };
      rows: Array<{ id: number; name: string }>;
    };
    expect(parsed.meta.rowCount).toBe(1);
    expect(parsed.rows).toEqual([{ id: 1, name: 'test' }]);
  });

  it('should reject non-SELECT queries at AST level', async () => {
    const client = createMockClient({});
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_read');

    const result = await tool.handler({
      project: 'proj',
      service_name: 'svc',
      query: 'DELETE FROM users',
      ...DEFAULT_PG_PARAMS,
    });

    expect(result.isError).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe('validateReadQuery', () => {
  let validateReadQuery: (
    query: string
  ) => Promise<{ valid: boolean; error?: string; stmtType?: string }>;

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('../../src/tools/pg/validation.js');
    validateReadQuery = mod.validateReadQuery;
  });

  it('should allow SELECT', async () => {
    const r = await validateReadQuery('SELECT * FROM users');
    expect(r.valid).toBe(true);
    expect(r.stmtType).toBe('SelectStmt');
  });

  it('should reject INSERT', async () => {
    const r = await validateReadQuery("INSERT INTO users (name) VALUES ('Alice')");
    expect(r.valid).toBe(false);
  });
});

describe('validateWriteQuery', () => {
  let validateWriteQuery: (
    query: string
  ) => Promise<{ valid: boolean; error?: string; stmtType?: string }>;

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('../../src/tools/pg/validation.js');
    validateWriteQuery = mod.validateWriteQuery;
  });

  it('should reject DROP TABLE', async () => {
    const r = await validateWriteQuery('DROP TABLE users');
    expect(r.valid).toBe(false);
    expect(r.error).toContain('DropStmt');
  });

  it('should allow INSERT', async () => {
    const r = await validateWriteQuery("INSERT INTO users (name) VALUES ('Alice')");
    expect(r.valid).toBe(true);
  });
});

describe('aiven_pg_write', () => {
  let createPgCustomTools: (client: AivenClient) => ToolDefinition[];

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('../../src/tools/pg/index.js');
    createPgCustomTools = mod.createPgCustomTools;
  });

  it('should POST write queries to pg-editor/run-query', async () => {
    const client = createMockClient({
      postResponse: { results: [], row_count: 3, command: 'INSERT' },
    });
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_write');

    const result = await tool.handler({
      project: 'proj',
      service_name: 'svc',
      query: "INSERT INTO users (name) VALUES ('Alice')",
      ...DEFAULT_PG_PARAMS,
    });

    expect(result.isError).toBeUndefined();
    expect(client.post).toHaveBeenCalledWith(
      '/project/proj/service/svc/pg-editor/run-query',
      expect.objectContaining({
        database: 'defaultdb',
        schema_name: 'public',
        expect_readonly: false,
        mode: 'object',
      }),
      expect.objectContaining({ toolName: 'aiven_pg_write', mcpAcornAuth: true })
    );

    const parsed = parseResultPayload(firstTextContent(result.content) ?? '') as {
      meta: { rowCount: number; command: string };
    };
    expect(parsed.meta.rowCount).toBe(3);
    expect(parsed.meta.command).toBe('INSERT');
  });

  it('should reject DROP TABLE before API call', async () => {
    const client = createMockClient({});
    const tools = createPgCustomTools(client);
    const tool = getTool(tools, 'aiven_pg_write');

    const result = await tool.handler({
      project: 'proj',
      service_name: 'svc',
      query: 'DROP TABLE users',
      ...DEFAULT_PG_PARAMS,
    });

    expect(result.isError).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
  });
});
