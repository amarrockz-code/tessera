import { describe, expect, it } from 'vitest';
import { calcInterval, parseDuration, parseTime, resolveTimeRange, roundTimeRange, TimeRangeError } from './time.js';
import { migrateDashboard, SCHEMA_VERSION } from './dashboard.js';

const now = Date.UTC(2026, 10, 27, 12, 0, 0);

describe('time', () => {
  it('parses relative, epoch and ISO times', () => {
    expect(parseTime('now', now)).toBe(now);
    expect(parseTime('now-6h', now)).toBe(now - 6 * 3_600_000);
    expect(parseTime('1700000000000', now)).toBe(1_700_000_000_000);
    expect(parseTime('2026-11-27T00:00:00Z', now)).toBe(Date.UTC(2026, 10, 27));
  });

  it('rejects bad input', () => {
    expect(() => parseTime('yesterday', now)).toThrow(TimeRangeError);
    expect(() => parseDuration('5 minutes')).toThrow(TimeRangeError);
    expect(() => resolveTimeRange({ from: 'now', to: 'now-1h' }, now)).toThrow(TimeRangeError);
  });

  it('picks a nice interval', () => {
    const day = { from: now - 86_400_000, to: now };
    expect(calcInterval(day, 1000)).toBe(300_000); // 86.4 s raw -> 5 m
    expect(calcInterval({ from: now - 60_000, to: now }, 1000)).toBe(1_000);
    expect(calcInterval({ from: 0, to: 365 * 86_400_000 }, 10)).toBe(6 * 604_800_000);
  });

  it('rounds ranges outward', () => {
    expect(roundTimeRange({ from: 61_000, to: 119_000 }, 60_000)).toEqual({ from: 60_000, to: 120_000 });
  });
});

describe('migrateDashboard', () => {
  it('accepts the current version and refuses newer or missing versions', () => {
    const d = { uid: 'a', title: 'A', schemaVersion: SCHEMA_VERSION, time: { from: 'now-1h', to: 'now' }, variables: [], panels: [] };
    expect(migrateDashboard(d)).toEqual(d);
    expect(() => migrateDashboard({ ...d, schemaVersion: SCHEMA_VERSION + 1 })).toThrow(/newer/);
    expect(() => migrateDashboard({ uid: 'a' })).toThrow(/schemaVersion/);
  });
});
