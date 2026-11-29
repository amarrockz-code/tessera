import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against source, so packages don't need building first.
    alias: {
      '@tesserajs/core': src('core'),
      '@tesserajs/server': src('server'),
      '@tesserajs/datasource-postgres': src('datasource-postgres'),
      '@tesserajs/datasource-redis': src('datasource-redis'),
      '@tesserajs/datasource-mysql': src('datasource-mysql'),
      '@tesserajs/datasource-prometheus': src('datasource-prometheus'),
      '@tesserajs/store-postgres': src('store-postgres'),
      '@tesserajs/viz': src('viz'),
      '@tesserajs/react': src('react'),
      '@tesserajs/app': src('app'),
    },
  },
  test: { include: ['packages/*/src/**/*.test.ts', 'tests/**/*.test.ts'] },
});
