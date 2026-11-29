// The editor chunk: loaded by <tessera-dashboard> the first time someone clicks Edit.
import { TesseraDashboardEditor } from './dashboard-editor.js';
import { TesseraPanelEditor } from './panel-editor.js';
import { TesseraQueryForm } from './query-form.js';
import { TesseraSqlInput } from './sql-input.js';

export { TesseraDashboardEditor, TesseraPanelEditor, TesseraQueryForm, TesseraSqlInput };

const define = (name: string, ctor: CustomElementConstructor) => {
  if (!customElements.get(name)) customElements.define(name, ctor);
};
define('tessera-sql-input', TesseraSqlInput);
define('tessera-query-form', TesseraQueryForm);
define('tessera-panel-editor', TesseraPanelEditor);
define('tessera-dashboard-editor', TesseraDashboardEditor);
