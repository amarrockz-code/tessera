/**
 * The theme contract is a set of CSS custom properties set by the host. They pass
 * through Shadow DOM, so panels read them from their own element.
 */
export interface Theme {
  text: string;
  textMuted: string;
  border: string;
  grid: string;
  panelBg: string;
  font: string;
  palette: string[];
  /** Status colours panels can name in their options: 'good', 'warning', 'critical'. */
  status: { good: string; warning: string; critical: string };
}

const PALETTE_SIZE = 8;
const FALLBACK_PALETTE = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#76b7b2', '#edc948', '#b07aa1', '#9c755f'];

export function readTheme(el: Element): Theme {
  const cs = getComputedStyle(el);
  // --tsr-* are the element's resolved values (host variable, else the built-in theme).
  const v = (name: string, fallback: string) =>
    cs.getPropertyValue(name.replace('--tessera-', '--tsr-')).trim() || cs.getPropertyValue(name).trim() || fallback;
  const palette: string[] = [];
  for (let i = 1; i <= PALETTE_SIZE; i++) palette.push(v(`--tessera-palette-${i}`, FALLBACK_PALETTE[i - 1]!));
  return {
    text: v('--tessera-text', '#1f2328'),
    textMuted: v('--tessera-text-muted', '#656d76'),
    border: v('--tessera-border', '#d0d7de'),
    grid: v('--tessera-grid', '#eaeef2'),
    panelBg: v('--tessera-panel-bg', '#ffffff'),
    font: v('--tessera-font', 'system-ui, sans-serif'),
    palette,
    status: {
      good: v('--tessera-good', '#1a7f37'),
      warning: v('--tessera-warning', '#9a6700'),
      critical: v('--tessera-critical', '#cf222e'),
    },
  };
}

/** Resolves a colour token used in panel JSON ('palette-3', 'warning') to the theme's colour. */
export function tokenColor(theme: Theme, token: string | undefined, fallbackIndex = 0): string {
  const m = token ? /^palette-(\d)$/.exec(token) : null;
  if (m) return theme.palette[(Number(m[1]) - 1) % theme.palette.length]!;
  if (token === 'good' || token === 'warning' || token === 'critical') return theme.status[token];
  return theme.palette[fallbackIndex % theme.palette.length]!;
}
