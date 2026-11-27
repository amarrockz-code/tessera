export interface TimeRange {
  /** Epoch ms. */
  from: number;
  /** Epoch ms. */
  to: number;
}

export class TimeRangeError extends Error {
  override name = 'TimeRangeError';
}

/** 'y' is 365 days: good enough for relative ranges like now-100y. */
const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, y: 31_536_000_000 } as const;

/** Parses a duration such as '30s', '5m', '6h', '1d', '2w', '10y' into milliseconds. */
export function parseDuration(text: string): number {
  const m = /^(\d+)(s|m|h|d|w|y)$/.exec(text.trim());
  if (!m) throw new TimeRangeError(`Invalid duration "${text}"`);
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}

/** Parses 'now', 'now-6h', epoch ms digits, or an ISO date into epoch ms. */
export function parseTime(expr: string, now: number): number {
  const text = expr.trim();
  if (text === 'now') return now;
  if (text.startsWith('now-')) return now - parseDuration(text.slice(4));
  if (/^\d+$/.test(text)) return Number(text);
  const t = Date.parse(text);
  if (Number.isNaN(t)) throw new TimeRangeError(`Invalid time "${expr}"`);
  return t;
}

export function resolveTimeRange(raw: { from: string; to: string }, now: number): TimeRange {
  const range = { from: parseTime(raw.from, now), to: parseTime(raw.to, now) };
  if (range.from >= range.to) throw new TimeRangeError('Time range "from" must be before "to"');
  return range;
}

const NICE_INTERVALS_MS = [
  1_000, 5_000, 10_000, 15_000, 30_000,
  60_000, 300_000, 600_000, 900_000, 1_800_000,
  3_600_000, 10_800_000, 21_600_000, 43_200_000,
  86_400_000, 604_800_000,
];

/** Picks a readable bucket size so a panel gets at most `maxDataPoints` points. */
export function calcInterval(range: TimeRange, maxDataPoints: number, minIntervalMs = 1_000): number {
  const raw = Math.max((range.to - range.from) / Math.max(1, maxDataPoints), minIntervalMs);
  const nice = NICE_INTERVALS_MS.find((n) => n >= raw);
  if (nice !== undefined) return nice;
  const week = UNIT_MS.w;
  return Math.ceil(raw / week) * week;
}

/** Widens a range to whole steps, so near-identical requests share a cache entry. */
export function roundTimeRange(range: TimeRange, stepMs: number): TimeRange {
  return {
    from: Math.floor(range.from / stepMs) * stepMs,
    to: Math.ceil(range.to / stepMs) * stepMs,
  };
}
