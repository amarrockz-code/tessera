import { axisStyle, baseOption, mountChart, numberFields } from './echarts.js';
// Registers only this chart type (see echarts.ts on barrel imports).
import 'echarts/lib/chart/bar';
import { tokenColor } from './theme.js';
import type { RendererFactory } from './types.js';

/** First non-number field (or first field) gives categories; number fields are bars. Options: horizontal, stacked, colors[]. */
export const render: RendererFactory = (el, panel, frames, theme) =>
  mountChart(
    el,
    (fs, t) => {
      const opts = panel.options ?? {};
      const colors = (opts.colors as string[] | undefined) ?? [];
      const frame = fs[0];
      const cat = frame?.fields.find((f) => f.type !== 'number') ?? frame?.fields[0];
      const values = numberFields(frame).filter((f) => f !== cat);
      const categories = (cat?.values ?? []).map((v) => (v === null || v === '' ? '(none)' : String(v)));
      const horizontal = opts.horizontal === true;
      const catAxis = { type: 'category', data: categories, ...axisStyle(t), splitLine: { show: false } };
      const valAxis = { type: 'value', ...axisStyle(t) };
      return {
        ...baseOption(t),
        grid: { left: 8, right: 16, top: values.length > 1 ? 32 : 12, bottom: 8, containLabel: true },
        legend: { ...(baseOption(t).legend as object), show: values.length > 1 },
        tooltip: { ...(baseOption(t).tooltip as object), trigger: 'axis', axisPointer: { type: 'shadow' } },
        xAxis: horizontal ? valAxis : catAxis,
        yAxis: horizontal ? { ...catAxis, inverse: true } : valAxis,
        series: values.map((f, i) => ({
          name: f.name,
          type: 'bar',
          stack: opts.stacked === true ? 'total' : undefined,
          barMaxWidth: 36,
          itemStyle: { color: tokenColor(t, colors[i], i), borderRadius: horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0] },
          data: f.values,
        })),
      };
    },
    frames,
    theme,
  );
