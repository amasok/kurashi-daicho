import { applyD1Migrations, type D1Migration, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, vi } from 'vitest';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Workers の型の決まり
  namespace Cloudflare {
    interface Env {
      /** vitest.config.ts が渡す */
      MIGRATIONS: D1Migration[];
      RELEASE_DOC: string;
    }
  }
}

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
});

afterEach(() => {
  vi.restoreAllMocks();
});
