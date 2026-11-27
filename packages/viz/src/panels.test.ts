import { describe, expect, it } from 'vitest';
import { arcPath, thresholdColor } from './gauge.js';
import { heatmapCells } from './heatmap.js';

describe('heatmapCells', () => {
  it('long layout: x text, y text, value', () => {
    const r = heatmapCells([{
      fields: [
        { name: 'hour', type: 'string', values: ['09', '10', '09'] },
        { name: 'day', type: 'string', values: ['Mon', 'Mon', 'Tue'] },
        { name: 'n', type: 'number', values: [3, 5, null] },
      ],
    }]);
    expect(r).toEqual({ xs: ['09', '10'], xIsTime: false, ys: ['Mon'], yNumeric: false, cells: [[0, 0, 3], [1, 0, 5]] });
  });

  it('sorts numeric column names as numbers, whatever order rows arrive in', () => {
    const r = heatmapCells([{
      fields: [
        { name: 'hour', type: 'string', values: ['10', '09', '9.5'] },
        { name: 'day', type: 'string', values: ['Tue', 'Mon', 'Mon'] },
        { name: 'n', type: 'number', values: [1, 2, 3] },
      ],
    }]);
    expect(r.xs).toEqual(['09', '9.5', '10']);
    expect(r.ys).toEqual(['Tue', 'Mon']);
    expect(r.cells).toEqual([[2, 0, 1], [0, 1, 2], [1, 1, 3]]);
  });

  it('long layout over time sorts columns by time', () => {
    const r = heatmapCells([{
      fields: [
        { name: 't', type: 'time', values: [2000, 1000, 2000] },
        { name: 'status', type: 'string', values: ['500', '200', '200'] },
        { name: 'n', type: 'number', values: [1, 2, 3] },
      ],
    }]);
    expect(r.xIsTime).toBe(true);
    expect(r.xs).toEqual([1000, 2000]);
    // Numeric row names sort as numbers.
    expect(r.ys).toEqual(['200', '500']);
    expect(r.cells).toEqual([[1, 1, 1], [0, 0, 2], [1, 0, 3]]);
  });

  it('wide layout: one row per series across frames, histogram buckets in numeric order', () => {
    const series = (le: string, vals: number[]) => ({
      name: le,
      fields: [
        { name: 'time', type: 'time' as const, values: [1000, 2000] },
        { name: le, type: 'number' as const, values: vals },
      ],
    });
    const r = heatmapCells([series('+Inf', [9, 9]), series('0.5', [4, 6]), series('0.1', [1, 2])]);
    expect(r.ys).toEqual(['0.1', '0.5', '+Inf']);
    expect(r.xs).toEqual([1000, 2000]);
    expect(r.cells).toContainEqual([1, 1, 6]);
    expect(r.cells).toHaveLength(6);
  });

  it('empty input gives no cells', () => {
    expect(heatmapCells([])).toEqual({ xs: [], xIsTime: false, ys: [], yNumeric: false, cells: [] });
  });
});

describe('gauge', () => {
  it('picks the last threshold the value reaches', () => {
    const th = [{ value: 90, color: 'critical' }, { value: 70, color: 'warning' }];
    expect(thresholdColor(50, th, 'good')).toBe('good');
    expect(thresholdColor(70, th, 'good')).toBe('warning');
    expect(thresholdColor(95, th, 'good')).toBe('critical');
    expect(thresholdColor(5, undefined, 'palette-2')).toBe('palette-2');
  });

  it('uses the large-arc flag past half the sweep', () => {
    expect(arcPath(0, 0.5)).toContain(' 0 0 1 ');
    expect(arcPath(0, 1)).toContain(' 0 1 1 ');
  });
});
