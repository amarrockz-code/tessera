import { css } from 'lit';

/** Raised buttons, inset fields: the element's look, from the --tessera-* values in app.css. */
export const controls = css`
  input, button, select {
    font: inherit; color: var(--tessera-text); background: var(--tessera-panel-bg);
    border: 0; border-radius: var(--tessera-control-radius); padding: 9px 14px; outline: none;
  }
  input:not([type='checkbox']), select { box-shadow: var(--tessera-inset-shadow); width: 100%; box-sizing: border-box; }
  input[type='checkbox'] { accent-color: var(--tessera-accent); width: 16px; height: 16px; margin: 0; }
  button { box-shadow: var(--tessera-raised-shadow); cursor: pointer; transition: box-shadow 0.15s ease, color 0.15s ease; white-space: nowrap; }
  button:hover { color: var(--tessera-accent); }
  button:active, button[aria-pressed='true'] { box-shadow: var(--tessera-inset-shadow); }
  button:disabled { cursor: default; opacity: 0.55; }
  button.primary { color: var(--tessera-panel-bg); background: var(--tessera-accent); font-weight: 600; }
  button.primary:hover { color: var(--tessera-panel-bg); filter: brightness(1.08); }
  button.danger { color: var(--tessera-critical); }
  button.link { box-shadow: none; padding: 6px 10px; }
  button.small { padding: 5px 10px; font-size: 13px; }
  :is(input, button, select, a):focus-visible { outline: 2px solid var(--tessera-accent); outline-offset: 2px; }
  a { color: var(--tessera-accent); }
  label { display: grid; gap: 6px; font-weight: 600; font-size: 13px; }
  label small { font-weight: 400; color: var(--tessera-text-muted); }
  label.check { display: flex; align-items: center; gap: 8px; font-weight: 400; font-size: 14px; }
  form { display: grid; gap: 16px; }
  .error { color: var(--tessera-critical); margin: 0; }
  .error:empty { display: none; }
  .ok { color: var(--tessera-good); margin: 0; }
  .card { background: var(--tessera-panel-bg); border-radius: var(--tessera-radius); box-shadow: var(--tessera-panel-shadow); padding: 24px; }
  h1, h2, h3 { margin: 0; line-height: 1.25; }
  h1 { font-size: 22px; }
  h2 { font-size: 17px; }
  h3 { font-size: 15px; }
  p { margin: 0; }
  .muted { color: var(--tessera-text-muted); }
  .row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .spacer { flex: 1; }
  .actions { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
`;

/** A modal <dialog> on the page background colour, so it reads as a raised card. */
export const dialogStyles = css`
  dialog {
    border: 0; padding: 24px; width: min(480px, calc(100vw - 32px)); box-sizing: border-box;
    color: var(--tessera-text); background: var(--tessera-panel-bg);
    border-radius: var(--tessera-radius); box-shadow: var(--tessera-panel-shadow);
  }
  dialog::backdrop { background: rgba(0, 0, 0, 0.35); }
  dialog h2 { margin-bottom: 16px; }
  .picker { display: grid; gap: 6px; max-height: 180px; overflow: auto; padding: 8px 10px; border-radius: var(--tessera-control-radius); box-shadow: var(--tessera-inset-shadow); }
`;

/** Opens a newly rendered <dialog> as a modal (focus moves into it, Escape closes it). */
export function openDialogs(root: ParentNode) {
  for (const d of root.querySelectorAll<HTMLDialogElement>('dialog:not([open])')) d.showModal();
}
