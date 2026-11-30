import { defineConfig } from 'vitest/config';

// Many API tests start a fresh in-process PostgreSQL and apply every migration. That takes seconds when the machine
// is busy (e.g. `pnpm check` running every package in parallel), so the default 5 s is too tight.
export default defineConfig({ test: { testTimeout: 60_000, hookTimeout: 120_000 } });
