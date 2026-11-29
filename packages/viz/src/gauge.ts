import type { DataFrame } from '@tesserajs/core';
import { tokenColor, type Theme } from './theme.js';
import type { RendererFactory } from './types.js';

interface GaugeOptions {
  min?: number;
  max?: number;
  unit?: string;
  decimals?: number;
  /** Colour token for the value arc when no threshold applies. Default palette-1. */
  color?: string;
  /** Ascending; the value takes the colour of the last threshold it reaches. */
  thresholds?: Array<{ value: number; color: string }>;
}

const SVG = 'http://www.w3.org/2000/svg';
// The arc runs clockwise from 7 o'clock to 5 o'clock (240 degrees).
const START = 150;
const SWEEP = 240;
const CX = 100;
const CY = 88;
const R = 80;

function point(deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [CX + R * Math.cos(rad), CY + R * Math.sin(rad)];
}

/** SVG path for the arc from fraction a to fraction b of the sweep (0..1). */
export function arcPath(a: number, b: number): string {
  const [x1, y1] = point(START + SWEEP * a);
  const [x2, y2] = point(START + SWEEP * b);
  const large = SWEEP * (b - a) > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/** The colour token for a value: the last threshold it reaches, else the fallback. */
export function thresholdColor(value: number, thresholds: GaugeOptions['thresholds'], fallback: string): string {
  let color = fallback;
  for (const t of [...(thresholds ?? [])].sort((a, b) => a.value - b.value)) if (value >= t.value) color = t.color;
  return color;
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** One value on an arc between min and max: the last value of the first number field. Plain SVG, no ECharts. */
export const render: RendererFactory = (host, panel, frames, theme) => {
  const svg = el('svg', { viewBox: '0 0 200 160', width: '100%', height: '100%', role: 'img' });
  svg.style.display = 'block';
  const track = el('path', { d: arcPath(0, 1), fill: 'none', 'stroke-width': 14, 'stroke-linecap': 'round' });
  const bar = el('path', { fill: 'none', 'stroke-width': 14, 'stroke-linecap': 'round' });
  const value = el('text', { x: CX, y: CY + 6, 'text-anchor': 'middle', 'font-size': 30, 'font-weight': 600 });
  const unit = el('text', { x: CX, y: CY + 28, 'text-anchor': 'middle', 'font-size': 13 });
  const minLabel = el('text', { 'text-anchor': 'middle', 'font-size': 11 });
  const maxLabel = el('text', { 'text-anchor': 'middle', 'font-size': 11 });
  const [mx, my] = point(START);
  const [Mx, My] = point(START + SWEEP);
  minLabel.setAttribute('x', String(mx));
  minLabel.setAttribute('y', String(my + 22));
  maxLabel.setAttribute('x', String(Mx));
  maxLabel.setAttribute('y', String(My + 22));
  svg.append(track, bar, value, unit, minLabel, maxLabel);
  host.append(svg);

  const draw = (fs: DataFrame[], t: Theme) => {
    const opts = (panel.options ?? {}) as GaugeOptions;
    const min = opts.min ?? 0;
    const max = opts.max ?? 100;
    const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: opts.decimals ?? 0 });
    const raw = fs[0]?.fields.find((f) => f.type === 'number')?.values.at(-1);
    const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const frac = n === null || max <= min ? 0 : Math.min(1, Math.max(0, (n - min) / (max - min)));
    const color = tokenColor(t, n === null ? opts.color : thresholdColor(n, opts.thresholds, opts.color ?? 'palette-1'));

    track.setAttribute('stroke', t.grid);
    if (frac > 0) bar.setAttribute('d', arcPath(0, frac));
    else bar.removeAttribute('d');
    bar.setAttribute('stroke', color);
    value.textContent = n === null ? '–' : fmt(n);
    unit.textContent = opts.unit ?? '';
    minLabel.textContent = fmt(min);
    maxLabel.textContent = fmt(max);
    for (const node of [value, unit, minLabel, maxLabel]) node.setAttribute('font-family', t.font);
    value.setAttribute('fill', t.text);
    for (const node of [unit, minLabel, maxLabel]) node.setAttribute('fill', t.textMuted);
    svg.setAttribute('aria-label', n === null ? 'No value' : `${fmt(n)}${opts.unit ? ` ${opts.unit}` : ''} of ${fmt(max)}`);
  };
  draw(frames, theme);
  return { update: draw, resize: () => {}, dispose: () => svg.remove() };
};
