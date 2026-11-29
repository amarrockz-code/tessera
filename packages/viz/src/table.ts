import type { DataFrame, Field } from '@tesserajs/core';
import type { Theme } from './theme.js';
import type { RendererFactory } from './types.js';

const MAX_ROWS = 500;

function cell(f: Field, v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  if (f.type === 'time' && typeof v === 'number') {
    // Dates stay dates; timestamps (event logs) keep their time of day, in UTC.
    const iso = new Date(v).toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  }
  if (f.type === 'number' && typeof v === 'number') return v.toLocaleString();
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** Plain HTML table of the first frame, built with textContent only (no HTML from data). */
export const render: RendererFactory = (el, _panel, frames, theme) => {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'height:100%;overflow:auto';
  el.append(wrap);

  const draw = (fs: DataFrame[], t: Theme) => {
    const fields = fs[0]?.fields ?? [];
    const rows = Math.min(fields[0]?.values.length ?? 0, MAX_ROWS);
    const table = document.createElement('table');
    table.style.cssText = `width:100%;border-collapse:collapse;font-size:13px;color:${t.text}`;
    const head = table.createTHead().insertRow();
    for (const f of fields) {
      const th = document.createElement('th');
      th.textContent = f.name;
      th.style.cssText = `position:sticky;top:0;background:${t.panelBg};text-align:${f.type === 'number' ? 'right' : 'left'};padding:6px 8px;color:${t.textMuted};font-weight:600;border-bottom:1px solid ${t.border}`;
      head.append(th);
    }
    const body = table.createTBody();
    for (let r = 0; r < rows; r++) {
      const tr = body.insertRow();
      for (const f of fields) {
        const td = tr.insertCell();
        td.textContent = cell(f, f.values[r]);
        td.style.cssText = `padding:6px 8px;border-bottom:1px solid ${t.grid};text-align:${f.type === 'number' ? 'right' : 'left'};font-variant-numeric:tabular-nums`;
      }
    }
    wrap.replaceChildren(table);
  };
  draw(frames, theme);
  return { update: draw, resize: () => {}, dispose: () => wrap.remove() };
};
