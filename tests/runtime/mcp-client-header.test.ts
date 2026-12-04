import { describe, it, expect } from 'vitest';
import { sanitizeMcpClient } from '../../src/mcp-client-header.js';

describe('sanitizeMcpClient', () => {
  it('returns undefined for missing or blank input', () => {
    expect(sanitizeMcpClient(undefined)).toBeUndefined();
    expect(sanitizeMcpClient('')).toBeUndefined();
    expect(sanitizeMcpClient('   ')).toBeUndefined();
  });

  it('keeps a single name token', () => {
    expect(sanitizeMcpClient('cursor-vscode')).toBe('cursor-vscode');
    expect(sanitizeMcpClient('Claude_Desktop')).toBe('Claude_Desktop');
  });

  it('keeps a single name/version token', () => {
    expect(sanitizeMcpClient('mcp-aiven/1.15.0')).toBe('mcp-aiven/1.15.0');
    expect(sanitizeMcpClient('client/2.0.0-rc1')).toBe('client/2.0.0-rc1');
    expect(sanitizeMcpClient('client/1.0.0-beta.1+build.1')).toBe('client/1.0.0-beta.1+build.1');
  });

  it('takes only the first token of a multi-token User-Agent', () => {
    expect(sanitizeMcpClient('lovable/1.0.0 Lovable MCP Client/1.0.0')).toBe('lovable/1.0.0');
    expect(sanitizeMcpClient('node/22.1.0 (darwin; arm64)')).toBe('node/22.1.0');
    expect(sanitizeMcpClient('foo/1.0 bar/2.0 baz/3.0')).toBe('foo/1.0');
  });

  it('trims surrounding whitespace before parsing', () => {
    expect(sanitizeMcpClient('  foo/1.0  ')).toBe('foo/1.0');
  });

  it('drops an invalid version but keeps the name', () => {
    expect(sanitizeMcpClient('foo/01.2 extra')).toBe('foo');
    expect(sanitizeMcpClient('foo/1.2.3.4.5.6.7.8.9')).toBe('foo');
  });

  it('keeps the leading name when the first token is not Name or Name/Version', () => {
    expect(sanitizeMcpClient('opencode/latest/1.14.2/cli')).toBe('opencode');
    expect(sanitizeMcpClient('name/v1/extra')).toBe('name');
    expect(sanitizeMcpClient('name/1.0;linux')).toBe('name');
    expect(sanitizeMcpClient('name(linux)')).toBe('name');
  });

  it('returns undefined when no valid name can be extracted', () => {
    expect(sanitizeMcpClient('@#$%')).toBeUndefined();
    expect(sanitizeMcpClient('(comment only)')).toBeUndefined();
    expect(sanitizeMcpClient('1.0.0 client')).toBeUndefined();
    expect(sanitizeMcpClient('a..b/1.0')).toBeUndefined();
    expect(sanitizeMcpClient('a..b/latest')).toBeUndefined();
    expect(sanitizeMcpClient(`${'a'.repeat(49)}/1.0`)).toBeUndefined();
    expect(sanitizeMcpClient(`${'a'.repeat(49)}/latest`)).toBeUndefined();
  });

  // The Aiven API answers HTTP 400 "Invalid MCP request header" for an
  // X-MCP-Client value outside these forms, which fails the tool call.
  it('only ever returns a value the Aiven API accepts', () => {
    const nameRe = /^[A-Za-z][A-Za-z0-9._-]{0,47}$/;
    const versionRe = /^\d[0-9A-Za-z.+-]*$/;
    const inputs = [
      'opencode/latest/1.14.2/cli',
      'claude-code/2.1.0 (cli)',
      'Bun/1.3.3',
      'Mozilla/5.0 (X11; Linux x86_64)',
      'node',
      'name/v1/extra',
      'foo/01.2 extra',
      '@#$%',
      '(comment only)',
      'a..b/1.0',
      `${'a'.repeat(60)}/1.0`,
    ];
    for (const input of inputs) {
      const result = sanitizeMcpClient(input);
      if (result === undefined) continue;
      const parts = result.split('/');
      expect(parts.length, input).toBeLessThanOrEqual(2);
      expect(parts[0], input).toMatch(nameRe);
      if (parts[1] !== undefined) expect(parts[1], input).toMatch(versionRe);
      expect(result, input).not.toContain('..');
    }
  });
});
