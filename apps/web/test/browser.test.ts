import { IDENTITY_ROUTES, urlOf } from '@torisetsu/contract/routes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceLabel } from '../src/contexts/identity/infrastructure/browser.ts';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('端末の種類', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', 5, 'iphone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5, 'ipad'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 0, 'mac'],
    ['Mozilla/5.0 (Linux; Android 16; K)', 5, 'android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0, 'windows'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', 0, 'chromeos'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 0, 'linux'],
    ['', 0, 'other'],
  ])('%s (%i) は %s', (userAgent, maxTouchPoints, label) => {
    expect(deviceLabel({ userAgent, maxTouchPoints })).toBe(label);
  });
});

it.each([
  [[], ''],
  [[0], 'AA'],
  [[251, 255], '-_8'],
  [[0, 16, 131], 'ABCD'],
  [[255, 254, 253, 252], '__79_A'],
])('base64url: %j', (bytes, text) => {
  expect(toBase64Url(Uint8Array.from(bytes))).toBe(text);
  expect([...fromBase64Url(text)]).toEqual(bytes);
});

it('1 日の上限で断られたら、少し待てばよい失敗と区別する', async () => {
  const refuse = (error: string) => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error }, { status: 429 })));
    return httpClient().post(urlOf(IDENTITY_ROUTES.requestEmailCode));
  };
  await expect(refuse('daily_limit_reached')).rejects.toMatchObject({ code: 'daily-limit' });
  await expect(refuse('too_many_requests')).rejects.toMatchObject({ code: 'too-many-requests' });
});

it('200 で返った HTML を、済んだことにしない', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('<!doctype html>')));
  await expect(httpClient().post(urlOf(IDENTITY_ROUTES.logOut))).rejects.toMatchObject({
    code: 'trouble',
  });
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 204 })));
  await expect(httpClient().post(urlOf(IDENTITY_ROUTES.logOut))).resolves.toBeUndefined();
});
