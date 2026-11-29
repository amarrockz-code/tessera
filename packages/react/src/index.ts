import { createElement, useEffect, useRef, version, type CSSProperties } from 'react';

// React 19 maps className to class on custom elements; React 18 passes props through as written.
const CLASS_PROP = Number(version.split('.')[0]) >= 19 ? 'className' : 'class';

export interface TimeRange {
  from: string;
  to: string;
}

export interface TesseraDashboardProps {
  /** Where the host mounted the Tessera handler, e.g. "/api/tessera". */
  api: string;
  /** The dashboard to show. */
  uid: string;
  /** Starting time range, e.g. "now-7d" / "now". The dashboard's own default applies when unset. */
  timeFrom?: string;
  timeTo?: string;
  /** Starting variable values, e.g. { region: ['eu', 'us'] }. The server validates them. */
  vars?: Record<string, string | string[]>;
  /** Built-in theme: "auto" (default) follows the page's dark/light class or data-theme, then the OS. */
  theme?: 'auto' | 'light' | 'dark';
  /** Called when the viewer picks another time range. */
  onTimeChange?: (range: TimeRange) => void;
  className?: string;
  style?: CSSProperties;
}

/**
 * Renders <tessera-dashboard>. The element is loaded in an effect, so this renders on the
 * server as an empty tag (no window or customElements needed) and upgrades in the browser.
 * It uses the built-in neomorphic theme; --tessera-* CSS variables on any ancestor override it.
 */
export function TesseraDashboard({ api, uid, timeFrom, timeTo, vars, theme, onTimeChange, className, style }: TesseraDashboardProps) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    void import('@tesserajs/element');
  }, []);

  // The handler changes identity on most renders; keep the listener stable and read the latest.
  const onTime = useRef(onTimeChange);
  onTime.current = onTimeChange;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const listener = (e: Event) => onTime.current?.((e as CustomEvent<TimeRange>).detail);
    el.addEventListener('tessera:time-change', listener);
    return () => el.removeEventListener('tessera:time-change', listener);
  }, []);

  // Plain attributes behave the same in React 18 and 19 (19 would set known properties instead).
  return createElement('tessera-dashboard', {
    ref,
    api,
    uid,
    'time-from': timeFrom,
    'time-to': timeTo,
    vars: vars ? JSON.stringify(vars) : undefined,
    theme,
    [CLASS_PROP]: className,
    style,
  });
}
