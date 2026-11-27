import type { RendererFactory } from './types.js';

export * from './theme.js';
export type * from './types.js';

export const PANEL_TYPES = ['timeseries', 'bar', 'pie', 'stat', 'table'] as const;
export type PanelType = (typeof PANEL_TYPES)[number];

/** Loads a panel type's renderer on first use; each type is a separate chunk. */
export async function loadRenderer(type: string): Promise<RendererFactory> {
  switch (type) {
    case 'timeseries':
      return (await import('./timeseries.js')).render;
    case 'bar':
      return (await import('./bar.js')).render;
    case 'pie':
      return (await import('./pie.js')).render;
    case 'stat':
      return (await import('./stat.js')).render;
    case 'table':
      return (await import('./table.js')).render;
    default:
      throw new Error(`Unknown panel type "${type}"`);
  }
}
