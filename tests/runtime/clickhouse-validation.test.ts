import { describe, it, expect } from 'vitest';
import { checkReadStatement, checkWriteStatement } from '../../src/tools/clickhouse/validation.js';

describe('checkReadStatement', () => {
  describe('allowed statements', () => {
    const cases: Array<[string, string]> = [
      ['SELECT', 'SELECT 1'],
      ['WITH', 'WITH x AS (SELECT 1) SELECT * FROM x'],
      ['SHOW', 'SHOW TABLES'],
      ['DESCRIBE', 'DESCRIBE TABLE t'],
      ['DESC', 'DESC t'],
      ['EXPLAIN', 'EXPLAIN SELECT 1'],
      ['EXISTS', 'EXISTS TABLE t'],
    ];

    for (const [keyword, sql] of cases) {
      it(`allows ${keyword} in upper, lower and mixed case`, () => {
        expect(checkReadStatement(sql)).toEqual({ ok: true });
        expect(checkReadStatement(sql.toLowerCase())).toEqual({ ok: true });
        const mixed =
          keyword.charAt(0) + keyword.slice(1).toLowerCase() + sql.slice(keyword.length);
        expect(checkReadStatement(mixed)).toEqual({ ok: true });
      });
    }

    it('allows leading whitespace and newlines', () => {
      expect(checkReadStatement('  \n\t\r\n SELECT 1')).toEqual({ ok: true });
    });

    it('allows a leading line comment', () => {
      expect(checkReadStatement('-- hello\nSELECT 1')).toEqual({ ok: true });
    });

    it('allows a leading block comment', () => {
      expect(checkReadStatement('/* hello */ SELECT 1')).toEqual({ ok: true });
    });

    it('allows several comments in a row, in any mix', () => {
      const sql = '-- one\n/* two */\n  -- three\n/* four\nmulti-line */ SELECT 1';
      expect(checkReadStatement(sql)).toEqual({ ok: true });
    });

    it('allows a parenthesised SELECT', () => {
      expect(checkReadStatement('(SELECT 1) UNION ALL (SELECT 2)')).toEqual({ ok: true });
      expect(checkReadStatement('  ( ( select 1 ) )')).toEqual({ ok: true });
    });

    it('allows a parenthesised WITH', () => {
      expect(checkReadStatement('(WITH x AS (SELECT 1) SELECT * FROM x)')).toEqual({ ok: true });
    });

    it('allows a comment between parentheses and the keyword', () => {
      expect(checkReadStatement('( /* c */ SELECT 1)')).toEqual({ ok: true });
    });
  });

  describe('refused statements', () => {
    const refused = [
      'INSERT INTO t VALUES (1)',
      'CREATE TABLE t (a Int8) ENGINE = Memory',
      'DROP TABLE t',
      'ALTER TABLE t DELETE WHERE 1',
      'TRUNCATE TABLE t',
      'KILL QUERY WHERE query_id = 1',
      'BACKUP TABLE t TO Disk(1)',
      'USE other_db',
      'SET max_threads = 1',
      'SET ROLE admin',
      'SYSTEM FLUSH LOGS',
      'GRANT SELECT ON t TO u',
      'OPTIMIZE TABLE t',
      'CHECK TABLE t',
      'ATTACH TABLE t',
      'DETACH TABLE t',
      'RENAME TABLE a TO b',
    ];

    for (const sql of refused) {
      it(`refuses ${sql.split(' ').slice(0, 2).join(' ')}`, () => {
        const result = checkReadStatement(sql);
        expect(result.ok).toBe(false);
        expect(checkReadStatement(sql.toLowerCase()).ok).toBe(false);
      });
    }

    it('refuses a parenthesised write', () => {
      expect(checkReadStatement('( INSERT INTO t VALUES (1))').ok).toBe(false);
    });

    it('refuses read keywords other than SELECT and WITH after a parenthesis', () => {
      expect(checkReadStatement('(SHOW TABLES)').ok).toBe(false);
      expect(checkReadStatement('(EXPLAIN SELECT 1)').ok).toBe(false);
    });

    it('refuses keyword prefixes', () => {
      expect(checkReadStatement('SELECTX 1').ok).toBe(false);
      expect(checkReadStatement('DESCRIBED t').ok).toBe(false);
      expect(checkReadStatement('SHOWS TABLES').ok).toBe(false);
    });

    it('refuses a keyword glued to digits or underscore', () => {
      expect(checkReadStatement('SELECT1').ok).toBe(false);
      expect(checkReadStatement('select_all').ok).toBe(false);
    });

    it('refuses empty and whitespace-only input', () => {
      expect(checkReadStatement('').ok).toBe(false);
      expect(checkReadStatement('   \n\t ').ok).toBe(false);
    });

    it('refuses comment-only input', () => {
      expect(checkReadStatement('-- SELECT 1').ok).toBe(false);
      expect(checkReadStatement('-- SELECT 1\n').ok).toBe(false);
      expect(checkReadStatement('/* SELECT 1 */').ok).toBe(false);
    });

    it('refuses an unterminated block comment', () => {
      expect(checkReadStatement('/* SELECT 1').ok).toBe(false);
      expect(checkReadStatement('/* never closed */ /* SELECT 1').ok).toBe(false);
    });

    it('refuses a write hidden behind a comment', () => {
      expect(checkReadStatement('/* SELECT */ DROP TABLE t').ok).toBe(false);
      expect(checkReadStatement('-- SELECT\nDROP TABLE t').ok).toBe(false);
    });

    it('refuses a first token that is not a plain keyword', () => {
      expect(checkReadStatement('1 + 1').ok).toBe(false);
      expect(checkReadStatement('"SELECT" 1').ok).toBe(false);
      expect(checkReadStatement('`SELECT` 1').ok).toBe(false);
      expect(checkReadStatement('; SELECT 1').ok).toBe(false);
    });
  });

  describe('reason', () => {
    it('names the allowed statement types and does not echo the SQL', () => {
      const sql = 'DROP TABLE secret_customer_table';
      const result = checkReadStatement(sql);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      for (const keyword of ['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'EXPLAIN', 'EXISTS']) {
        expect(result.reason).toContain(keyword);
      }
      expect(result.reason).not.toContain('secret_customer_table');
      expect(result.reason).not.toContain(sql);
    });
  });
});

describe('checkWriteStatement', () => {
  const allowed = [
    'INSERT INTO t VALUES (1)',
    'INSERT INTO TABLE t VALUES (1)',
    'INSERT INTO functions VALUES (1)',
    'INSERT INTO function_log VALUES (1)',
    'INSERT INTO db.t SELECT 1',
    'ALTER TABLE t ADD COLUMN c Int8',
    'DELETE FROM t WHERE 1',
    'UPDATE t SET a = 1 WHERE 1',
    'OPTIMIZE TABLE t',
    'RENAME TABLE a TO b',
    'EXCHANGE TABLES a AND b',
    'CREATE TABLE t (a Int8) ENGINE = Memory',
    'CREATE TABLE IF NOT EXISTS t (a Int8) ENGINE = Memory',
    'CREATE OR REPLACE TABLE t (a Int8) ENGINE = Memory',
    'CREATE VIEW v AS SELECT 1',
    'CREATE OR REPLACE VIEW v AS SELECT 1',
    'CREATE MATERIALIZED VIEW v ENGINE = Memory AS SELECT 1',
    'CREATE MATERIALIZED VIEW IF NOT EXISTS v ENGINE = Memory AS SELECT 1',
  ];

  const refused = [
    "INSERT INTO FUNCTION url('http://x', CSV, 'a Int8') VALUES (1)",
    "insert into table function s3('http://x') values (1)",
    "INSERT INTO/**/FUNCTION url('http://x') VALUES (1)",
    'INSERT t VALUES (1)',
    'INSERT',
    'ALTER USER u',
    'ALTER ROLE r',
    'ALTER QUOTA q',
    'ALTER ROW POLICY p ON t',
    'ALTER POLICY p ON t',
    'ALTER SETTINGS PROFILE p',
    'ALTER PROFILE p',
    'ALTER NAMED COLLECTION c',
    'ALTER DATABASE d',
    'ALTER DICTIONARY d',
    'RENAME DATABASE a TO b',
    'RENAME DICTIONARY a TO b',
    'EXCHANGE DICTIONARIES a AND b',
    "CREATE DICTIONARY d (a Int8) PRIMARY KEY a SOURCE(HTTP(url 'http://x' format 'CSV')) LAYOUT(FLAT()) LIFETIME(0)",
    'CREATE OR REPLACE DICTIONARY d (a Int8)',
    'CREATE FUNCTION f AS (x) -> x',
    'CREATE NAMED COLLECTION c AS a = 1',
    'CREATE DATABASE d',
    'CREATE USER u',
    'CREATE ROLE r',
    'CREATE QUOTA q',
    'CREATE ROW POLICY p ON t',
    'CREATE SETTINGS PROFILE p',
    'CREATE TEMPORARY TABLE t (a Int8)',
    'CREATE LIVE VIEW v AS SELECT 1',
    'CREATE WINDOW VIEW v AS SELECT 1',
    'CREATE INDEX i ON t (a)',
    'DROP TABLE t',
    'TRUNCATE TABLE t',
    'GRANT SELECT ON t TO u',
    'REVOKE SELECT ON t FROM u',
    'SET max_threads = 1',
    'USE other_db',
    'SYSTEM FLUSH LOGS',
    'KILL QUERY WHERE 1',
    'BACKUP TABLE t TO Disk(1)',
    'RESTORE TABLE t FROM Disk(1)',
    'ATTACH TABLE t',
    'DETACH TABLE t',
    'UNDROP TABLE t',
    'CHECK TABLE t',
    'WATCH v',
    'INSERTX INTO t VALUES (1)',
    'CREATE TABLEX t',
    'ALTER TABLES t',
    'UPDATE_x t',
    '/* INSERT INTO t */ DROP TABLE t',
    '-- INSERT INTO t\nDROP TABLE t',
    '(INSERT INTO t VALUES (1))',
    '( /* c */ UPDATE t SET a = 1)',
    '',
    '   \n\t ',
    '-- INSERT INTO t',
    '/* INSERT INTO t */',
    '/* INSERT INTO t',
    'INSERT /* never closed',
  ];

  it('allows every listed write form in upper, lower and mixed case', () => {
    for (const sql of allowed) {
      const mixed = sql.replace(
        /\b([A-Za-z])([A-Za-z]*)/g,
        (_m, a: string, b: string) => a.toLowerCase() + b.toUpperCase()
      );
      for (const variant of [sql, sql.toLowerCase(), mixed]) {
        expect(checkWriteStatement(variant), variant).toEqual({ ok: true });
      }
    }
  });

  it('allows extra whitespace, newlines and comments between keywords', () => {
    const sqls = [
      'INSERT /* x */ INTO t VALUES (1)',
      'CREATE\n-- c\nOR REPLACE TABLE t (a Int8) ENGINE = Memory',
      '  \n\t-- lead\n/* lead */ ALTER \t\n TABLE t DROP COLUMN c',
      'CREATE/**/MATERIALIZED/**/VIEW v AS SELECT 1',
      'INSERT INTO\r\n  TABLE /* c */ t VALUES (1)',
      'DELETE -- c\n FROM t WHERE 1',
    ];
    for (const sql of sqls) expect(checkWriteStatement(sql), sql).toEqual({ ok: true });
  });

  it('refuses everything else', () => {
    for (const sql of refused) {
      expect(checkWriteStatement(sql).ok, sql).toBe(false);
      expect(checkWriteStatement(sql.toLowerCase()).ok, sql.toLowerCase()).toBe(false);
    }
  });

  it('refuses INSERT INTO FUNCTION with comments and whitespace in between', () => {
    expect(checkWriteStatement('INSERT\n  INTO -- c\n TABLE /* c */ FUNCTION url(1)').ok).toBe(
      false
    );
  });

  it('refuses a leading parenthesis', () => {
    expect(checkWriteStatement('(SELECT 1)').ok).toBe(false);
    expect(checkWriteStatement('( ( INSERT INTO t VALUES (1) ) )').ok).toBe(false);
  });

  it('tells read statements to use aiven_clickhouse_read', () => {
    const reads = [
      'SELECT 1',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'SHOW TABLES',
      'DESCRIBE t',
      'DESC t',
      'EXPLAIN SELECT 1',
      'EXISTS TABLE t',
    ];
    for (const sql of reads) {
      const result = checkWriteStatement(sql);
      expect(result.ok, sql).toBe(false);
      if (!result.ok) expect(result.reason).toContain('aiven_clickhouse_read');
    }
  });

  it('gives other refusals one fixed sentence listing the allowed statements, without echoing the SQL', () => {
    const sql = 'DROP TABLE secret_customer_table';
    const result = checkWriteStatement(sql);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    for (const text of [
      'INSERT INTO',
      'ALTER TABLE',
      'DELETE FROM',
      'UPDATE',
      'OPTIMIZE TABLE',
      'RENAME TABLE',
      'EXCHANGE TABLES',
      'CREATE',
    ]) {
      expect(result.reason).toContain(text);
    }
    expect(result.reason).not.toContain('secret_customer_table');
    expect(result.reason).not.toContain(sql);
    expect(result.reason).not.toContain('aiven_clickhouse_read');
    for (const other of ['', '-- c', 'INSERT INTO FUNCTION url(1)', 'CREATE DICTIONARY d']) {
      const r = checkWriteStatement(other);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe(result.reason);
    }
  });
});
