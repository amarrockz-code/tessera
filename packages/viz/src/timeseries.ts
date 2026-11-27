import { axisStyle, baseOption, firstOfType, mountChart, numberFields } from './echarts.js';
// Registers only this chart type (see echarts.ts on barrel imports).
import 'echarts/lib/chart/line';
import { tokenColor } from './theme.js';
import type { RendererFactory } from './types.js';

/** First time field is the x axis; every number field is a line. Options: area, colors[]. */
export const render: RendererFactory = (el, panel, frames, theme) =>
  mountChart(
    el,
    (fs, t) => {
      const opts = panel.options ?? {};
      const colors = (opts.colors as string[] | undefined) ?? [];
      // One colour index across all frames: Prometheus returns a frame per series.
      let index = 0;
      const series = fs.flatMap((frame) => {
        const time = firstOfType(frame, 'time');
        if (!time) return [];
        return numberFields(frame).map((f) => ({
          name: f.name,
          type: 'line',
          showSymbol: false,
          smooth: opts.smooth === true,
          areaStyle: opts.area === true ? { opacity: 0.15 } : undefined,
          lineStyle: { width: 2 },
          itemStyle: { color: tokenColor(t, colors[index], index++) },
          data: time.values.map((x, row) => [x, f.values[row]]),
        }));
      });
      return {
        ...baseOption(t),
        grid: { left: 8, right: 16, top: series.length > 1 ? 32 : 12, bottom: 8, containLabel: true },
        legend: { ...(baseOption(t).legend as object), show: series.length > 1 },
        tooltip: { ...(baseOption(t).tooltip as object), trigger: 'axis' },
        xAxis: { type: 'time', ...axisStyle(t), splitLine: { show: false } },
        yAxis: { type: 'value', ...axisStyle(t) },
        series,
      };
    },
    frames,
    theme,
  );
