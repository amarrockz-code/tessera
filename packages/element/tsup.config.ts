import { defineConfig } from 'tsup';

export default defineConfig([
  // For bundling hosts: Lit, core and viz stay imports.
  { entry: ['src/index.ts'], format: ['esm'], dts: true, target: 'es2019', clean: false },
  // For hosts with no build step: <script type="module" src=".../tessera.js">. Lit and ECharts are
  // bundled in; each panel type stays a lazy chunk beside it, so serve the whole folder.
  {
    entry: { tessera: 'src/index.ts' },
    outDir: 'dist/browser',
    clean: true, // chunk names are content hashes, so old ones would pile up
    format: ['esm'],
    platform: 'browser',
    target: 'es2019',
    splitting: true,
    minify: true,
    noExternal: [/.*/],
  },
]);
