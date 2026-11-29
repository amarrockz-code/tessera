/** Autocomplete for the SQL query editor: tables, columns, keywords, Tessera variables and macros. */

export interface SqlTable {
  name: string;
  columns: Array<{ name: string; type: string }>;
}

export interface Suggestion {
  label: string;
  /** Text that replaces the word being typed. */
  insert: string;
  kind: 'table' | 'column' | 'keyword' | 'variable' | 'macro';
  detail?: string;
  /** Characters to move the caret back after inserting, e.g. into "()". */
  caretBack?: number;
}

export interface Completion {
  /** Start of the word being replaced; it ends at the cursor. */
  from: number;
  items: Suggestion[];
}

const KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'JOIN', 'LEFT JOIN', 'INNER JOIN',
  'ON', 'AS', 'AND', 'OR', 'NOT', 'IN', 'IS NULL', 'IS NOT NULL', 'BETWEEN', 'LIKE', 'DISTINCT', 'CASE', 'WHEN',
  'THEN', 'ELSE', 'END', 'WITH', 'UNION ALL', 'ASC', 'DESC', 'COUNT(*)', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE',
];

const MACROS: Array<[string, string, number]> = [
  ['$__timeFilter()', 'column BETWEEN the time range', 1],
  ['$__timeGroup(, $__interval)', 'bucket a time column', 14],
  ['$__timeFrom()', 'start of the time range', 0],
  ['$__timeTo()', 'end of the time range', 0],
  ['$__interval', 'bucket size in seconds', 0],
  ['$__interval_ms', 'bucket size in milliseconds', 0],
  ['$__scope', "the logged-in user's scope (e.g. tenant)", 0],
];

const TABLE_CONTEXT = /\b(from|join|update|into)\s*$/i;
const REF_RE = /\b(?:from|join)\s+([A-Za-z_][\w.]*)(?:\s+(?:as\s+)?([A-Za-z_]\w*))?/gi;
const NOT_ALIAS = new Set(['where', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'on', 'group', 'order', 'limit', 'union', 'having', 'using', 'natural', 'lateral']);

/** Tables the query names in FROM/JOIN, by alias and by name. */
function references(sql: string, tables: SqlTable[]): Map<string, SqlTable> {
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const out = new Map<string, SqlTable>();
  for (const m of sql.matchAll(REF_RE)) {
    const t = byName.get(m[1]!.toLowerCase());
    if (!t) continue;
    out.set(t.name.toLowerCase(), t);
    out.set(t.name.split('.').pop()!.toLowerCase(), t);
    const alias = m[2]?.toLowerCase();
    if (alias && !NOT_ALIAS.has(alias)) out.set(alias, t);
  }
  return out;
}

const starts = (label: string, prefix: string) => label.toLowerCase().startsWith(prefix.toLowerCase());

/**
 * What to suggest at `cursor`. With `explicit` (Ctrl+Space) an empty word lists everything that
 * fits; otherwise nothing is offered until something is typed.
 */
export function suggest(sql: string, cursor: number, tables: SqlTable[], variables: string[], explicit = false): Completion {
  const before = sql.slice(0, cursor);
  const word = /[$\w.]*$/.exec(before)![0];
  const from = cursor - word.length;
  const none = { from: cursor, items: [] };
  if (!word && !explicit) return none;
  // Inside a string or a comment, nothing.
  if ((before.match(/'/g)?.length ?? 0) % 2 === 1 || /--[^\n]*$/.test(before)) return none;

  if (word.startsWith('$')) {
    const items: Suggestion[] = [
      ...variables.map((v): Suggestion => ({ label: `$${v}`, insert: `$${v}`, kind: 'variable', detail: 'dashboard variable' })),
      ...MACROS.map(([m, detail, back]): Suggestion => ({ label: m, insert: m, kind: 'macro', detail, caretBack: back })),
    ];
    return { from, items: items.filter((s) => starts(s.label, word)) };
  }

  const refs = references(sql, tables);
  const dot = word.lastIndexOf('.');
  if (dot >= 0) {
    const qualifier = word.slice(0, dot).toLowerCase();
    const part = word.slice(dot + 1);
    const t = refs.get(qualifier) ?? tables.find((x) => x.name.toLowerCase() === qualifier);
    // "audit." with no such table: the tables in schema "audit".
    const items: Suggestion[] = t
      ? t.columns.map((c) => ({ label: c.name, insert: c.name, kind: 'column', detail: c.type }))
      : tables
          .filter((x) => x.name.toLowerCase().startsWith(`${qualifier}.`))
          .map((x) => {
            const name = x.name.slice(qualifier.length + 1);
            return { label: name, insert: name, kind: 'table' };
          });
    return { from: from + dot + 1, items: items.filter((s) => starts(s.label, part)).slice(0, 100) };
  }

  const tableItems = tables.map((t): Suggestion => ({ label: t.name, insert: t.name, kind: 'table', detail: `${t.columns.length} columns` }));
  if (TABLE_CONTEXT.test(before.slice(0, from))) return { from, items: tableItems.filter((s) => starts(s.label, word)).slice(0, 100) };

  const seen = new Set<string>();
  const columns: Suggestion[] = [];
  for (const t of new Set(refs.values())) {
    for (const c of t.columns) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      columns.push({ label: c.name, insert: c.name, kind: 'column', detail: `${t.name} · ${c.type}` });
    }
  }
  const keywords = KEYWORDS.map((k): Suggestion => ({ label: k, insert: k, kind: 'keyword' }));
  const items = [...columns, ...keywords, ...tableItems].filter((s) => starts(s.label, word) && s.label !== word);
  return { from, items: items.slice(0, 100) };
}
