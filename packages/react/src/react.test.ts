import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TesseraDashboard } from './index.js';

describe('TesseraDashboard (server render)', () => {
  it('renders the element tag with attributes, without touching window or customElements', () => {
    expect(typeof (globalThis as { customElements?: unknown }).customElements).toBe('undefined');
    const html = renderToString(createElement(TesseraDashboard, {
      api: '/api/tessera',
      uid: 'overview',
      timeFrom: 'now-7d',
      timeTo: 'now',
      vars: { region: ['eu', 'us'] },
      className: 'board',
      style: { height: 600 },
    }));
    expect(html).toBe(
      '<tessera-dashboard api="/api/tessera" uid="overview" time-from="now-7d" time-to="now" vars="{&quot;region&quot;:[&quot;eu&quot;,&quot;us&quot;]}" class="board" style="height:600px"></tessera-dashboard>',
    );
  });

  it('passes the theme through', () => {
    expect(renderToString(createElement(TesseraDashboard, { api: '/t', uid: 'x', theme: 'dark' }))).toBe('<tessera-dashboard api="/t" uid="x" theme="dark"></tessera-dashboard>');
  });

  it('leaves out unset options', () => {
    expect(renderToString(createElement(TesseraDashboard, { api: '/t', uid: 'x' }))).toBe('<tessera-dashboard api="/t" uid="x"></tessera-dashboard>');
  });
});
