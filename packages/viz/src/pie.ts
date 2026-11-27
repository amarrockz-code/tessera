import { baseOption, mountChart, numberFields } from './echarts.js';
// Registers only this chart type (see echarts.ts on barrel imports).
import 'echarts/lib/chart/pie';
import type { RendererFactory } from './types.js';

/** First non-number field gives slice names, first number field their sizes. Option: donut. */
export const render: RendererFactory = (el, panel, frames, theme) =>
  mountChart(
    el,
    (fs, t, { compact }) => {
      const frame = fs[0];
      const label = frame?.fields.find((f) => f.type !== 'number');
      const value = numberFields(frame)[0];
      const data = (value?.values ?? []).map((v, i) => ({ name: String(label?.values[i] ?? '(none)'), value: v }));
      return {
        ...baseOption(t),
        tooltip: { ...(baseOption(t).tooltip as object), trigger: 'item', formatter: '{b}: {c} ({d}%)' },
        // Values go in the legend: outside slice labels collide with it on narrow panels.
        // Narrow panels: legend under the ring instead of beside it.
        legend: {
          ...(baseOption(t).legend as object),
          ...(compact ? { orient: 'horizontal', left: 'center', top: 'auto', bottom: 0 } : { orient: 'vertical', left: 0, top: 'middle' }),
          formatter: (name: string) => `${name}  ${data.find((d) => d.name === name)?.value ?? ''}`,
        },
        series: [
          {
            type: 'pie',
            // Radius is a share of the panel's shorter side; with the centre at 62% the ring
            // stays inside the right edge even when the panel is taller than it is wide.
            radius: panel.options?.donut === false ? '62%' : ['40%', '64%'],
            center: compact ? ['50%', '45%'] : ['62%', '50%'],
            itemStyle: { borderColor: t.panelBg, borderWidth: 2 },
            label: { show: false },
            data,
          },
        ],
      };
    },
    frames,
    theme,
  );
