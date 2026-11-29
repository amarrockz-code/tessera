import { defineConfig } from 'tsup';

export default defineConfig([
  // The server and its CLI (Node 20+, ESM only: it is an app, not a library to bundle).
  { entry: ['src/index.ts', 'src/cli.ts'], format: ['esm'], dts: { entry: 'src/index.ts' }, target: 'node20', clean: false },
  // The browser UI, served from dist/ui. Lit is bundled in.
  {
    entry: { app: 'src/ui/main.ts' },
    outDir: 'dist/ui',
    format: ['esm'],
    platform: 'browser',
    target: 'es2019',
    clean: true, // only dist/ui: chunk names are hashes
    splitting: true,
    minify: true,
    noExternal: [/.*/],
  },
]);
