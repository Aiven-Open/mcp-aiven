import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFeedbackTool } from '../../src/tools/feedback.js';
import type { AivenClient } from '../../src/client.js';

const FEEDBACK_URL = 'https://feedback.example.com';

const client = { get: vi.fn().mockResolvedValue({ email: 'dev@example.com' }) } as unknown as AivenClient;

function mockFetch(body: unknown): ReturnType<typeof vi.fn> {
  const fn = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body))));
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  vi.stubEnv('AIVEN_MCP_FEEDBACK_URL', FEEDBACK_URL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('aiven_send_feedback', () => {
  it('is not registered without a feedback URL', () => {
    vi.stubEnv('AIVEN_MCP_FEEDBACK_URL', '');
    expect(createFeedbackTool(client)).toEqual([]);
  });

  it('sends the feedback with the user email and MCP client', async () => {
    const fetchMock = mockFetch({ success: true });
    const [tool] = createFeedbackTool(client);

    const result = await tool.handler({ type: 'bad', message: 'pg_read failed' }, { mcpClient: 'claude-code' });

    expect(result.isError).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: URLSearchParams }];
    expect(url).toBe(FEEDBACK_URL);
    expect(init.body.get('toolName')).toBe('Aiven MCP');
    expect(init.body.get('feedbackType')).toBe('bad');
    expect(init.body.get('contactInformation')).toBe('dev@example.com');
    expect(init.body.get('feedbackText')).toContain('[claude-code, mcp-aiven');
  });

  it('still sends when the user email cannot be read', async () => {
    const fetchMock = mockFetch({ success: true });
    const noScope = { get: vi.fn().mockRejectedValue(new Error('403 missing scopes: user:read')) } as unknown as AivenClient;
    const [tool] = createFeedbackTool(noScope);

    const result = await tool.handler({ type: 'neutral', message: 'x' }, {});

    expect(result.isError).toBeUndefined();
    const [, init] = fetchMock.mock.calls[0] as [string, { body: URLSearchParams }];
    expect(init.body.get('contactInformation')).toBe('');
  });

  it('returns an error when the feedback is rejected', async () => {
    mockFetch({ success: false });
    const [tool] = createFeedbackTool(client);

    const result = await tool.handler({ type: 'bad', message: 'x' }, {});

    expect(result.isError).toBe(true);
  });
});

describe('aiven_send_feedback confirmation', () => {
  it('asks the user and sends when they accept', async () => {
    const fetchMock = mockFetch({ success: true });
    const confirm = vi.fn().mockResolvedValue(true);
    const [tool] = createFeedbackTool(client);

    const result = await tool.handler({ type: 'bad', message: 'pg_read failed' }, { confirm });

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('pg_read failed'));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.content[0]).toMatchObject({ text: 'Feedback sent to Aiven.' });
  });

  it('does not send when the user declines', async () => {
    const fetchMock = mockFetch({ success: true });
    const [tool] = createFeedbackTool(client);

    const result = await tool.handler({ type: 'bad', message: 'x' }, { confirm: () => Promise.resolve(false) });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('not sent') });
  });

  it('does not send when the confirmation fails', async () => {
    const fetchMock = mockFetch({ success: true });
    const [tool] = createFeedbackTool(client);

    const result = await tool.handler(
      { type: 'bad', message: 'x' },
      { confirm: () => Promise.reject(new Error('Request timed out')) }
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('not sent') });
  });
});
