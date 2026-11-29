import { TesseraDashboard } from './dashboard.js';
import { TesseraPanel } from './panel.js';

export { TesseraDashboard, TesseraPanel };
export { createDashboard, type CreateDashboardOptions } from './create.js';

if (!customElements.get('tessera-panel')) customElements.define('tessera-panel', TesseraPanel);
if (!customElements.get('tessera-dashboard')) customElements.define('tessera-dashboard', TesseraDashboard);

declare global {
  interface HTMLElementTagNameMap {
    'tessera-dashboard': TesseraDashboard;
    'tessera-panel': TesseraPanel;
  }
}
