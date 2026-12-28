type StatementCheck = { ok: true } | { ok: false; reason: string };

const READ_STATEMENT_KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT',
  'WITH',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'EXISTS',
]);

// After a leading "(" only a query expression is possible.
const PARENTHESISED_KEYWORDS: ReadonlySet<string> = new Set(['SELECT', 'WITH']);

const READ_REFUSAL =
  'Only read statements are allowed: SELECT, WITH, SHOW, DESCRIBE, DESC, EXPLAIN and EXISTS.';

// Write policy: a statement is allowed when its leading keywords start with one of these
// sequences. Anything not listed is refused. Each CREATE form may continue with IF NOT EXISTS.
const WRITE_ALLOWED: ReadonlyArray<readonly string[]> = [
  ['INSERT', 'INTO'],
  ['ALTER', 'TABLE'],
  ['DELETE', 'FROM'],
  ['UPDATE'],
  ['OPTIMIZE', 'TABLE'],
  ['RENAME', 'TABLE'],
  ['EXCHANGE', 'TABLES'],
  ['CREATE', 'TABLE'],
  ['CREATE', 'OR', 'REPLACE', 'TABLE'],
  ['CREATE', 'VIEW'],
  ['CREATE', 'OR', 'REPLACE', 'VIEW'],
  ['CREATE', 'MATERIALIZED', 'VIEW'],
];

// Prefixes of the allowed sequences above that are still refused: these INSERT forms write to
// an outside address.
const WRITE_REFUSED: ReadonlyArray<readonly string[]> = [
  ['INSERT', 'INTO', 'FUNCTION'],
  ['INSERT', 'INTO', 'TABLE', 'FUNCTION'],
];

const WRITE_KEYWORD_COUNT = Math.max(
  ...[...WRITE_ALLOWED, ...WRITE_REFUSED].map((sequence) => sequence.length)
);

const WRITE_USE_READ_TOOL = 'This is a read statement. Use aiven_clickhouse_read instead.';

const WRITE_REFUSAL =
  'Only these write statements are allowed: INSERT INTO, ALTER TABLE, DELETE FROM, UPDATE, OPTIMIZE TABLE, RENAME TABLE, EXCHANGE TABLES, and CREATE TABLE or VIEW (including OR REPLACE and MATERIALIZED VIEW).';

export function checkReadStatement(sql: string): StatementCheck {
  const { keywords, parenthesised } = readLeadingKeywords(sql, 1);
  const keyword = keywords[0];
  const allowed = parenthesised ? PARENTHESISED_KEYWORDS : READ_STATEMENT_KEYWORDS;
  if (keyword === undefined || !allowed.has(keyword)) {
    return { ok: false, reason: READ_REFUSAL };
  }
  return { ok: true };
}

export function checkWriteStatement(sql: string): StatementCheck {
  const { keywords, parenthesised } = readLeadingKeywords(sql, WRITE_KEYWORD_COUNT);
  if (parenthesised) return { ok: false, reason: WRITE_REFUSAL };
  if (keywords[0] !== undefined && READ_STATEMENT_KEYWORDS.has(keywords[0])) {
    return { ok: false, reason: WRITE_USE_READ_TOOL };
  }
  const refused = WRITE_REFUSED.some((sequence) => startsWith(keywords, sequence));
  const allowed = WRITE_ALLOWED.some((sequence) => startsWith(keywords, sequence));
  return allowed && !refused ? { ok: true } : { ok: false, reason: WRITE_REFUSAL };
}

function startsWith(keywords: readonly string[], sequence: readonly string[]): boolean {
  return sequence.every((word, index) => keywords[index] === word);
}

interface LeadingKeywords {
  keywords: string[];
  parenthesised: boolean;
}

// Reads up to `max` leading keywords, skipping whitespace and comments before and between them.
// "(" is skipped only before the first keyword. A word glued to digits or "_" is an identifier,
// not a keyword. Anything unexpected ends the list early (fail closed).
function readLeadingKeywords(sql: string, max: number): LeadingKeywords {
  const keywords: string[] = [];
  let parenthesised = false;
  let i = 0;

  while (keywords.length < max) {
    for (;;) {
      const ch = sql[i];
      if (isWhitespace(ch)) {
        i += 1;
      } else if (ch === '(' && keywords.length === 0) {
        parenthesised = true;
        i += 1;
      } else if (sql.startsWith('--', i)) {
        const end = sql.indexOf('\n', i);
        if (end === -1) return { keywords, parenthesised };
        i = end + 1;
      } else if (sql.startsWith('/*', i)) {
        const end = sql.indexOf('*/', i + 2);
        if (end === -1) return { keywords, parenthesised };
        i = end + 2;
      } else {
        break;
      }
    }

    const start = i;
    while (isAsciiLetter(sql[i])) i += 1;
    if (i === start || isIdentifierChar(sql[i])) return { keywords, parenthesised };
    keywords.push(sql.slice(start, i).toUpperCase());
  }
  return { keywords, parenthesised };
}

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
}

function isIdentifierChar(ch: string | undefined): boolean {
  return isAsciiLetter(ch) || (ch !== undefined && ((ch >= '0' && ch <= '9') || ch === '_'));
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
}
