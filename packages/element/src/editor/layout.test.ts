import { describe, expect, it } from 'vitest';
import type { GridPos } from '@tesserajs/core';
import { clampPos, compact, nextSlot, nudge, place } from './layout.js';

const item = (id: number, x: number, y: number, w: number, h: number) => ({ id, gridPos: { x, y, w, h } });
const pos = (items: Array<{ id: number; gridPos: GridPos }>) => Object.fromEntries(items.map((i) => [i.id, [i.gridPos.x, i.gridPos.y, i.gridPos.w, i.gridPos.h]]));

describe('grid layout', () => {
  it('keeps positions whole and inside the 24 columns', () => {
    expect(clampPos({ x: 22.4, y: -3, w: 6, h: 0 })).toEqual({ x: 18, y: 0, w: 6, h: 1 });
    expect(clampPos({ x: 0, y: 0, w: 40, h: 2 })).toEqual({ x: 0, y: 0, w: 24, h: 2 });
  });

  it('pushes a panel down when another is dropped on it, and swaps when dragged past it', () => {
    const items = [item(1, 0, 0, 12, 4), item(2, 0, 4, 12, 4)];
    expect(pos(place(items, 2, { x: 0, y: 0, w: 12, h: 4 }))).toEqual({ 1: [0, 4, 12, 4], 2: [0, 0, 12, 4] });
    expect(pos(place(items, 1, { x: 0, y: 5, w: 12, h: 4 }))).toEqual({ 1: [0, 4, 12, 4], 2: [0, 0, 12, 4] });
    // Not far enough: nothing changes.
    expect(pos(place(items, 1, { x: 0, y: 2, w: 12, h: 4 }))).toEqual(pos(items));
  });

  it('floats panels up into gaps and leaves side-by-side panels alone', () => {
    const items = [item(1, 0, 0, 12, 4), item(2, 12, 0, 12, 4), item(3, 0, 10, 24, 3)];
    expect(pos(place(items, 3, items[2]!.gridPos))[3]).toEqual([0, 4, 24, 3]);
    expect(pos(place(items, 2, { x: 12, y: 0, w: 12, h: 6 }))).toEqual({ 1: [0, 0, 12, 4], 2: [12, 0, 12, 6], 3: [0, 6, 24, 3] });
  });

  it('keeps the caller order and untouched items as the same objects', () => {
    const items = [item(5, 0, 8, 6, 2), item(1, 0, 0, 6, 2)];
    const out = place(items, 1, items[1]!.gridPos);
    expect(out.map((i) => i.id)).toEqual([5, 1]);
    expect(out[1]).toBe(items[1]);
  });

  it('compacts after a removal and puts new panels below everything', () => {
    expect(pos(compact([item(2, 0, 4, 12, 4), item(3, 12, 8, 12, 2)]))).toEqual({ 2: [0, 0, 12, 4], 3: [12, 0, 12, 2] });
    expect(nextSlot([item(1, 0, 0, 12, 4), item(2, 12, 0, 12, 7)])).toEqual({ x: 0, y: 7, w: 12, h: 8 });
    expect(nextSlot([])).toEqual({ x: 0, y: 0, w: 12, h: 8 });
  });

  it('moves and resizes with the keyboard', () => {
    const items = [item(1, 0, 0, 12, 4), item(2, 0, 4, 12, 4)];
    expect(pos(nudge(items, 1, 'ArrowRight', false))[1]).toEqual([1, 0, 12, 4]);
    expect(pos(nudge(items, 1, 'ArrowDown', false))).toEqual({ 1: [0, 4, 12, 4], 2: [0, 0, 12, 4] });
    expect(pos(nudge(items, 2, 'ArrowUp', false))).toEqual({ 1: [0, 4, 12, 4], 2: [0, 0, 12, 4] });
    expect(nudge(items, 1, 'ArrowUp', false)).toBe(items); // already at the top
    expect(pos(nudge(items, 1, 'ArrowRight', true))[1]).toEqual([0, 0, 13, 4]);
    expect(pos(nudge(items, 1, 'ArrowDown', true))).toEqual({ 1: [0, 0, 12, 5], 2: [0, 5, 12, 4] });
  });
});
