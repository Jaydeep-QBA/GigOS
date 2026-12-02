import { defineConfig } from 'vitest/config';

// Date formatting loads ICU data on first use, which can exceed the 5s default when the whole monorepo is testing at once.
export default defineConfig({ test: { testTimeout: 30_000 } });
