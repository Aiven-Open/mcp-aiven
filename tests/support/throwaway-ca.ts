/* eslint-disable security/detect-non-literal-fs-filename -- every path is inside a fresh mkdtemp directory */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface ThrowawayCertificates {
  /** Directory holding ca.pem, server.pem and server-key.pem */
  dir: string;
  caCert: string;
  serverCert: string;
  serverKey: string;
  cleanup: () => void;
}

/**
 * Generates a throwaway CA and a server certificate for localhost / 127.0.0.1 with the
 * openssl CLI. Returns undefined with a reason when openssl is not usable, so tests can
 * skip instead of failing.
 */
export function createThrowawayCertificates():
  | { certificates: ThrowawayCertificates }
  | { skipReason: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'ch-certs-'));
  const file = (name: string): string => path.join(dir, name);
  const openssl = (...args: string[]): void => {
    execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  };

  try {
    openssl(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=Throwaway Test CA',
      '-keyout',
      file('ca-key.pem'),
      '-out',
      file('ca.pem')
    );
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-keyout',
      file('server-key.pem'),
      '-out',
      file('server.csr')
    );
    writeFileSync(
      file('server.ext'),
      'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n'
    );
    openssl(
      'x509',
      '-req',
      '-in',
      file('server.csr'),
      '-CA',
      file('ca.pem'),
      '-CAkey',
      file('ca-key.pem'),
      '-CAcreateserial',
      '-days',
      '2',
      '-extfile',
      file('server.ext'),
      '-out',
      file('server.pem')
    );
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return {
      skipReason: `could not generate test certificates with openssl: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return {
    certificates: {
      dir,
      caCert: readFileSync(file('ca.pem'), 'utf8'),
      serverCert: readFileSync(file('server.pem'), 'utf8'),
      serverKey: readFileSync(file('server-key.pem'), 'utf8'),
      cleanup: (): void => {
        rmSync(dir, { recursive: true, force: true });
      },
    },
  };
}

const CERT_DIR_ENV = 'MCP_TEST_CERT_DIR';
const SKIP_REASON_ENV = 'MCP_TEST_CERT_SKIP_REASON';

/**
 * Vitest globalSetup: generates one throwaway CA for the whole run and adds it to Node's
 * trust store through NODE_EXTRA_CA_CERTS, which the test workers read when they start.
 * The client under test trusts only the system store, as in production.
 */
export default function trustThrowawayCa(): () => void {
  const generated = createThrowawayCertificates();
  if ('skipReason' in generated) {
    process.env[SKIP_REASON_ENV] = generated.skipReason;
    return (): void => undefined;
  }
  const { dir, cleanup } = generated.certificates;
  // A ClickHouse container mounts these files and runs as a non-root user.
  chmodSync(dir, 0o755);
  chmodSync(path.join(dir, 'server-key.pem'), 0o644);
  process.env[CERT_DIR_ENV] = dir;
  process.env['NODE_EXTRA_CA_CERTS'] = path.join(dir, 'ca.pem');
  return cleanup;
}

/** The certificates of the CA that the globalSetup made trusted. */
export function trustedTestCertificates():
  | { certificates: Omit<ThrowawayCertificates, 'cleanup'> }
  | { skipReason: string } {
  const dir = process.env[CERT_DIR_ENV];
  if (dir === undefined) {
    return { skipReason: process.env[SKIP_REASON_ENV] ?? 'the test CA globalSetup did not run' };
  }
  const file = (name: string): string => readFileSync(path.join(dir, name), 'utf8');
  return {
    certificates: {
      dir,
      caCert: file('ca.pem'),
      serverCert: file('server.pem'),
      serverKey: file('server-key.pem'),
    },
  };
}
