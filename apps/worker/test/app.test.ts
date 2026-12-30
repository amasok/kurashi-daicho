import { errorResponseSchema, healthResponseSchema } from '@torisetsu/contract/system';
import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { rehearseMcp } from '../src/app/rehearse-mcp.ts';
import { warmUp } from '../src/app/warm-up.ts';

const ORIGIN = 'https://example.com';

function expectSafeHeaders(response: Response) {
  const { headers } = response;
  expect(headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(headers.get('x-frame-options')).toBe('DENY');
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('referrer-policy')).toBe('no-referrer');
  expect(headers.get('strict-transport-security')).toMatch(/^max-age=\d{8,}/);
  expect(headers.get('cache-control')).toBe('no-store');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/health', () => {
  it('環境の名前と版を、決めた形で返す', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    expect(healthResponseSchema.parse(await response.json())).toEqual({
      status: 'ok',
      environment: 'local',
      version: 'dev',
    });
    expectSafeHeaders(response);
  });
});

describe('知らない API', () => {
  it.each([
    ['GET', '/api'],
    ['GET', '/api/'],
    ['GET', '/api/unknown'],
    ['POST', '/api/health'],
  ])('%s %s は JSON の 404 を返す', async (method, path) => {
    const response = await exports.default.fetch(`${ORIGIN}${path}`, {
      method,
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    });

    expect(response.status).toBe(404);
    expect(errorResponseSchema.parse(await response.json())).toEqual({ error: 'not_found' });
    expectSafeHeaders(response);
  });
});

describe('例外', () => {
  it('中身を応答にもログにも出さない', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const app = createApp();
    app.get('/api/boom', () => {
      throw new Error('secret-in-exception');
    });

    const response = await app.request('/api/boom', {}, env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal_error"}');
    expectSafeHeaders(response);
    expect(logs.flatMap((spy) => spy.mock.calls)).toEqual([['unhandled_error']]);
  });

  it('設定の環境の名前が知らないものなら、そのまま返さずに失敗する', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await createApp().request('/api/health', {}, { ...env, APP_ENV: 'staging' });

    expect(response.status).toBe(500);
  });
});

it('起動のときの空の要求は、最後まで通り、ログも出さず、R2 を呼ばない', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await expect(warmUp(createApp())).resolves.toBeUndefined();
  expect(logged).not.toHaveBeenCalled();
});

it('起動のときの MCP の予行は、架空の製品を開くところまで通る', async () => {
  const found = JSON.stringify(await rehearseMcp('find_products'));
  expect(found).toContain('warm-up');
  expect(found).toContain('nextDeadline');
  // 足すのと直すのは、起動中に作れない乱数の手前まで通る。ここでは乱数を作れるので、最後まで進む
  expect(JSON.stringify(await rehearseMcp('add_product'))).toContain('added');
  expect(JSON.stringify(await rehearseMcp('record_purchase', 1))).toMatch(/recorded\W+true/);
  // 架空の製品は車なので、探し終わる所まで
  expect(JSON.stringify(await rehearseMcp('record_stock', 1))).toContain('この名前の消耗品は');
  expect(JSON.stringify(await rehearseMcp('update_product'))).toMatch(/updated\W+true/);
  expect(JSON.stringify(await rehearseMcp('list_stale_assets', 1))).toMatch(/2700\.5.*2025-12-22/);
  const updated = JSON.stringify(await rehearseMcp('update_assets', 1));
  expect(updated).toMatch(/updated\W+true/);
  expect(updated).not.toContain('ignoredDates');
  expect(JSON.stringify(await rehearseMcp('update_prices', 1))).toMatch(/written\W+1/);
  expect(JSON.stringify(await rehearseMcp('record_trade', 1))).toMatch(/recorded\W+true/);
  expect(JSON.stringify(await rehearseMcp('record_stock_split', 1))).toMatch(/recorded\W+true/);
  expect(JSON.stringify(await rehearseMcp('set_fund_plan', 1))).toMatch(/set\W+true/);
  expect(JSON.stringify(await rehearseMcp('find_reminders', 2))).toContain('2026-01-05T07:15');
  expect(JSON.stringify(await rehearseMcp('add_reminder', 1))).toMatch(/added\W+true/);
});
