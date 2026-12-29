import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenSearchOutcome } from '../../src/types.js';
import {
  OpenSearchError,
  runOpenSearchRequest,
  type OpenSearchRequest,
} from '../../src/tools/opensearch/client.js';
import { createThrowawayCertificates, trustedTestCertificates } from '../support/throwaway-ca.js';

const PASSWORD = 'pw-Sup3r-S3cret-9f2';
const SHORT_TIMEOUT_MS = 150;
const RETRY_WINDOW_MS = 100;

const generated = trustedTestCertificates();
const skipReason = 'skipReason' in generated ? generated.skipReason : undefined;
if (skipReason) {
  console.warn(`Skipping OpenSearch client tests: ${skipReason}`);
}

interface ReceivedRequest {
  method: string | undefined;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
  remotePort: number | undefined;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const respond =
  (status: number, body: string): Handler =>
  (_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body);
  };

const respondJson = (status: number, payload: unknown): Handler =>
  respond(status, JSON.stringify(payload));

const neverRespond: Handler = () => undefined;

const startBodyAndStall: Handler = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write('{"hits":');
};

const resetConnection: Handler = (req) => {
  rawSocket(req).resetAndDestroy();
};

const resetConnectionDuringBody: Handler = (req, res) => {
  startBodyAndStall(req, res);
  setTimeout(() => {
    rawSocket(req).resetAndDestroy();
  }, 30);
};

const corruptTlsStream: Handler = (req) => {
  rawSocket(req).write('not a TLS record');
};

const sendMalformedChunk: Handler = (req) => {
  req.socket.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nnot-a-chunk-size\r\n');
};

const rawSockets = new Map<number, net.Socket>();

function rawSocket(req: IncomingMessage): net.Socket {
  const socket = rawSockets.get(req.socket.remotePort ?? 0);
  if (!socket) throw new Error('no raw socket for the request');
  return socket;
}

describe.skipIf(skipReason !== undefined)('runOpenSearchRequest', () => {
  const certificates = 'certificates' in generated ? generated.certificates : undefined;
  let server: https.Server;
  let port: number;
  let handler: Handler;
  let received: ReceivedRequest[];
  let closedResponses: number;

  beforeAll(async () => {
    if (!certificates) throw new Error('certificates missing');
    server = https.createServer(
      { cert: certificates.serverCert, key: certificates.serverKey },
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          received.push({
            method: req.method,
            url: req.url ?? '',
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            remotePort: req.socket.remotePort,
          });
          handler(req, res);
        });
        res.on('close', () => {
          closedResponses += 1;
        });
      }
    );
    server.on('connection', (socket: net.Socket) => {
      rawSockets.set(socket.remotePort ?? 0, socket);
    });
    port = await listen(server);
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
    closedResponses = 0;
    handler = respondJson(200, {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function request(overrides: Partial<OpenSearchRequest> = {}): OpenSearchRequest {
    return {
      target: { host: 'localhost', port, user: 'avnadmin', password: PASSWORD },
      send: (client, options) =>
        client.index({ index: 'books', id: '1', body: { title: 'Dune' } }, options),
      opaqueId: 'mcp-test-id',
      timeoutMs: 5000,
      maxResponseBytes: 1_000_000,
      ...overrides,
    };
  }

  function requestToPort(otherPort: number): OpenSearchRequest {
    const base = request();
    return { ...base, target: { ...base.target, port: otherPort } };
  }

  async function expectFailure(
    failing: OpenSearchRequest,
    outcome: OpenSearchOutcome
  ): Promise<OpenSearchError> {
    const error: unknown = await runOpenSearchRequest(failing).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OpenSearchError);
    const failure = error as OpenSearchError;
    expect(failure.outcome).toBe(outcome);
    expect(`${failure.stack} ${JSON.stringify(failure)}`).not.toContain(PASSWORD);
    return failure;
  }

  it('returns the parsed body', async () => {
    const payload = { hits: { total: { value: 1 }, hits: [{ _id: '1', _score: 1.5 }] } };
    handler = respondJson(200, payload);

    expect(await runOpenSearchRequest(request())).toEqual(payload);
  });

  it('sends the request with basic auth in the header and the opaque id', async () => {
    await runOpenSearchRequest(request());

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      method: 'PUT',
      url: '/books/_doc/1',
      body: '{"title":"Dune"}',
      headers: {
        authorization: `Basic ${Buffer.from(`avnadmin:${PASSWORD}`).toString('base64')}`,
        'x-opaque-id': 'mcp-test-id',
      },
    });
  });

  it('uses a new connection for every call and closes it', async () => {
    await runOpenSearchRequest(request());
    await runOpenSearchRequest(request());

    const ports = received.map((sent) => sent.remotePort ?? 0);
    expect(new Set(ports).size).toBe(2);
    await vi.waitFor(() => {
      expect(ports.every((usedPort) => rawSockets.get(usedPort)?.destroyed)).toBe(true);
    });
  });

  it('returns integers beyond 2^53 as exact strings and other numbers as numbers', async () => {
    handler = respond(
      200,
      '{"max":9223372036854775807,"min":-9223372036854775808,"list":[9007199254740993],' +
        '"safe":9007199254740991,"float":1.5,"huge":1e300,"text":"9223372036854775807"}'
    );

    const result = await runOpenSearchRequest(request());

    expect(result).toEqual({
      max: '9223372036854775807',
      min: '-9223372036854775808',
      list: ['9007199254740993'],
      safe: 9007199254740991,
      float: 1.5,
      huge: 1e300,
      text: '9223372036854775807',
    });
  });

  it('keeps __proto__ and constructor keys as plain data', async () => {
    const body =
      '{"_source":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}}';
    handler = respond(200, body);

    const result = (await runOpenSearchRequest(request())) as { _source: object };

    expect(JSON.stringify(result)).toBe(body);
    expect(Object.getPrototypeOf(result._source)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('returns a 404 without an error field as an answer', async () => {
    const payload = { _index: 'books', _id: '1', found: false };
    handler = respondJson(404, payload);

    expect(await runOpenSearchRequest(request())).toEqual(payload);
  });

  it.each([
    [400, OpenSearchOutcome.RequestRejected],
    [401, OpenSearchOutcome.AuthFailed],
    [403, OpenSearchOutcome.AccessDenied],
    [404, OpenSearchOutcome.RequestRejected],
    [409, OpenSearchOutcome.RequestRejected],
    [429, OpenSearchOutcome.RequestRejected],
    [500, OpenSearchOutcome.ServerError],
    [503, OpenSearchOutcome.ServerError],
  ])('maps HTTP %i to %s with the type and reason', async (status, outcome) => {
    handler = respondJson(status, { error: { type: 'some_exception', reason: 'because' }, status });

    const error = await expectFailure(request(), outcome);

    expect(error.message).toBe('some_exception: because');
    expect(error.httpStatus).toBe(status);
  });

  it.each([
    [302, OpenSearchOutcome.ServerError],
    [401, OpenSearchOutcome.AuthFailed],
    [404, OpenSearchOutcome.RequestRejected],
    [502, OpenSearchOutcome.ServerError],
  ])('reports only the status when HTTP %i has no JSON body', async (status, outcome) => {
    handler = respond(status, '<html>proxy page</html>');

    const error = await expectFailure(request(), outcome);

    expect(error.message).toBe(`OpenSearch returned HTTP ${status}`);
    expect(error.httpStatus).toBe(status);
  });

  it.each(['', '{"hits":', 'plain text'])(
    'fails with server_error when a 200 body is %j',
    async (body) => {
      handler = respond(200, body);

      const error = await expectFailure(request(), OpenSearchOutcome.ServerError);

      expect(error.httpStatus).toBe(200);
    }
  );

  it('prefers the reason of the root cause', async () => {
    handler = respondJson(400, {
      error: {
        type: 'search_phase_execution_exception',
        reason: 'all shards failed',
        root_cause: [{ type: 'query_shard_exception', reason: 'No mapping found for [year]' }],
      },
    });

    const error = await expectFailure(request(), OpenSearchOutcome.RequestRejected);

    expect(error.message).toBe('search_phase_execution_exception: No mapping found for [year]');
  });

  it('points to list_indices when the index does not exist', async () => {
    handler = respondJson(404, {
      error: { type: 'index_not_found_exception', reason: 'no such index [logz]' },
    });

    const error = await expectFailure(request(), OpenSearchOutcome.RequestRejected);

    expect(error.message).toBe(
      'index_not_found_exception: no such index [logz]. Call aiven_opensearch_read with list_indices to see the available indices.'
    );
  });

  it('reports an error that is a plain string', async () => {
    handler = respondJson(400, { error: 'no handler found for uri [/_insights/top_queries]' });

    const error = await expectFailure(request(), OpenSearchOutcome.RequestRejected);

    expect(error.message).toBe('no handler found for uri [/_insights/top_queries]');
  });

  it('cuts the error text at 500 characters', async () => {
    handler = respondJson(400, { error: { type: 'some_exception', reason: 'x'.repeat(1000) } });

    const error = await expectFailure(request(), OpenSearchOutcome.RequestRejected);

    expect(error.message).toHaveLength(500);
  });

  it('redacts a password echoed by the server, also across the cut', async () => {
    const reason = `${PASSWORD} ${'x'.repeat(460)} ${PASSWORD}`;
    handler = respondJson(401, { error: { type: 'some_exception', reason } });

    const error = await expectFailure(request(), OpenSearchOutcome.AuthFailed);

    expect(error.message).toContain('[REDACTED]');
    expect(error.message).not.toContain(PASSWORD.slice(0, 5));
  });

  it('fails with tls_failed when the certificate is not from a trusted CA', async () => {
    const untrusted = createThrowawayCertificates();
    if ('skipReason' in untrusted) throw new Error(untrusted.skipReason);
    const { serverCert, serverKey, cleanup } = untrusted.certificates;
    const otherServer = https.createServer({ cert: serverCert, key: serverKey });
    try {
      const otherPort = await listen(otherServer);
      const error = await expectFailure(requestToPort(otherPort), OpenSearchOutcome.TlsFailed);
      expect(error.message).not.toContain(String(otherPort));
    } finally {
      otherServer.close();
      cleanup();
    }
  });

  it('fails with connect_failed when nothing listens on the port', async () => {
    const probe = net.createServer();
    const closedPort = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));

    const error = await expectFailure(requestToPort(closedPort), OpenSearchOutcome.ConnectFailed);

    expect(error.httpStatus).toBeUndefined();
  });

  it('does not call a TLS error after the request was sent a verification failure', async () => {
    handler = corruptTlsStream;

    await expectFailure(request(), OpenSearchOutcome.ConnectFailed);

    expect(received).toHaveLength(1);
  });

  it.each<[string, Handler, OpenSearchOutcome]>([
    ['a 503', respondJson(503, {}), OpenSearchOutcome.ServerError],
    ['a dropped connection', resetConnection, OpenSearchOutcome.ConnectFailed],
    ['a timeout', neverRespond, OpenSearchOutcome.Timeout],
  ])('does not resend the request after %s', async (_case, failingHandler, outcome) => {
    handler = failingHandler;

    await expectFailure(request({ timeoutMs: SHORT_TIMEOUT_MS }), outcome);
    await delay(RETRY_WINDOW_MS);

    expect(received).toHaveLength(1);
  });

  it('enforces the deadline while the body keeps trickling in', async () => {
    handler = (req, res): void => {
      startBodyAndStall(req, res);
      const trickle = setInterval(() => res.write(' '), 20);
      res.on('close', () => {
        clearInterval(trickle);
      });
    };

    const error = await expectFailure(
      request({ timeoutMs: SHORT_TIMEOUT_MS }),
      OpenSearchOutcome.Timeout
    );

    expect(error.httpStatus).toBe(200);
    await vi.waitFor(() => {
      expect(closedResponses).toBe(1);
    });
  });

  it('stops reading a body larger than maxResponseBytes', async () => {
    handler = (_req, res): void => {
      res.writeHead(200);
      res.write('x'.repeat(4096));
    };

    const error = await expectFailure(
      request({ maxResponseBytes: 1000 }),
      OpenSearchOutcome.TooLarge
    );

    expect(error.httpStatus).toBe(200);
    await vi.waitFor(() => {
      expect(closedResponses).toBe(1);
    });
  });

  it.each<[string, Handler, Partial<OpenSearchRequest>, OpenSearchOutcome]>([
    ['size cap', startBodyAndStall, { maxResponseBytes: 1 }, OpenSearchOutcome.TooLarge],
    ['deadline', startBodyAndStall, { timeoutMs: SHORT_TIMEOUT_MS }, OpenSearchOutcome.Timeout],
    ['dropped connection', resetConnectionDuringBody, {}, OpenSearchOutcome.ConnectFailed],
    ['malformed chunk', sendMalformedChunk, {}, OpenSearchOutcome.ConnectFailed],
  ])('writes nothing to stdout on a %s', async (_case, failingHandler, overrides, outcome) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    handler = failingHandler;

    await expectFailure(request(overrides), outcome);
    await delay(20);

    expect(log).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  });
});

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
