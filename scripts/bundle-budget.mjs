// First-load budgets for the element's browser build (packages/element/dist/browser).
// A dashboard loads tessera.js, then one lazy chunk per panel type it shows. This follows
// each chunk's static imports, de-duplicates shared chunks, and sums the gzipped sizes.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const dir = fileURLToPath(new URL('../packages/element/dist/browser/', import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
const gz = (f) => gzipSync(readFileSync(path.join(dir, f)), { level: 9 }).length;

/** The file plus everything it imports statically (dynamic import() is not followed). */
function closure(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = readFileSync(path.join(dir, file), 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) closure(m[1], seen);
  return seen;
}

const panel = (type) => {
  const f = files.find((x) => x.startsWith(`${type}-`));
  if (!f) throw new Error(`no chunk for panel type ${type}; run pnpm build`);
  return f;
};

// Limits in KB (gzip). ECharts' shared core is ~165 KB on its own; see progress.md.
// The viewer includes the built-in themes; the editor is a lazy chunk loaded on Edit (only
// editors pay for it): grid, panel, variables and datasource dialogs, plus core's validation.
const BUDGETS = [
  ['element, no panels', ['tessera.js'], 15.5],
  ['stat + gauge + table (no ECharts)', ['tessera.js', panel('stat'), panel('gauge'), panel('table')], 18.5],
  ['element + editor (after Edit)', ['tessera.js', panel('editor')], 40],
  ['time series', ['tessera.js', panel('timeseries')], 200],
  ['time series + bar', ['tessera.js', panel('timeseries'), panel('bar')], 210],
  ['every panel type', ['tessera.js', ...['timeseries', 'bar', 'pie', 'stat', 'table', 'gauge', 'heatmap'].map(panel)], 240],
];

let failed = false;
for (const [name, entries, limitKb] of BUDGETS) {
  const all = new Set();
  for (const e of entries) closure(e, all);
  const kb = [...all].reduce((n, f) => n + gz(f), 0) / 1000;
  const ok = kb <= limitKb;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'OVER'} ${name.padEnd(36)} ${kb.toFixed(1).padStart(6)} KB gz  (limit ${limitKb} KB)`);
}
if (failed) process.exit(1);
