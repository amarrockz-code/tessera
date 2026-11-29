import type { DataFrame } from '@tesserajs/core';
import type { Theme } from './theme.js';

export interface PanelView {
  type: string;
  options?: Record<string, unknown>;
}

/** A mounted panel visual. update() redraws without remounting, e.g. after a theme change. */
export interface PanelRenderer {
  update(frames: DataFrame[], theme: Theme): void;
  resize(): void;
  dispose(): void;
}

export type RendererFactory = (el: HTMLElement, panel: PanelView, frames: DataFrame[], theme: Theme) => PanelRenderer;
