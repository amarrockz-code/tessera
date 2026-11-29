import { css, unsafeCSS } from 'lit';

/**
 * Built-in themes: soft neomorphic light and dark. Each is only a set of fallback values for the
 * public --tessera-* variables, so a host variable always wins, and a new theme is another entry.
 * The resolved values are exposed inside the elements as --tsr-* (what styles and readTheme use).
 */
const shadows = {
  'panel-shadow': '8px 8px 16px var(--tsr-shadow-dark), -8px -8px 16px var(--tsr-shadow-light)',
  'raised-shadow': '3px 3px 7px var(--tsr-shadow-dark), -3px -3px 7px var(--tsr-shadow-light)',
  'inset-shadow': 'inset 2px 2px 5px var(--tsr-shadow-dark), inset -2px -2px 5px var(--tsr-shadow-light)',
};
const shared = {
  font: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  'panel-border': '0',
  radius: '16px',
  'control-radius': '10px',
  gap: '20px',
  padding: '16px',
  ...shadows,
};

export const THEMES: Record<string, Record<string, string>> = {
  light: {
    ...shared,
    bg: '#e9edf4',
    'panel-bg': '#e9edf4',
    'shadow-dark': '#c8cedb',
    'shadow-light': '#ffffff',
    text: '#1c2d4a',
    'text-muted': '#55617a',
    border: 'rgba(28, 45, 74, 0.12)',
    grid: 'rgba(28, 45, 74, 0.08)',
    accent: '#3d5a95',
    good: '#047857',
    warning: '#9a5109',
    critical: '#be123c',
    'palette-1': '#3d5a95',
    'palette-2': '#059669',
    'palette-3': '#d97706',
    'palette-4': '#e11d48',
    'palette-5': '#0369a1',
    'palette-6': '#94a3b8',
    'palette-7': '#7c3aed',
    'palette-8': '#0d9488',
  },
  dark: {
    ...shared,
    bg: '#262b36',
    'panel-bg': '#262b36',
    'shadow-dark': '#1b1f27',
    'shadow-light': '#313846',
    text: '#e4eaf6',
    'text-muted': '#94a2bd',
    border: 'rgba(226, 232, 245, 0.12)',
    grid: 'rgba(226, 232, 245, 0.10)',
    accent: '#9fb6dd',
    good: '#34d399',
    warning: '#fbbf24',
    critical: '#fb7185',
    'palette-1': '#8fa8d4',
    'palette-2': '#34d399',
    'palette-3': '#fbbf24',
    'palette-4': '#fb7185',
    'palette-5': '#38bdf8',
    'palette-6': '#7b8aa6',
    'palette-7': '#a78bfa',
    'palette-8': '#2dd4bf',
  },
};

const block = (name: string, vars: Record<string, string>) =>
  `:host([data-mode='${name}']) {${Object.entries(vars)
    .map(([k, v]) => `--tsr-${k}: var(--tessera-${k}, ${v});`)
    .join('')}}`;

/** Sets --tsr-* on an element with data-mode="light" or "dark". Children inherit them. */
export const themeStyles = unsafeCSS(Object.entries(THEMES).map(([n, v]) => block(n, v)).join('\n'));

/**
 * "light" or "dark" as given; otherwise ("auto", unset) the host page's own theme: a dark/light
 * data-theme or class on <html> or <body>, else the OS preference.
 */
export function resolveMode(theme: string | null | undefined): string {
  if (theme && theme !== 'auto' && THEMES[theme]) return theme;
  for (const el of [document.documentElement, document.body]) {
    if (!el) continue;
    const t = `${el.getAttribute('data-theme') ?? ''} ${el.className}`.toLowerCase();
    if (/\bdark\b/.test(t)) return 'dark';
    if (/\blight\b/.test(t)) return 'light';
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Raised buttons and inset fields, shared by the viewer and the editor. */
export const controlStyles = css`
  select, button, input, textarea {
    font: inherit; font-size: 13px; color: var(--tsr-text);
    background: var(--tsr-panel-bg);
    border: 0; border-radius: var(--tsr-control-radius); padding: 6px 12px;
    box-shadow: var(--tsr-raised-shadow);
    outline: none;
  }
  input, textarea { box-shadow: var(--tsr-inset-shadow); }
  input[type='checkbox'], input[type='radio'] { box-shadow: none; padding: 0; accent-color: var(--tsr-accent); }
  button { cursor: pointer; transition: box-shadow 0.15s ease, color 0.15s ease; }
  button:hover { color: var(--tsr-accent); }
  button:active, button[aria-pressed='true'] { box-shadow: var(--tsr-inset-shadow); }
  button:disabled { cursor: default; opacity: 0.55; }
  button.primary { color: var(--tsr-panel-bg); background: var(--tsr-accent); font-weight: 600; }
  button.primary:hover { color: var(--tsr-panel-bg); filter: brightness(1.08); }
  :is(select, button, input, textarea):focus-visible { outline: 2px solid var(--tsr-accent); outline-offset: 2px; }
`;
