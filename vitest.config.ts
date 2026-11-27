import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against source, so packages don't need building first.
    alias: {
      '@tessera/core': src('core'),
      '@tessera/server': src('server'),
      '@tessera/datasource-postgres': src('datasource-postgres'),
      '@tessera/datasource-redis': src('datasource-redis'),
      '@tessera/viz': src('viz'),
    },
  },
  test: { include: ['packages/*/src/**/*.test.ts'] },
});
