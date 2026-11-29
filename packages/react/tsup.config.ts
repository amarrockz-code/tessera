import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  target: 'es2019',
  external: ['react', '@tesserajs/element'],
  // Next.js App Router: the wrapper uses effects, so it is a client component.
  banner: { js: '"use client";' },
});
