import { TesseraDashboard } from './dashboard.js';
import { TesseraPanel } from './panel.js';

export { TesseraDashboard, TesseraPanel };
export { createDashboard, type CreateDashboardOptions } from './create.js';

/**
 * Loads the editor chunk, which defines the editor's elements, e.g. <tessera-datasource-admin> for a
 * host's own Datasources page. <tessera-dashboard> loads it by itself when someone clicks Edit.
 */
export const loadEditor = (): Promise<void> => import('./editor/index.js').then(() => undefined);

if (!customElements.get('tessera-panel')) customElements.define('tessera-panel', TesseraPanel);
if (!customElements.get('tessera-dashboard')) customElements.define('tessera-dashboard', TesseraDashboard);

declare global {
  interface HTMLElementTagNameMap {
    'tessera-dashboard': TesseraDashboard;
    'tessera-panel': TesseraPanel;
  }
}
