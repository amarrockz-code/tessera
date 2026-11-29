import * as echarts from 'echarts/core';
// ECharts marks lib/component/* as side-effectful, so the 'echarts/components' barrel
// would pull in every component. These modules each register just one.
import 'echarts/lib/component/gridSimple';
import 'echarts/lib/component/legendScroll';
import 'echarts/lib/component/tooltip';
import { CanvasRenderer } from 'echarts/renderers';
import type { DataFrame, Field } from '@tesserajs/core';
import type { Theme } from './theme.js';
import type { PanelRenderer } from './types.js';

echarts.use([CanvasRenderer]);

export { echarts };

/** Theme-dependent defaults shared by every ECharts panel. */
export function baseOption(theme: Theme): Record<string, unknown> {
  return {
    backgroundColor: 'transparent',
    color: theme.palette,
    textStyle: { color: theme.text, fontFamily: theme.font },
    tooltip: {
      backgroundColor: theme.panelBg,
      borderColor: theme.border,
      textStyle: { color: theme.text, fontFamily: theme.font },
    },
    legend: { textStyle: { color: theme.textMuted }, top: 0, type: 'scroll', pageTextStyle: { color: theme.textMuted } },
    animationDuration: 300,
  };
}

export function axisStyle(theme: Theme) {
  return {
    axisLine: { lineStyle: { color: theme.border } },
    axisTick: { lineStyle: { color: theme.border } },
    axisLabel: { color: theme.textMuted, hideOverlap: true },
    splitLine: { lineStyle: { color: theme.grid } },
  };
}

/** Panel size class. compact: narrower than 380px, e.g. a phone or a small grid cell. */
export interface Layout {
  compact: boolean;
}

const layoutOf = (el: HTMLElement): Layout => ({ compact: el.clientWidth > 0 && el.clientWidth < 380 });

/**
 * Mounts an ECharts canvas and rebuilds its option on every update. On resize the option is
 * rebuilt only when the layout class changes, so dragging a window does not re-animate.
 */
export function mountChart(
  el: HTMLElement,
  build: (frames: DataFrame[], theme: Theme, layout: Layout) => Record<string, unknown>,
  frames: DataFrame[],
  theme: Theme,
): PanelRenderer {
  const chart = echarts.init(el, undefined, { renderer: 'canvas' });
  let state = { frames, theme, layout: layoutOf(el) };
  chart.setOption(build(frames, theme, state.layout));
  return {
    update: (f, t) => {
      state = { ...state, frames: f, theme: t };
      chart.setOption(build(f, t, state.layout), { notMerge: true });
    },
    resize: () => {
      chart.resize();
      const layout = layoutOf(el);
      if (layout.compact !== state.layout.compact) {
        state = { ...state, layout };
        chart.setOption(build(state.frames, state.theme, layout), { notMerge: true });
      }
    },
    dispose: () => chart.dispose(),
  };
}

export const firstOfType = (frame: DataFrame | undefined, ...types: Field['type'][]) =>
  frame?.fields.find((f) => types.includes(f.type));
export const numberFields = (frame: DataFrame | undefined) => frame?.fields.filter((f) => f.type === 'number') ?? [];
