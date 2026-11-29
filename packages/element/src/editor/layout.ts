import type { GridPos } from '@tesserajs/core';

export const COLUMNS = 24;

interface Item {
  id: number;
  gridPos: GridPos;
}

const overlaps = (a: GridPos, b: GridPos) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whole cells, at least 1x1, inside the 24 columns. */
export function clampPos(p: GridPos): GridPos {
  const w = Math.min(COLUMNS, Math.max(1, Math.round(p.w)));
  const h = Math.max(1, Math.round(p.h));
  return { x: Math.min(COLUMNS - w, Math.max(0, Math.round(p.x))), y: Math.max(0, Math.round(p.y)), w, h };
}

/**
 * Puts one item at `pos` and lays the rest out around it: items are taken top to bottom (the moved
 * one first on a tie) and each floats up to the first free spot. So dropping a panel onto another
 * pushes that one down, and gaps close.
 */
export function place<T extends Item>(items: T[], id: number, pos: GridPos): T[] {
  const target = clampPos(pos);
  const order = items
    .map((it) => (it.id === id ? { ...it, gridPos: target } : it))
    .sort((a, b) => a.gridPos.y - b.gridPos.y || (a.id === id ? -1 : b.id === id ? 1 : a.gridPos.x - b.gridPos.x));
  const original = new Map(items.map((it) => [it.id, it]));
  const placed: GridPos[] = [];
  const out = new Map<number, T>();
  for (const it of order) {
    const p = { ...clampPos(it.gridPos), y: 0 };
    for (let hit = placed.find((q) => overlaps(p, q)); hit; hit = placed.find((q) => overlaps(p, q))) p.y = hit.y + hit.h;
    placed.push(p);
    // Unmoved items stay the same objects, so their panels do not re-render.
    const orig = original.get(it.id)!;
    out.set(it.id, samePos(p, orig.gridPos) ? orig : { ...orig, gridPos: p });
  }
  // Keep the caller's order, so ids and JSON diffs stay stable.
  return items.map((it) => out.get(it.id)!);
}

/** Lays everything out without moving anything in particular (e.g. after a panel is removed). */
export const compact = <T extends Item>(items: T[]): T[] => (items.length ? place(items, items[0]!.id, items[0]!.gridPos) : items);

/** Where a new panel goes: full rows below everything, half width. */
export function nextSlot(items: Item[], w = 12, h = 8): GridPos {
  return { x: 0, y: items.reduce((m, it) => Math.max(m, it.gridPos.y + it.gridPos.h), 0), w, h };
}

/**
 * Keyboard moves: one cell left/right, or the nearest step up/down that changes the layout
 * (one row down would just float back up). Shift resizes instead.
 */
export function nudge<T extends Item>(items: T[], id: number, key: string, resize: boolean): T[] {
  const it = items.find((i) => i.id === id);
  if (!it) return items;
  const g = it.gridPos;
  const dx = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  const dy = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  if (!dx && !dy) return items;
  if (resize) return place(items, id, { ...g, w: g.w + dx, h: g.h + dy });
  if (dx) return place(items, id, { ...g, x: g.x + dx });
  const before = JSON.stringify(items.map((i) => i.gridPos));
  const bottom = nextSlot(items).y;
  for (let step = 1; step <= bottom + 1; step++) {
    // Moving down past a neighbour needs the panel's top to pass the neighbour's top.
    const next = place(items, id, { ...g, y: g.y + dy * step });
    if (JSON.stringify(next.map((i) => i.gridPos)) !== before) return next;
    if (g.y + dy * step < 0) break;
  }
  return items;
}

const samePos = (a: GridPos, b: GridPos) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
