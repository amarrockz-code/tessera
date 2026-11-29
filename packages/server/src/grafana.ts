import { SCHEMA_VERSION, type Dashboard, type Panel, type Target, type VariableDef } from '@tesserajs/core';

/**
 * Converts a Grafana dashboard (its JSON model, as exported or downloaded from grafana.com) into a
 * Tessera dashboard. What Tessera can't show is skipped and listed in `warnings`. Datasources are
 * left as placeholder keys, listed in `datasources`, for the caller to map onto its own with
 * `mapDatasources` before saving.
 */

/** A datasource the converted dashboard needs, by the key its panels and variables use. */
export interface DatasourceNeed {
  key: string;
  /** Tessera plugin type when known: postgres, mysql, prometheus, redis. */
  type?: string;
  /** What the source called it, for the person mapping it. */
  label: string;
}

export interface GrafanaConversion {
  dashboard: Dashboard;
  datasources: DatasourceNeed[];
  warnings: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_PANELS = 200;

/** Grafana's panel types and the Tessera panel each becomes. */
const PANEL_TYPES: Record<string, string> = {
  timeseries: 'timeseries',
  graph: 'timeseries',
  stat: 'stat',
  singlestat: 'stat',
  gauge: 'gauge',
  bargauge: 'bar',
  barchart: 'bar',
  piechart: 'pie',
  'grafana-piechart-panel': 'pie',
  table: 'table',
  'table-old': 'table',
  heatmap: 'heatmap',
};

/** Tessera panels that draw one value per series: Prometheus queries for them run as instant queries. */
const INSTANT_PANELS = new Set(['bar', 'pie', 'table']);

/** Grafana unit ids that have a plain suffix; others are dropped (Tessera shows the raw number). */
const UNITS: Record<string, string> = {
  percent: '%',
  bytes: 'B',
  decbytes: 'B',
  bits: 'b',
  Bps: 'B/s',
  binBps: 'B/s',
  bps: 'b/s',
  binbps: 'b/s',
  s: 's',
  ms: 'ms',
  µs: 'µs',
  ns: 'ns',
  pps: 'packets/s',
  ops: 'ops/s',
  reqps: 'req/s',
  rps: 'reads/s',
  wps: 'writes/s',
  iops: 'IO/s',
  eps: 'events/s',
  cps: 'counts/s',
  celsius: '°C',
  fahrenheit: '°F',
  hertz: 'Hz',
  watt: 'W',
  volt: 'V',
  amp: 'A',
  currencyUSD: '$',
  currencyEUR: '€',
};
const NO_UNIT = new Set(['short', 'none', 'locale', 'string', '']);

/** Grafana's named and default colours, by the Tessera theme token they mean. */
function colorToken(c: unknown): string | undefined {
  const v = typeof c === 'string' ? c.toLowerCase() : '';
  if (/green|#73bf69|#56a64b|#37872d|#299c46/.test(v)) return 'good';
  if (/yellow|orange|#f2cc0c|#ff9830|#fade2a|#e0b400|#ed8128/.test(v)) return 'warning';
  if (/red|#f2495c|#e02f44|#c4162a|#d44a3a/.test(v)) return 'critical';
  if (/blue|#5794f2|#3274d9/.test(v)) return 'palette-1';
  return undefined;
}

/** Tessera's plugin type for a Grafana datasource type, if it has one. */
function pluginType(t: unknown): string | undefined {
  const v = typeof t === 'string' ? t.toLowerCase() : '';
  if (v.includes('prometheus')) return 'prometheus';
  if (v.includes('postgres')) return 'postgres';
  if (v.includes('mysql')) return 'mysql';
  if (v.includes('redis')) return 'redis';
  return undefined;
}

/** A Grafana JSON model, possibly wrapped as { dashboard, meta } by Grafana's API. */
export function unwrapGrafana(input: unknown): Obj | undefined {
  if (!isObj(input)) return undefined;
  return isObj(input.dashboard) && !Array.isArray(input.variables) ? input.dashboard : input;
}

/** True for a Grafana dashboard, false for a Tessera one (or anything else). */
export function isGrafanaDashboard(input: unknown): boolean {
  const d = unwrapGrafana(input);
  if (!d || Array.isArray(d.variables)) return false;
  return isObj(d.templating) || Array.isArray(d.__inputs) || Array.isArray(d.rows) ||
    (Array.isArray(d.panels) && (typeof d.schemaVersion !== 'number' || d.schemaVersion > SCHEMA_VERSION));
}

/** Counts repeated warnings, so a dashboard with 40 text panels says so once. */
class Warnings {
  private counts = new Map<string, number>();
  add(message: string) {
    this.counts.set(message, (this.counts.get(message) ?? 0) + 1);
  }
  list(): string[] {
    return [...this.counts].map(([m, n]) => (n > 1 ? `${m} (${n} times)` : m));
  }
}

/** Strips ${...}, $ and Grafana's [[...]] from a datasource reference. */
const refName = (s: string) => s.replace(/^\$\{([^}:]+)(?::[^}]*)?\}$/, '$1').replace(/^\[\[([^\]]+)\]\]$/, '$1').replace(/^\$/, '');

/** Datasource keys must be usable as ids: letters, digits, _ and -. */
const safeKey = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'datasource';

/**
 * PromQL and SQL in Grafana use variable forms Tessera doesn't: [[var]] and ${var:format}. These
 * become $var / ${var}. The ":format" part is Grafana's; Tessera escapes by where the value goes.
 */
function plainVariables(text: string, w: Warnings): string {
  return text
    .replace(/\[\[([A-Za-z_][A-Za-z0-9_]*)(?::[A-Za-z]+)?\]\]/g, '${$1}')
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):([A-Za-z]+)\}/g, (_m, name: string, fmt: string) => {
      w.add(`Variable format ":${fmt}" dropped; Tessera escapes values by where they appear`);
      return `\${${name}}`;
    });
}

/**
 * Grafana SQL puts variables in quotes and has macros Tessera lacks. Tessera binds variables as
 * parameters, so the quotes go; $__timeGroupAlias and $__time become their plain forms.
 */
function convertSql(sql: string, dialect: 'postgres' | 'mysql', w: Warnings): string {
  const timeAlias = dialect === 'postgres' ? '"time"' : '`time`';
  let out = plainVariables(sql, w);
  out = out.replace(/'(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)'/g, '$1');
  out = out.replace(/\$__timeGroupAlias\(\s*([^,()]+?)\s*,\s*'?([^,')]+?)'?\s*(?:,[^)]*)?\)/g, (_m, col: string, iv: string) => `$__timeGroup(${col}, ${iv}) AS ${timeAlias}`);
  out = out.replace(/\$__timeGroup\(\s*([^,()]+?)\s*,\s*'?([^,')]+?)'?\s*(?:,[^)]*)?\)/g, (_m, col: string, iv: string) => `$__timeGroup(${col}, ${iv})`);
  out = out.replace(/\$__time\(\s*([^()]+?)\s*\)/g, (_m, col: string) => `${col} AS ${timeAlias}`);
  for (const macro of ['__timeEpoch', '__unixEpochFilter', '__unixEpochGroup', '__unixEpochGroupAlias', '__unixEpochFrom', '__unixEpochTo', '__timeFilterUnix', '__schema', '__table', '__column']) {
    if (out.includes(`$${macro}`)) w.add(`SQL macro $${macro} is not supported; edit those queries`);
  }
  return out;
}

/** Variable queries run without other variables' values, so matchers that use them are dropped. */
function withoutVariableMatchers(selector: string, w: Warnings): string {
  if (!/\$/.test(selector)) return selector;
  w.add('Variable filters on other variables were dropped: their lists show every value');
  return selector
    .replace(/\{([^}]*)\}/, (_m, body: string) => {
      const kept = body.split(',').map((s) => s.trim()).filter((m) => m && !/\$/.test(m));
      return kept.length ? `{${kept.join(', ')}}` : '';
    })
    .trim();
}

interface Context {
  w: Warnings;
  /** Grafana reference (name/uid/variable) → need. */
  needs: Map<string, DatasourceNeed>;
  /** Datasource variables: their name → plugin type. */
  dsVars: Map<string, string | undefined>;
  /** __inputs: name → plugin type and label. */
  inputs: Map<string, { type?: string; label: string }>;
  /** The default datasource's type, when the dashboard says (single datasource in __requires). */
  defaultType?: string;
}

/** The placeholder key for a Grafana datasource reference, registering it as a need. */
function datasourceKey(ref: unknown, ctx: Context): { key: string; type?: string } | 'mixed' | 'grafana' {
  let name: string;
  let type: string | undefined;
  if (ref === null || ref === undefined || ref === '' || ref === 'default') {
    name = 'default';
    type = ctx.defaultType;
  } else if (typeof ref === 'string') {
    if (ref === '-- Mixed --') return 'mixed';
    if (ref === '-- Grafana --' || ref === 'grafana') return 'grafana';
    name = refName(ref);
  } else if (isObj(ref)) {
    const uid = str(ref.uid) ?? '';
    if (uid === '-- Mixed --' || ref.type === 'datasource' && uid === '-- Mixed --') return 'mixed';
    if (uid === 'grafana' || ref.type === 'grafana' || uid === '-- Grafana --') return 'grafana';
    name = uid ? refName(uid) : 'default';
    type = pluginType(ref.type) ?? (uid ? undefined : ctx.defaultType);
  } else {
    name = 'default';
  }
  const input = ctx.inputs.get(name);
  const dsVar = ctx.dsVars.get(name);
  // A dashboard that requires one datasource type: references by name or uid are of that type.
  type ??= input?.type ?? dsVar ?? ctx.defaultType;
  const key = safeKey(name);
  const existing = ctx.needs.get(key);
  if (existing) {
    existing.type ??= type;
    return { key, type: existing.type };
  }
  const label = input?.label ?? (ctx.dsVars.has(name) ? `Datasource variable $${name}` : name === 'default' ? 'The default datasource' : name);
  ctx.needs.set(key, { key, ...(type && { type }), label });
  return { key, type };
}

function convertVariable(v: Obj, ctx: Context): VariableDef | undefined {
  const { w } = ctx;
  const name = str(v.name) ?? '';
  const type = str(v.type);
  if (!VAR_NAME_RE.test(name) || name.startsWith('__')) {
    w.add(`Variable "${name}" skipped: its name is not valid in Tessera`);
    return undefined;
  }
  const label = str(v.label) || undefined;
  const base = { name, ...(label && { label }) };
  const current = isObj(v.current) ? v.current.value : undefined;
  const optionValues = Array.isArray(v.options)
    ? v.options.map((o) => (isObj(o) ? str(o.value) : undefined)).filter((o): o is string => !!o && o !== '$__all')
    : [];
  const multi = v.multi === true || v.includeAll === true;
  const def = (options?: string[]) => {
    if (current === undefined || current === '$__all' || (Array.isArray(current) && current.includes('$__all'))) return {};
    const vals = (Array.isArray(current) ? current : [current]).map(String).filter((x) => !options || options.includes(x));
    if (!vals.length) return {};
    return { default: multi ? vals : vals[0]! };
  };

  if (type === 'datasource') return undefined; // a datasource choice: becomes a placeholder to map
  if (type === 'adhoc') {
    w.add(`Ad hoc filter "${name}" skipped: Tessera has no ad hoc filters`);
    return undefined;
  }
  if (type === 'custom' || type === 'interval' || type === 'constant') {
    const fromQuery = (str(v.query) ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      // "key : value" pairs: Tessera has one value per option.
      .map((s) => (s.includes(' : ') ? s.split(' : ')[1]!.trim() : s));
    // "auto" interval variables carry Grafana's own $__auto_interval_* option: Tessera has no auto step.
    const options = (type === 'constant' ? [str(v.query) ?? ''] : optionValues.length ? optionValues : fromQuery).filter((o) => !o.startsWith('$'));
    if (type === 'interval' && v.auto === true) ctx.w.add(`Variable "${name}": the "auto" interval option was dropped`);
    if (!options.length || options.some((o) => o === '')) {
      w.add(`Variable "${name}" skipped: no options`);
      return undefined;
    }
    return { ...base, type: 'custom', options, ...(multi && type !== 'constant' && { multi: true }), ...def(options) };
  }
  if (type === 'textbox') {
    const value = str(v.query) ?? (typeof current === 'string' ? current : '');
    return { ...base, type: 'textbox', valueType: 'string', ...(value && { default: value }) };
  }
  if (type === 'query') {
    const ds = datasourceKey(v.datasource, ctx);
    const text = isObj(v.query) ? str(v.query.query) ?? str(v.query.rawSql) ?? '' : str(v.query) ?? '';
    const usedRegex = /^\s*query_result\(/.test(text) && typeof v.regex === 'string' && /=\\?"\(\[\^"\]\+\)/.test(v.regex);
    if (typeof v.regex === 'string' && v.regex && !usedRegex) w.add(`Variable "${name}": its regex filter was dropped`);
    // A text box starts with the value the file was saved with.
    const savedValue = Array.isArray(current) ? current[0] : current;
    const saved = typeof savedValue === 'string' && savedValue && savedValue !== '$__all' ? { default: savedValue } : {};
    const fallback = (): VariableDef | undefined => {
      if (optionValues.length) {
        w.add(`Variable "${name}" became a fixed list of the values saved in the file`);
        return { ...base, type: 'custom', options: optionValues, ...(multi && { multi: true }), ...def(optionValues) };
      }
      w.add(`Variable "${name}" became a text box: its query can't be converted`);
      return { ...base, type: 'textbox', valueType: 'string', ...saved };
    };
    if (ds === 'mixed' || ds === 'grafana' || !text) return fallback();
    if (ds.type === 'prometheus' || (!ds.type && /^\s*(label_values|query_result|metrics|label_names)\(/.test(text))) {
      // query_result(<series>) with a regex that captures one label, e.g. /.*job="([^"]+).*/, is
      // Grafana's older spelling of label_values(<series>, job).
      const result = /^\s*query_result\((.+)\)\s*$/.exec(text);
      const captured = typeof v.regex === 'string' ? /([A-Za-z_][A-Za-z0-9_]*)=\\?"\(\[\^"\]\+\)/.exec(v.regex) : null;
      if (result && captured) {
        const match = withoutVariableMatchers(plainVariables(result[1]!.trim(), ctx.w), ctx.w);
        return { ...base, type: 'query', datasource: ds.key, query: { refId: 'options', labelValues: captured[1], ...(match && { match }) }, ...(multi && { multi: true }), ...def() };
      }
      const one = /^\s*label_values\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$/.exec(text);
      const two = /^\s*label_values\(\s*(.+)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$/.exec(text);
      const query = one ? { labelValues: one[1] } : two ? { labelValues: two[2], match: withoutVariableMatchers(plainVariables(two[1]!, ctx.w), ctx.w) } : undefined;
      if (!query) return fallback();
      if ('match' in query && !query.match) delete (query as Obj).match;
      return { ...base, type: 'query', datasource: ds.key, query: { refId: 'options', ...query }, ...(multi && { multi: true }), ...def() };
    }
    if (ds.type === 'postgres' || ds.type === 'mysql' || (!ds.type && /^\s*select\b/i.test(text))) {
      const sql = convertSql(text, ds.type === 'mysql' ? 'mysql' : 'postgres', w);
      if (/\$[A-Za-z_{]/.test(sql.replace(/\$__\w+/g, ''))) {
        w.add(`Variable "${name}" uses other variables in its query; it became a text box`);
        return { ...base, type: 'textbox', valueType: 'string', ...saved };
      }
      return { ...base, type: 'query', datasource: ds.key, query: { refId: 'options', rawSql: sql }, ...(multi && { multi: true }), ...def() };
    }
    return fallback();
  }
  w.add(`Variable "${name}" skipped: type "${type}" is not supported`);
  return undefined;
}

/** A Grafana panel's targets as Tessera targets for one datasource type, or undefined if none fit. */
function convertTargets(targets: unknown, dsType: string | undefined, panelType: string, percentUnit: boolean, ctx: Context): Target[] {
  const { w } = ctx;
  const out: Target[] = [];
  for (const t of Array.isArray(targets) ? targets : []) {
    if (!isObj(t) || t.hide === true) continue;
    const refId = str(t.refId) || String.fromCharCode(65 + out.length);
    if (dsType === 'prometheus' || (!dsType && typeof t.expr === 'string')) {
      let expr = str(t.expr);
      if (!expr) continue;
      expr = plainVariables(expr, w);
      if (percentUnit) expr = `100 * (${expr})`;
      const legend = str(t.legendFormat);
      const instant = INSTANT_PANELS.has(panelType) || (t.instant === true && t.range !== true);
      out.push({ refId, expr, ...(legend && legend !== '__auto' && { legendFormat: legend }), ...(instant && { instant: true }) });
    } else if (dsType === 'postgres' || dsType === 'mysql' || (!dsType && typeof t.rawSql === 'string')) {
      const sql = str(t.rawSql);
      if (!sql || t.rawQuery === false && !sql.trim()) {
        w.add('SQL built with Grafana\'s query builder skipped (no raw SQL in the file)');
        continue;
      }
      out.push({ refId, rawSql: convertSql(sql, dsType === 'mysql' ? 'mysql' : 'postgres', w) });
    } else {
      w.add(`Queries for datasource type "${dsType ?? 'unknown'}" skipped`);
    }
  }
  return out;
}

function convertOptions(p: Obj, type: string, ctx: Context): { options: Obj; percentUnit: boolean } {
  const defaults = isObj(p.fieldConfig) && isObj(p.fieldConfig.defaults) ? p.fieldConfig.defaults : {};
  const opts: Obj = {};
  let unitId = str(defaults.unit) ?? str(p.format) ?? '';
  // percentunit is 0..1: Prometheus queries get "100 * (...)" and show %.
  let percentUnit = false;
  if (unitId === 'percentunit') {
    percentUnit = true;
    unitId = 'percent';
  }
  if (UNITS[unitId]) opts.unit = UNITS[unitId];
  else if (!NO_UNIT.has(unitId)) ctx.w.add(`Unit "${unitId}" dropped: Tessera shows the raw number`);
  const decimals = num(defaults.decimals) ?? num(p.decimals);
  if (decimals !== undefined) opts.decimals = decimals;

  if (type === 'gauge') {
    let min = num(defaults.min);
    let max = num(defaults.max);
    if (percentUnit) {
      min = min !== undefined ? min * 100 : undefined;
      max = max !== undefined ? max * 100 : undefined;
    }
    if (min !== undefined) opts.min = min;
    if (max !== undefined) opts.max = max;
    else if (opts.unit === '%') opts.max = 100;
    const steps = isObj(defaults.thresholds) && Array.isArray(defaults.thresholds.steps) ? defaults.thresholds.steps : [];
    const thresholds = steps
      .filter((s): s is Obj => isObj(s) && typeof s.value === 'number')
      .map((s) => ({ value: (s.value as number) * (percentUnit && defaults.thresholds && (defaults.thresholds as Obj).mode !== 'percentage' ? 100 : 1), color: colorToken(s.color) }))
      .filter((s): s is { value: number; color: string } => !!s.color);
    if (thresholds.length) opts.thresholds = thresholds;
  }
  if (type === 'timeseries') {
    const custom = isObj(defaults.custom) ? defaults.custom : {};
    if ((num(custom.fillOpacity) ?? 0) > 0 || (num(p.fill) ?? 0) > 0 && p.type === 'graph') opts.area = true;
    if (custom.lineInterpolation === 'smooth') opts.smooth = true;
    delete opts.unit; // time series panels have no unit option
    delete opts.decimals;
  }
  if (type === 'bar') {
    const orientation = isObj(p.options) ? p.options.orientation : undefined;
    if (p.type === 'bargauge' ? orientation !== 'vertical' : orientation === 'horizontal') opts.horizontal = true;
    if (isObj(p.options) && (p.options.stacking === 'normal' || p.options.stacking === 'percent')) opts.stacked = true;
    delete opts.decimals;
  }
  if (type === 'pie' || type === 'table' || type === 'heatmap') {
    if (type !== 'heatmap') delete opts.unit;
    delete opts.decimals;
  }
  return { options: opts, percentUnit };
}

interface Placed {
  panel: Obj;
  /** Top of the panel's section in Grafana's layout, to keep relative positions. */
}

/**
 * Grafana rows: expanded rows are headers above the panels that follow; collapsed rows hold theirs.
 * Tessera has no rows, so every row's panels are laid out one section under the other.
 */
function flatten(d: Obj, ctx: Context): Obj[][] {
  // Old dashboards (before schemaVersion 16) use rows with spans and pixel heights.
  if (Array.isArray(d.rows)) {
    ctx.w.add('Rows were flattened: Tessera has no collapsible rows');
    return d.rows.filter(isObj).map((row) => {
      const h = Math.max(3, Math.round((Number.parseInt(String(row.height ?? '250'), 10) || 250) / 30));
      let x = 0;
      return (Array.isArray(row.panels) ? row.panels : []).filter(isObj).map((p) => {
        const w = Math.min(24, Math.max(1, Math.round((num(p.span) ?? 12) * 2)));
        if (x + w > 24) x = 0;
        const placed = { ...p, gridPos: { x, y: 0, w, h } };
        x += w;
        return placed;
      });
    });
  }
  const top = (Array.isArray(d.panels) ? d.panels : []).filter(isObj);
  const sorted = [...top].sort((a, b) => {
    const ga = isObj(a.gridPos) ? a.gridPos : {};
    const gb = isObj(b.gridPos) ? b.gridPos : {};
    return (num(ga.y) ?? 0) - (num(gb.y) ?? 0) || (num(ga.x) ?? 0) - (num(gb.x) ?? 0);
  });
  const sections: Obj[][] = [[]];
  let sawRow = false;
  for (const p of sorted) {
    if (p.type === 'row') {
      sawRow = true;
      sections.push(p.collapsed === true && Array.isArray(p.panels) ? p.panels.filter(isObj) : []);
      if (p.collapsed !== true) continue;
      sections.push([]);
      continue;
    }
    sections[sections.length - 1]!.push(p);
  }
  if (sawRow) ctx.w.add('Rows were flattened: Tessera has no collapsible rows');
  return sections.filter((s) => s.length);
}

export function fromGrafana(input: unknown): GrafanaConversion {
  const d = unwrapGrafana(input);
  if (!d) throw new Error('Not a Grafana dashboard: expected a JSON object');
  const w = new Warnings();
  const inputs = new Map<string, { type?: string; label: string }>();
  for (const i of Array.isArray(d.__inputs) ? d.__inputs : []) {
    if (isObj(i) && i.type === 'datasource' && typeof i.name === 'string') {
      inputs.set(i.name, { type: pluginType(i.pluginId), label: (str(i.label) ?? str(i.pluginName) ?? i.name).trim() || i.name });
    }
  }
  const requires = (Array.isArray(d.__requires) ? d.__requires : []).filter((r) => isObj(r) && r.type === 'datasource').map((r) => pluginType((r as Obj).id));
  const dsVars = new Map<string, string | undefined>();
  const varList = isObj(d.templating) && Array.isArray(d.templating.list) ? d.templating.list.filter(isObj) : [];
  for (const v of varList) if (v.type === 'datasource' && typeof v.name === 'string') dsVars.set(v.name, pluginType(v.query));
  const known = requires.filter(Boolean);
  const ctx: Context = { w, needs: new Map(), dsVars, inputs, defaultType: known.length === 1 ? known[0] : dsVars.size === 1 ? [...dsVars.values()][0] : undefined };

  const variables = varList.map((v) => convertVariable(v, ctx)).filter((v): v is VariableDef => !!v);

  const panels: Panel[] = [];
  let cursor = 0;
  for (const section of flatten(d, ctx)) {
    const tops = section.map((p) => (isObj(p.gridPos) ? num(p.gridPos.y) ?? 0 : 0));
    const base = Math.min(...tops);
    let bottom = cursor;
    for (const p of section) {
      const grafanaType = str(p.type) ?? '';
      const type = PANEL_TYPES[grafanaType];
      if (!type) {
        w.add(grafanaType === 'text' ? 'Text panels skipped: Tessera has no text panel' : `Panels of type "${grafanaType}" skipped`);
        continue;
      }
      if (panels.length >= MAX_PANELS) {
        w.add(`Panels after the first ${MAX_PANELS} skipped`);
        break;
      }
      let ds = datasourceKey(p.datasource, ctx);
      if (ds === 'mixed') {
        const first = (Array.isArray(p.targets) ? p.targets : []).find((t) => isObj(t) && t.hide !== true) as Obj | undefined;
        ds = datasourceKey(first?.datasource, ctx);
        if (ds !== 'mixed' && ds !== 'grafana') w.add('Panels with mixed datasources keep only the first one\'s queries');
      }
      if (ds === 'mixed' || ds === 'grafana') {
        w.add('Panels on Grafana\'s built-in datasource skipped');
        continue;
      }
      const { options, percentUnit } = convertOptions(p, type, ctx);
      const sameDs = (Array.isArray(p.targets) ? p.targets : []).filter((t) => {
        if (!isObj(t) || t.datasource === undefined || t.datasource === null) return true;
        const k = datasourceKey(t.datasource, ctx);
        return k !== 'mixed' && k !== 'grafana' && k.key === (ds as { key: string }).key;
      });
      const targets = convertTargets(sameDs, ds.type, type, percentUnit && ds.type === 'prometheus', ctx);
      if (!targets.length) {
        w.add('Panels with no queries Tessera can run skipped');
        continue;
      }
      if (type === 'heatmap' && ds.type === 'prometheus') w.add('Prometheus heatmaps need a query returning bucket, time and count columns; check them');
      if (Array.isArray(p.transformations) && p.transformations.length) w.add('Panel transformations dropped');
      if (isObj(p.fieldConfig) && Array.isArray(p.fieldConfig.overrides) && p.fieldConfig.overrides.length) w.add('Field overrides dropped');
      if (p.repeat) w.add('Repeating panels became a single panel');
      const g = isObj(p.gridPos) ? p.gridPos : {};
      const gw = Math.min(24, Math.max(1, Math.round(num(g.w) ?? 12)));
      const gx = Math.min(24 - gw, Math.max(0, Math.round(num(g.x) ?? 0)));
      const gh = Math.max(2, Math.round(num(g.h) ?? 8));
      const gy = cursor + Math.max(0, Math.round((num(g.y) ?? 0) - base));
      bottom = Math.max(bottom, gy + gh);
      panels.push({
        id: panels.length + 1,
        type,
        title: str(p.title) ?? '',
        gridPos: { x: gx, y: gy, w: gw, h: gh },
        datasource: ds.key,
        targets,
        ...(Object.keys(options).length && { options }),
      });
    }
    cursor = bottom;
  }

  const uid = typeof d.uid === 'string' && UID_RE.test(d.uid) ? d.uid : undefined;
  const time = isObj(d.time) && typeof d.time.from === 'string' && typeof d.time.to === 'string' ? { from: d.time.from, to: d.time.to } : { from: 'now-6h', to: 'now' };
  const title = (str(d.title) ?? 'Imported dashboard').slice(0, 200) || 'Imported dashboard';
  const dashboard: Dashboard = {
    uid: uid ?? slugUid(title),
    title,
    schemaVersion: SCHEMA_VERSION,
    time,
    ...(typeof d.refresh === 'string' && d.refresh && { refresh: d.refresh }),
    variables,
    panels,
    access: { viewers: [{ role: 'viewer' }] },
  };
  // Only datasources something still uses.
  const used = new Set([...panels.map((p) => p.datasource), ...variables.map((v) => (v.type === 'query' ? v.datasource : undefined))]);
  return { dashboard, datasources: [...ctx.needs.values()].filter((n) => used.has(n.key)), warnings: w.list() };
}

function slugUid(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  return slug || 'imported';
}

/** Datasource ids a Tessera dashboard's panels and query variables use. */
export function datasourcesOf(d: Dashboard): string[] {
  const ids = new Set<string>();
  for (const p of d.panels) if (p.datasource) ids.add(p.datasource);
  for (const v of d.variables) if (v.type === 'query') ids.add(v.datasource);
  return [...ids];
}

/** Replaces datasource keys with the ids they map to; keys not in the map stay as they are. */
export function mapDatasources(d: Dashboard, map: Record<string, string>): Dashboard {
  const to = (id: string | undefined) => (id !== undefined && Object.prototype.hasOwnProperty.call(map, id) ? map[id]! : id);
  return {
    ...d,
    panels: d.panels.map((p) => (p.datasource ? { ...p, datasource: to(p.datasource) } : p)),
    variables: d.variables.map((v) => (v.type === 'query' ? { ...v, datasource: to(v.datasource)! } : v)),
  };
}
