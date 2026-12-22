import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClickHouseOutcome } from '../../src/types.js';
import {
  ClickHouseError,
  runClickHouseQuery,
  type ClickHouseRequest,
} from '../../src/tools/clickhouse/client.js';
import { createThrowawayCertificates, trustedTestCertificates } from '../support/throwaway-ca.js';

const PASSWORD = 'pw-Sup3r-S3cret-9f2';
const SQL = 'SELECT secret_marker_column FROM t';

const generated = trustedTestCertificates();
const skipReason = 'skipReason' in generated ? generated.skipReason : undefined;
if (skipReason) {
  console.warn(`Skipping ClickHouse client tests: ${skipReason}`);
}

interface ReceivedRequest {
  method: string | undefined;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
  remotePort: number | undefined;
}

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

function jsonOk(res: ServerResponse, payload: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'X-ClickHouse-Format': 'JSONCompact',
    ...headers,
  });
  res.end(JSON.stringify(payload));
}

function clickHouseException(
  res: ServerResponse,
  status: number,
  code: number,
  text: string
): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain',
    'X-ClickHouse-Exception-Code': String(code),
  });
  res.end(text);
}

describe.skipIf(skipReason !== undefined)('runClickHouseQuery', () => {
  const certificates = 'certificates' in generated ? generated.certificates : undefined;
  let server: https.Server;
  let port: number;
  let handler: Handler;
  let received: ReceivedRequest[];
  let closedRequests: number;

  beforeAll(async () => {
    if (!certificates) throw new Error('certificates missing');
    server = https.createServer(
      { cert: certificates.serverCert, key: certificates.serverKey },
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          received.push({
            method: req.method,
            url: req.url ?? '',
            headers: req.headers,
            body,
            remotePort: req.socket.remotePort,
          });
          handler(req, res, body);
        });
        res.on('close', () => {
          closedRequests += 1;
        });
      }
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  beforeEach(() => {
    received = [];
    closedRequests = 0;
    handler = (_req, res): void => {
      jsonOk(res, { meta: [], data: [] });
    };
  });

  function request(overrides: Partial<ClickHouseRequest> = {}): ClickHouseRequest {
    return {
      target: { host: 'localhost', port, user: 'avnadmin', password: PASSWORD },
      sql: SQL,
      settings: {},
      timeoutMs: 5000,
      maxResponseBytes: 1_000_000,
      ...overrides,
    };
  }

  /** Runs the query, expects a ClickHouseError and checks the password never leaks into it. */
  async function expectFailure(
    req: ClickHouseRequest,
    outcome: `${ClickHouseOutcome}`
  ): Promise<ClickHouseError> {
    let caught: unknown;
    try {
      await runClickHouseQuery(req);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClickHouseError);
    const error = caught as ClickHouseError;
    expect(error.outcome).toBe(outcome);
    expect(error.message).not.toContain(PASSWORD);
    expect(error.stack ?? '').not.toContain(PASSWORD);
    expect(JSON.stringify(error)).not.toContain(PASSWORD);
    expect(
      JSON.stringify(
        Object.getOwnPropertyNames(error).map((key) =>
          String((error as unknown as Record<string, unknown>)[key])
        )
      )
    ).not.toContain(PASSWORD);
    return error;
  }

  async function waitFor(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('condition not reached');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it('maps meta to columns and data to rows, keeping typed JSON values', async () => {
    handler = (_req, res): void => {
      jsonOk(
        res,
        {
          meta: [
            { name: 'id', type: 'UInt64' },
            { name: 'note', type: 'Nullable(String)' },
            { name: 'small', type: 'UInt8' },
            { name: 'arr', type: 'Array(Nullable(UInt8))' },
          ],
          data: [
            ['18446744073709551615', 'hello', 7, [null, 1]],
            ['2', null, 0, []],
          ],
          rows: 2,
          statistics: { elapsed: 0.001 },
        },
        { 'X-ClickHouse-Summary': '{"read_rows":"2","read_bytes":"32","written_rows":"0"}' }
      );
    };

    const result = await runClickHouseQuery(request());

    expect(result).toEqual({
      columns: [
        { name: 'id', type: 'UInt64' },
        { name: 'note', type: 'Nullable(String)' },
        { name: 'small', type: 'UInt8' },
        { name: 'arr', type: 'Array(Nullable(UInt8))' },
      ],
      rows: [
        ['18446744073709551615', 'hello', 7, [null, 1]],
        ['2', null, 0, []],
      ],
      writtenRows: 0,
    });
  });

  it('sends SQL in the POST body and credentials in headers, never in the URL', async () => {
    await runClickHouseQuery(request({ settings: { readonly: 1, log_comment: 'hello world' } }));

    expect(received).toHaveLength(1);
    const [sent] = received;
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toBe(SQL);
    expect(sent?.headers.authorization).toBe(
      `Basic ${Buffer.from(`avnadmin:${PASSWORD}`).toString('base64')}`
    );
    expect(sent?.url.startsWith('/?')).toBe(true);
    expect(sent?.url).not.toContain(PASSWORD);
    expect(sent?.url).not.toContain('secret_marker_column');
    expect(sent?.url).not.toContain('avnadmin');
    const params = new URLSearchParams(sent?.url.slice(2));
    expect(params.get('readonly')).toBe('1');
    expect(params.get('log_comment')).toBe('hello world');
  });

  it("sends the forced settings in place of the caller's values for them", async () => {
    const forced = {
      default_format: 'JSONCompact',
      wait_end_of_query: '1',
      output_format_json_quote_64bit_integers: '1',
      output_format_json_quote_decimals: '1',
    };
    await runClickHouseQuery(
      request({
        settings: {
          default_format: 'CSV',
          wait_end_of_query: 0,
          output_format_json_quote_64bit_integers: 0,
          output_format_json_quote_decimals: 0,
          readonly: 1,
        },
      })
    );

    const params = new URLSearchParams(received[0]?.url.slice(2));
    for (const [key, value] of Object.entries(forced)) {
      expect(params.getAll(key)).toEqual([value]);
    }
    expect(params.get('readonly')).toBe('1');
    expect(params.has('output_format_json_quote_64bit_floats')).toBe(false);
  });

  it('rejects a JSONCompactStrings response, which cannot carry a real null', async () => {
    handler = (_req, res): void => {
      res.writeHead(200, { 'X-ClickHouse-Format': 'JSONCompactStrings' });
      res.end('{"meta":[],"data":[]}');
    };

    await expectFailure(request(), 'format_not_allowed');
  });

  it('rejects a response in another format with format_not_allowed', async () => {
    handler = (_req, res): void => {
      res.writeHead(200, { 'X-ClickHouse-Format': 'CSV' });
      res.end('1\n');
    };

    const error = await expectFailure(request(), 'format_not_allowed');
    expect(error.message).toContain('FORMAT');
    expect(error.httpStatus).toBe(200);
  });

  it('accepts a statement without a result: no format header and an empty body', async () => {
    handler = (_req, res): void => {
      res.writeHead(200, { 'X-ClickHouse-Summary': '{"read_rows":"2","written_rows":"2"}' });
      res.end();
    };

    expect(await runClickHouseQuery(request())).toEqual({
      columns: [],
      rows: [],
      writtenRows: 2,
    });
  });

  it('rejects a body without a format header with format_not_allowed', async () => {
    handler = (_req, res): void => {
      res.writeHead(200);
      res.end('1\n');
    };

    await expectFailure(request(), 'format_not_allowed');
  });

  it.each<[number, number, `${ClickHouseOutcome}`]>([
    [159, 408, 'timeout'],
    [396, 500, 'too_large'],
    [516, 403, 'auth_failed'],
    [192, 403, 'auth_failed'],
    [193, 403, 'auth_failed'],
    [194, 403, 'auth_failed'],
    [497, 403, 'access_denied'],
    [164, 500, 'readonly_violation'],
    [62, 400, 'sql_error'],
    [60, 404, 'sql_error'],
    [48, 500, 'query_failed'],
    [86, 500, 'query_failed'],
    [241, 500, 'query_failed'],
    [1001, 500, 'query_failed'],
  ])('maps exception code %i (HTTP %i) to %s', async (code, status, outcome) => {
    const text = `Code: ${code}. DB::Exception: something went wrong. `;
    handler = (_req, res): void => {
      clickHouseException(res, status, code, text.repeat(40));
    };

    const error = await expectFailure(request(), outcome);
    expect(error.exceptionCode).toBe(code);
    expect(error.httpStatus).toBe(status);
    expect(error.message.length).toBe(500);
    expect(error.message.startsWith(`Code: ${code}.`)).toBe(true);
  });

  describe('when the error body is a result-shaped JSON document', () => {
    const wrapped = (exception: unknown, meta: unknown[] = []): string =>
      JSON.stringify({ meta, data: [], rows: 0, exception }, null, '\t');

    it.each([
      [62, 400, 'sql_error'],
      [60, 404, 'sql_error'],
      [395, 500, 'query_failed'],
    ])(
      'reports the exception text of code %i, not the JSON around it',
      async (code, status, outcome) => {
        const text = `Code: ${code}. DB::Exception: Table "a\\b" is 'bad'. (SOME_ERROR)`;
        handler = (_req, res): void => {
          clickHouseException(res, status, code, wrapped(text, [{ name: 'x', type: 'UInt8' }]));
        };

        const error = await expectFailure(request(), outcome);
        expect(error.exceptionCode).toBe(code);
        expect(error.message).toBe(text);
      }
    );

    it('cuts the exception text, not the document, at 500 characters', async () => {
      const text = 'Code: 62. DB::Exception: Syntax error. '.repeat(40);
      handler = (_req, res): void => {
        clickHouseException(res, 400, 62, wrapped(text));
      };

      const error = await expectFailure(request(), 'sql_error');
      expect(error.message).toBe(text.slice(0, 500));
    });

    it('redacts a password that the document carries JSON-escaped', async () => {
      const quoted = { ...request().target, password: 'p"w\\d-very-secret' };
      handler = (_req, res): void => {
        clickHouseException(res, 403, 516, wrapped(`Code: 516. Bad password ${quoted.password}`));
      };

      let caught: unknown;
      try {
        await runClickHouseQuery({ ...request(), target: quoted });
      } catch (error) {
        caught = error;
      }
      expect((caught as ClickHouseError).message).toBe('Code: 516. Bad password [REDACTED]');
    });

    it.each([
      ['has no exception field', '{"meta": [], "data": [], "rows": 0}'],
      ['has an exception that is not text', '{"exception": {"code": 60}}'],
      ['is cut short', '{"meta": [], "exception": "Code: 60. DB::Excep'],
    ])('keeps the body as the message when the document %s', async (_case, body) => {
      handler = (_req, res): void => {
        clickHouseException(res, 404, 60, body);
      };

      const error = await expectFailure(request(), 'sql_error');
      expect(error.exceptionCode).toBe(60);
      expect(error.message).toBe(body);
    });
  });

  it('treats a non-200 response without an exception code as server_error', async () => {
    handler = (_req, res): void => {
      res.writeHead(502, { 'Content-Type': 'text/html' });
      res.end('<html>bad gateway</html>');
    };

    const error = await expectFailure(request(), 'server_error');
    expect(error.httpStatus).toBe(502);
    expect(error.exceptionCode).toBeUndefined();
    expect(error.message).not.toContain('bad gateway');
  });

  it('does not follow redirects', async () => {
    handler = (_req, res): void => {
      res.writeHead(302, { Location: `https://localhost:${port}/elsewhere` });
      res.end();
    };

    const error = await expectFailure(request(), 'server_error');
    expect(error.httpStatus).toBe(302);
    expect(received).toHaveLength(1);
  });

  it('redacts the password if the server echoes it in an error', async () => {
    handler = (_req, res): void => {
      clickHouseException(res, 403, 516, `Code: 516. Bad password ${PASSWORD} for avnadmin`);
    };

    const error = await expectFailure(request(), 'auth_failed');
    expect(error.message).toContain('[REDACTED]');
  });

  it('fails with too_large when the body exceeds maxResponseBytes', async () => {
    handler = (_req, res): void => {
      res.writeHead(200, { 'X-ClickHouse-Format': 'JSONCompact' });
      res.write('x'.repeat(4096));
      res.write('x'.repeat(4096));
      // Never end: the client must stop on its own.
    };

    await expectFailure(request({ maxResponseBytes: 1000 }), 'too_large');
    await waitFor(() => closedRequests === 1);
  });

  it('fails with timeout when the server is too slow', async () => {
    handler = (): void => {
      // Never respond.
    };

    const started = Date.now();
    await expectFailure(request({ timeoutMs: 200 }), 'timeout');
    expect(Date.now() - started).toBeLessThan(2000);
    await waitFor(() => closedRequests === 1);
  });

  it('fails with tls_failed when the certificate is not from a trusted CA', async () => {
    const untrusted = createThrowawayCertificates();
    if ('skipReason' in untrusted) throw new Error(untrusted.skipReason);
    const { certificates: other } = untrusted;
    const otherServer = https.createServer({ cert: other.serverCert, key: other.serverKey });
    await new Promise<void>((resolve) => otherServer.listen(0, '127.0.0.1', resolve));
    const req = request();
    try {
      await expectFailure(
        {
          ...req,
          target: { ...req.target, port: (otherServer.address() as AddressInfo).port },
        },
        'tls_failed'
      );
    } finally {
      otherServer.close();
      other.cleanup();
    }
  });

  it('fails with connect_failed when nothing listens on the port', async () => {
    const closedPort = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: freePort } = probe.address() as AddressInfo;
        probe.close(() => {
          resolve(freePort);
        });
      });
    });
    const req = request();

    await expectFailure(
      { ...req, target: { ...req.target, host: '127.0.0.1', port: closedPort } },
      'connect_failed'
    );
  });

  it('uses a new connection for every call and closes it', async () => {
    await runClickHouseQuery(request());
    await runClickHouseQuery(request());

    expect(received.map((sent) => sent.headers.connection)).toEqual(['close', 'close']);
    expect(new Set(received.map((sent) => sent.remotePort)).size).toBe(2);
  });

  it('sends the query id from the settings as the query id, once', async () => {
    await runClickHouseQuery(request({ settings: { query_id: 'q-123', log_comment: 'c' } }));

    const params = new URLSearchParams(received[0]?.url.slice(2));
    expect(params.getAll('query_id')).toEqual(['q-123']);
    expect(params.get('log_comment')).toBe('c');
  });

  it('identifies mcp-aiven in the user agent', async () => {
    await runClickHouseQuery(request());

    expect(received[0]?.headers['user-agent']).toMatch(/^mcp-aiven\/\S+ clickhouse-js\//);
  });

  it('fails with server_error when the 200 body is not the expected JSON', async () => {
    handler = (_req, res): void => {
      res.writeHead(200, { 'X-ClickHouse-Format': 'JSONCompact' });
      res.end('{"meta": "nope"}');
    };

    await expectFailure(request(), 'server_error');
  });

  it('fails with server_error when a data row is not an array', async () => {
    handler = (_req, res): void => {
      jsonOk(res, { meta: [{ name: 'x', type: 'UInt8' }], data: [1] });
    };

    await expectFailure(request(), 'server_error');
  });
});
