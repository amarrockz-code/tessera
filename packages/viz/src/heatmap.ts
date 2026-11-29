import type { DataFrame, Field } from '@tesserajs/core';
import { axisStyle, baseOption, mountChart } from './echarts.js';
// Registers only this chart type and the continuous colour scale (see echarts.ts on barrel imports).
import 'echarts/lib/chart/heatmap';
import 'echarts/lib/component/visualMapContinuous';
import { tokenColor } from './theme.js';
import type { RendererFactory } from './types.js';

export interface HeatmapCells {
  /** Column keys in order: epoch ms for a time axis, else category names. */
  xs: Array<number | string>;
  xIsTime: boolean;
  ys: string[];
  /** Rows are numeric buckets, drawn bottom-up like a histogram; text rows read top-down. */
  yNumeric: boolean;
  /** [column index, row index, value] */
  cells: Array<[number, number, number]>;
}

const num = (s: string) => (s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s));
const allNumeric = (keys: string[]) => keys.length > 0 && keys.every((k) => k.trim() !== '' && !Number.isNaN(num(k)));

/** Numeric names ("09", "0.1", "+Inf") sort as numbers; anything else keeps its first-seen order. */
function order(keys: string[]): string[] {
  return allNumeric(keys) ? [...keys].sort((a, b) => num(a) - num(b)) : keys;
}

/**
 * Two layouts:
 *   long  one frame with an x field (time or text), a y field (text) and a number value,
 *         e.g. SQL "SELECT hour, weekday, count(*)"
 *   wide  a time field and one number field per row, possibly across frames,
 *         e.g. Prometheus histogram buckets: each series is a row
 */
export function heatmapCells(frames: DataFrame[]): HeatmapCells {
  const frame = frames[0];
  const x = frame?.fields.find((f) => f.type === 'time' || f.type === 'string');
  const y = frame?.fields.find((f) => f !== x && f.type !== 'number' && f.type !== 'time');
  const value = frame?.fields.find((f) => f.type === 'number');

  const xIndex = new Map<number | string, number>();
  const yIndex = new Map<string, number>();
  const raw: Array<[number | string, string, number]> = [];

  if (x && y && value) {
    x.values.forEach((xv, i) => {
      const v = value.values[i];
      if (xv === null || typeof v !== 'number' || !Number.isFinite(v)) return;
      raw.push([xv as number | string, String(y.values[i] ?? '(none)'), v]);
    });
  } else {
    for (const f of frames) {
      const time = f.fields.find((fl) => fl.type === 'time');
      if (!time) continue;
      for (const field of f.fields.filter((fl): fl is Field => fl.type === 'number')) {
        const row = field.name || f.name || 'value';
        time.values.forEach((t, i) => {
          const v = field.values[i];
          if (typeof t === 'number' && typeof v === 'number' && Number.isFinite(v)) raw.push([t, row, v]);
        });
      }
    }
  }

  const xIsTime = raw.length > 0 && raw.every((r) => typeof r[0] === 'number') && (!x || !y || x.type === 'time');
  const seen = [...new Set(raw.map((r) => r[0]))];
  const xs = xIsTime ? (seen as number[]).sort((a, b) => a - b) : order(seen.map(String));
  const ys = order([...new Set(raw.map((r) => r[1]))]);
  xs.forEach((k, i) => xIndex.set(k, i));
  ys.forEach((k, i) => yIndex.set(k, i));
  return { xs, xIsTime, ys, yNumeric: allNumeric(ys), cells: raw.map(([xv, yv, v]) => [xIndex.get(xIsTime ? xv : String(xv))!, yIndex.get(yv)!, v]) };
}

function timeLabels(xs: number[]): string[] {
  const span = xs.length > 1 ? xs[xs.length - 1]! - xs[0]! : 0;
  const fmt = new Intl.DateTimeFormat(undefined, span >= 2 * 86_400_000
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { hour: '2-digit', minute: '2-digit' });
  return xs.map((t) => fmt.format(t));
}

/** Cells coloured by value on one hue. Options: color (token, default palette-1), unit. */
export const render: RendererFactory = (el, panel, frames, theme) =>
  mountChart(
    el,
    (fs, t, { compact }) => {
      const opts = panel.options ?? {};
      const { xs, xIsTime, ys, yNumeric, cells } = heatmapCells(fs);
      const values = cells.map((c) => c[2]);
      const min = values.length ? Math.min(...values) : 0;
      const max = values.length ? Math.max(...values) : 1;
      const color = tokenColor(t, opts.color as string | undefined);
      const unit = typeof opts.unit === 'string' ? ` ${opts.unit}` : '';
      const xLabels = xIsTime ? timeLabels(xs as number[]) : xs.map(String);
      return {
        ...baseOption(t),
        grid: { left: 8, right: 16, top: 8, bottom: compact ? 44 : 40, containLabel: true },
        tooltip: {
          ...(baseOption(t).tooltip as object),
          trigger: 'item',
          formatter: (p: { value: [number, number, number] }) => `${ys[p.value[1]]}<br>${xLabels[p.value[0]]}: <b>${p.value[2].toLocaleString()}${unit}</b>`,
        },
        xAxis: { type: 'category', data: xLabels, ...axisStyle(t), splitArea: { show: false }, splitLine: { show: false } },
        yAxis: { type: 'category', data: ys, inverse: !yNumeric, ...axisStyle(t), splitArea: { show: false }, splitLine: { show: false } },
        // One hue from faint to full, as opacity, so any CSS colour the host sets works.
        visualMap: {
          type: 'continuous',
          min,
          max: max > min ? max : min + 1,
          calculable: false,
          orient: 'horizontal',
          left: 'center',
          bottom: 0,
          itemHeight: compact ? 120 : 160,
          itemWidth: 10,
          textStyle: { color: t.textMuted },
          inRange: { color: [color], colorAlpha: [0.12, 1] },
        },
        series: [{
          type: 'heatmap',
          data: cells,
          itemStyle: { borderColor: t.panelBg, borderWidth: 1 },
          emphasis: { itemStyle: { borderColor: t.text } },
          progressive: 2000,
        }],
      };
    },
    frames,
    theme,
  );
