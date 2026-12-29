import { unwrapUntrustedResponse } from './untrusted.js';

/**
 * Key names are echoed into trusted text, and some come from user-controlled data (tags,
 * user_config entries), so only plain identifiers are matched. Anything else is never printed.
 */
const KEY_LINE = /^( {2}| {4})"([A-Za-z_]\w{0,40})":/gm;

/** Most key names listed before the rest is summarized as "N more". */
const MAX_LISTED_KEYS = 10;

/**
 * Keys of pretty-printed JSON at the top level and one level below it, as `key` and
 * `parent.key`. Two levels cover wrapped responses such as `{ "service": { ... } }`.
 */
function keyPaths(json: string): string[] {
  const paths: string[] = [];
  let parent = '';
  for (const [, indent = '', key = ''] of json.matchAll(KEY_LINE)) {
    if (indent.length === 2) {
      parent = key;
      paths.push(key);
    } else if (parent) {
      paths.push(`${parent}.${key}`);
    }
  }
  return paths;
}

/**
 * Names the keys that are in the full response but not in its first `keptChars` characters.
 * Returns '' when nothing can be named (not pretty-printed JSON, nothing missing) or the
 * names do not fit in `maxChars`.
 */
export function describeTrim(text: string, keptChars: number, maxChars: number): string {
  const body = unwrapUntrustedResponse(text);
  const bodyStart = text.indexOf(body);
  const kept = new Set(keyPaths(text.slice(bodyStart, keptChars)));
  const missing = keyPaths(body).filter((path) => !kept.has(path));

  for (let listed = Math.min(missing.length, MAX_LISTED_KEYS); listed > 0; listed--) {
    const more = missing.length - listed;
    const names = missing.slice(0, listed).map((path) => `\`${path}\``);
    const report = `Not included: ${[...names, ...(more > 0 ? [`${String(more)} more`] : [])].join(', ')}. `;
    if (report.length <= maxChars) return report;
  }
  return '';
}
