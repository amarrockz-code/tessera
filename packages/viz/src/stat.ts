import type { DataFrame } from '@tesserajs/core';
import { tokenColor, type Theme } from './theme.js';
import type { RendererFactory } from './types.js';

interface StatOptions {
  unit?: string;
  color?: string;
  decimals?: number;
}

/** One big number: the last value of the first number field. Plain DOM, no ECharts. */
export const render: RendererFactory = (el, panel, frames, theme) => {
  const box = document.createElement('div');
  box.style.cssText = 'height:100%;display:flex;align-items:center;justify-content:center;gap:6px;font-variant-numeric:tabular-nums';
  const value = document.createElement('span');
  const unit = document.createElement('span');
  box.append(value, unit);
  el.append(box);

  const draw = (fs: DataFrame[], t: Theme) => {
    const opts = (panel.options ?? {}) as StatOptions;
    const field = fs[0]?.fields.find((f) => f.type === 'number');
    const raw = field?.values.at(-1);
    const n = typeof raw === 'number' ? raw : null;
    value.textContent = n === null ? '–' : n.toLocaleString(undefined, { maximumFractionDigits: opts.decimals ?? 0 });
    unit.textContent = opts.unit ?? '';
    value.style.cssText = `font-size:clamp(24px, 40cqh, 56px);font-weight:600;line-height:1;color:${opts.color ? tokenColor(t, opts.color) : t.text}`;
    unit.style.cssText = `font-size:14px;color:${t.textMuted};align-self:flex-end;margin-bottom:6px`;
  };
  draw(frames, theme);
  return { update: draw, resize: () => {}, dispose: () => box.remove() };
};
