import { describe, expect, it } from 'vitest';
import { validateDashboard } from '@tesserajs/core';
import { datasourcesOf, fromGrafana, isGrafanaDashboard, mapDatasources } from './grafana.js';

/** A Grafana 10-style dashboard: __inputs placeholders, rows (one collapsed), most panel and variable kinds. */
const grafana = {
  __inputs: [
    { name: 'DS_PROM', label: 'Prometheus', type: 'datasource', pluginId: 'prometheus' },
    { name: 'DS_PG', label: 'Shop DB', type: 'datasource', pluginId: 'grafana-postgresql-datasource' },
  ],
  uid: 'shop-overview',
  title: 'Shop overview',
  schemaVersion: 39,
  time: { from: 'now-24h', to: 'now' },
  refresh: '1m',
  templating: {
    list: [
      { type: 'query', name: 'job', datasource: { type: 'prometheus', uid: '${DS_PROM}' }, query: { query: 'label_values(up, job)', refId: 'A' }, multi: true, includeAll: true, current: { value: ['$__all'] } },
      { type: 'query', name: 'instance', datasource: { type: 'prometheus', uid: '${DS_PROM}' }, query: 'label_values(up{job=~"$job", env="prod"}, instance)', regex: '/.*/' },
      { type: 'query', name: 'region', datasource: { type: 'grafana-postgresql-datasource', uid: '${DS_PG}' }, query: 'SELECT DISTINCT region FROM orders', current: { value: 'north' } },
      { type: 'custom', name: 'status', query: 'Paid : paid, Open : open', multi: true, current: { value: ['paid'] } },
      { type: 'constant', name: 'env', query: 'prod' },
      { type: 'interval', name: 'step', query: '1m,5m,1h', current: { value: '5m' } },
      { type: 'textbox', name: 'search', query: 'abc' },
      { type: 'adhoc', name: 'filters' },
      { type: 'query', name: 'odd', datasource: { type: 'prometheus', uid: '${DS_PROM}' }, query: 'query_result(up)', options: [{ value: 'a' }, { value: 'b' }] },
      { type: 'query', name: 'pod', datasource: { type: 'prometheus', uid: '${DS_PROM}' }, query: 'query_result(kube_pod_info{namespace="$ns"})', regex: '/.*pod="([^"]+).*/', current: { value: 'web-1' } },
    ],
  },
  panels: [
    { type: 'stat', title: 'Up', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: { type: 'prometheus', uid: '${DS_PROM}' },
      fieldConfig: { defaults: { unit: 'short', decimals: 0 } }, targets: [{ refId: 'A', expr: 'sum(up{job=~"$job"})', instant: true }] },
    { type: 'gauge', title: 'CPU', gridPos: { x: 6, y: 0, w: 6, h: 4 }, datasource: { type: 'prometheus', uid: '${DS_PROM}' },
      fieldConfig: { defaults: { unit: 'percentunit', min: 0, max: 1, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.7 }, { color: 'red', value: 0.9 }] } }, overrides: [{ matcher: {} }] },
      targets: [{ refId: 'A', expr: 'avg(rate(cpu[[[step]]]))' }, { refId: 'B', expr: 'hidden', hide: true }] },
    { type: 'text', title: 'Notes', gridPos: { x: 12, y: 0, w: 12, h: 4 }, options: { content: 'hi' } },
    { type: 'row', title: 'Sales', collapsed: false, gridPos: { x: 0, y: 4, w: 24, h: 1 }, panels: [] },
    { type: 'timeseries', title: 'Orders', gridPos: { x: 0, y: 5, w: 16, h: 8 }, datasource: { type: 'grafana-postgresql-datasource', uid: '${DS_PG}' },
      fieldConfig: { defaults: { custom: { fillOpacity: 20 } } },
      targets: [{ refId: 'A', rawQuery: true, format: 'time_series', rawSql: "SELECT $__timeGroupAlias(created_at, '1h', 0), count(*) AS orders FROM orders WHERE $__timeFilter(created_at) AND region = '$region' AND status IN (${status:sqlstring}) GROUP BY 1 ORDER BY 1" }] },
    { type: 'piechart', title: 'By status', gridPos: { x: 16, y: 5, w: 8, h: 8 }, datasource: { type: 'prometheus', uid: '${DS_PROM}' },
      targets: [{ refId: 'A', expr: 'sum by (status) (orders_total)', legendFormat: '{{status}}' }] },
    { type: 'row', title: 'Details', collapsed: true, gridPos: { x: 0, y: 13, w: 24, h: 1 }, panels: [
      { type: 'table', title: 'Latest', gridPos: { x: 0, y: 14, w: 24, h: 6 }, datasource: { type: 'grafana-postgresql-datasource', uid: '${DS_PG}' },
        targets: [{ refId: 'A', rawSql: 'SELECT $__time(created_at), id FROM orders ORDER BY 1 DESC LIMIT 10' }] },
    ] },
    { type: 'nodeGraph', title: 'Graph', gridPos: { x: 0, y: 14, w: 12, h: 6 }, datasource: { type: 'prometheus', uid: '${DS_PROM}' }, targets: [{ refId: 'A', expr: 'up' }] },
    { type: 'timeseries', title: 'Mixed', gridPos: { x: 12, y: 14, w: 12, h: 6 }, datasource: { type: 'datasource', uid: '-- Mixed --' },
      targets: [{ refId: 'A', datasource: { type: 'prometheus', uid: '${DS_PROM}' }, expr: 'up' }, { refId: 'B', datasource: { type: 'loki', uid: 'logs' }, expr: '{app="x"}' }] },
  ],
};

describe('Grafana import', () => {
  const r = fromGrafana(grafana);

  it('tells Grafana dashboards from Tessera ones', () => {
    expect(isGrafanaDashboard(grafana)).toBe(true);
    expect(isGrafanaDashboard({ dashboard: grafana, meta: {} })).toBe(true);
    expect(isGrafanaDashboard(r.dashboard)).toBe(false);
    expect(isGrafanaDashboard('x')).toBe(false);
  });

  it('produces a dashboard that passes Tessera\'s checks, keeping uid, title, time and refresh', () => {
    expect(validateDashboard(r.dashboard)).toBeTruthy();
    expect(r.dashboard).toMatchObject({ uid: 'shop-overview', title: 'Shop overview', time: { from: 'now-24h', to: 'now' }, refresh: '1m', access: { viewers: [{ role: 'viewer' }] } });
  });

  it('lists the datasources to map, named as the file names them', () => {
    expect(r.datasources).toEqual([
      { key: 'DS_PROM', type: 'prometheus', label: 'Prometheus' },
      { key: 'DS_PG', type: 'postgres', label: 'Shop DB' },
    ]);
    const mapped = mapDatasources(r.dashboard, { DS_PROM: 'prom', DS_PG: 'shop' });
    expect(datasourcesOf(mapped).sort()).toEqual(['prom', 'shop']);
  });

  it('converts variables, dropping what Tessera can not filter on', () => {
    const v = Object.fromEntries(r.dashboard.variables.map((x) => [x.name, x]));
    expect(v.job).toEqual({ name: 'job', type: 'query', datasource: 'DS_PROM', query: { refId: 'options', labelValues: 'job', match: 'up' }, multi: true });
    expect(v.instance).toMatchObject({ type: 'query', query: { labelValues: 'instance', match: 'up{env="prod"}' } });
    expect(v.region).toEqual({ name: 'region', type: 'query', datasource: 'DS_PG', query: { refId: 'options', rawSql: 'SELECT DISTINCT region FROM orders' }, default: 'north' });
    expect(v.status).toEqual({ name: 'status', type: 'custom', options: ['paid', 'open'], multi: true, default: ['paid'] });
    expect(v.env).toEqual({ name: 'env', type: 'custom', options: ['prod'] });
    expect(v.step).toEqual({ name: 'step', type: 'custom', options: ['1m', '5m', '1h'], default: '5m' });
    expect(v.search).toEqual({ name: 'search', type: 'textbox', valueType: 'string', default: 'abc' });
    expect(v.odd).toEqual({ name: 'odd', type: 'custom', options: ['a', 'b'] });
    expect(v.filters).toBeUndefined();
    // query_result plus a label-capturing regex: label values.
    expect(v.pod).toEqual({ name: 'pod', type: 'query', datasource: 'DS_PROM', query: { refId: 'options', labelValues: 'pod', match: 'kube_pod_info' }, default: 'web-1' });
  });

  it('maps panel types, options and queries', () => {
    const p = Object.fromEntries(r.dashboard.panels.map((x) => [x.title, x]));
    expect(Object.keys(p)).toEqual(['Up', 'CPU', 'Orders', 'By status', 'Latest', 'Mixed']);
    expect(p.Up).toMatchObject({ type: 'stat', datasource: 'DS_PROM', options: { decimals: 0 }, targets: [{ refId: 'A', expr: 'sum(up{job=~"$job"})', instant: true }] });
    // percentunit (0..1): the query is scaled to %, as are min, max and thresholds; hidden queries go.
    expect(p.CPU).toMatchObject({
      type: 'gauge',
      options: { unit: '%', min: 0, max: 100, thresholds: [{ value: 70, color: 'warning' }, { value: 90, color: 'critical' }] },
      targets: [{ refId: 'A', expr: '100 * (avg(rate(cpu[${step}])))' }],
    });
    expect(p.CPU!.targets).toHaveLength(1);
    expect(p.Orders).toMatchObject({ type: 'timeseries', options: { area: true }, targets: [{
      rawSql: 'SELECT $__timeGroup(created_at, 1h) AS "time", count(*) AS orders FROM orders WHERE $__timeFilter(created_at) AND region = $region AND status IN (${status}) GROUP BY 1 ORDER BY 1',
    }] });
    // Bar, pie and table panels show one value per series: instant queries.
    expect(p['By status']).toMatchObject({ type: 'pie', targets: [{ expr: 'sum by (status) (orders_total)', legendFormat: '{{status}}', instant: true }] });
    expect(p.Latest).toMatchObject({ type: 'table', datasource: 'DS_PG', targets: [{ rawSql: 'SELECT created_at AS "time", id FROM orders ORDER BY 1 DESC LIMIT 10' }] });
    expect(p.Mixed).toMatchObject({ datasource: 'DS_PROM', targets: [{ refId: 'A', expr: 'up' }] });
    expect(p.Mixed!.targets).toHaveLength(1);
  });

  it('lays rows out one under the other, keeping positions inside each', () => {
    const g = Object.fromEntries(r.dashboard.panels.map((x) => [x.title, x.gridPos]));
    expect(g.Up).toEqual({ x: 0, y: 0, w: 6, h: 4 });
    expect(g.Orders).toEqual({ x: 0, y: 4, w: 16, h: 8 });
    expect(g['By status']).toEqual({ x: 16, y: 4, w: 8, h: 8 });
    expect(g.Latest).toEqual({ x: 0, y: 12, w: 24, h: 6 }); // the collapsed row's panel
    expect(g.Mixed!.y).toBe(18);
    expect(r.dashboard.panels.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('says what it left out, once per kind', () => {
    expect(r.warnings).toEqual(expect.arrayContaining([
      'Ad hoc filter "filters" skipped: Tessera has no ad hoc filters',
      'Variable filters on other variables were dropped: their lists show every value (2 times)',
      'Variable "instance": its regex filter was dropped',
      'Variable "odd" became a fixed list of the values saved in the file',
      'Text panels skipped: Tessera has no text panel',
      'Panels of type "nodeGraph" skipped',
      'Rows were flattened: Tessera has no collapsible rows',
      'Field overrides dropped',
      'Variable format ":sqlstring" dropped; Tessera escapes values by where they appear',
      'Panels with mixed datasources keep only the first one\'s queries',
    ]));
  });

  it('reads the old row layout (spans and pixel heights) and MySQL quoting', () => {
    const old = fromGrafana({
      title: 'Old', schemaVersion: 14,
      rows: [
        { height: '300px', panels: [
          { type: 'singlestat', title: 'A', span: 6, datasource: 'MySQL', format: 'bytes', targets: [{ refId: 'A', rawSql: 'SELECT $__time(ts), v FROM t' }] },
          { type: 'graph', title: 'B', span: 6, fill: 1, datasource: 'MySQL', targets: [{ refId: 'A', rawSql: 'SELECT 1' }] },
        ] },
        { height: 150, panels: [{ type: 'table', title: 'C', span: 12, datasource: 'MySQL', targets: [{ refId: 'A', rawSql: 'SELECT 2' }] }] },
      ],
      __requires: [{ type: 'datasource', id: 'mysql' }],
    });
    expect(validateDashboard(old.dashboard)).toBeTruthy();
    expect(old.dashboard.uid).toBe('old');
    expect(old.dashboard.panels.map((p) => [p.title, p.type, p.gridPos])).toEqual([
      ['A', 'stat', { x: 0, y: 0, w: 12, h: 10 }],
      ['B', 'timeseries', { x: 12, y: 0, w: 12, h: 10 }],
      ['C', 'table', { x: 0, y: 10, w: 24, h: 5 }],
    ]);
    expect(old.dashboard.panels[0]).toMatchObject({ options: { unit: 'B' }, targets: [{ rawSql: 'SELECT ts AS `time`, v FROM t' }] });
    expect(old.datasources).toEqual([{ key: 'MySQL', type: 'mysql', label: 'MySQL' }]);
  });

  it('turns the default datasource into one placeholder, typed from __requires', () => {
    const d = fromGrafana({
      title: 'Defaults', schemaVersion: 30, __requires: [{ type: 'datasource', id: 'prometheus' }],
      panels: [{ type: 'stat', title: 'X', gridPos: { x: 0, y: 0, w: 4, h: 3 }, targets: [{ refId: 'A', expr: 'up' }] }],
    });
    expect(d.datasources).toEqual([{ key: 'default', type: 'prometheus', label: 'The default datasource' }]);
  });

  it('refuses what is not a dashboard', () => {
    expect(() => fromGrafana(null)).toThrow('Not a Grafana dashboard');
  });
});
