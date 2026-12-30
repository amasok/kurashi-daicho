// 保管庫の鍵の包みを受け取るところ。値は架空のもの
import { afterEach, expect, it, vi } from 'vitest';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { identityApi } from '../src/contexts/identity/infrastructure/identity-api.ts';
import { listVaultKeyWraps } from '../src/contexts/vault/infrastructure/vault-api.ts';

const wrap = Uint8Array.from({ length: 61 }, (_, index) => (index === 0 ? 1 : index));
const vault = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'personal',
  keyVersion: 1,
  keyWrap: toBase64Url(wrap),
};

afterEach(() => {
  vi.unstubAllGlobals();
});
const answer = (respond: () => Response) => {
  const fetching = vi.fn<(path: string) => Promise<Response>>(() =>
    Promise.resolve().then(respond),
  );
  vi.stubGlobal('fetch', fetching);
  return fetching;
};
const list = () => listVaultKeyWraps(httpClient().get, fromBase64Url);

it('包みを、バイト列にして渡す', async () => {
  const fetching = answer(() => Response.json({ vaults: [vault] }));
  expect(await list()).toEqual([{ id: vault.id, kind: 'personal', keyVersion: 1, wrap }]);
  expect(fetching.mock.calls[0]?.[0]).toBe('/api/vault/key-wraps');
});

// 保管庫がないと読むと、中身がなくなったように見える
it.each([
  [
    'つながらない',
    () => {
      throw new TypeError('network');
    },
    'unreachable',
  ],
  [
    'ログインが切れた',
    () => Response.json({ error: 'unauthenticated' }, { status: 401 }),
    'unauthenticated',
  ],
  ['機能が切', () => Response.json({ error: 'not_found' }, { status: 404 }), 'closed'],
  ['サーバーの失敗', () => new Response('<html>', { status: 503 }), 'trouble'],
  ['API でないページ', () => new Response('<html>'), 'trouble'],
] satisfies [string, () => Response, string][])(
  '%sなら、空の一覧にせず、%s の失敗にする',
  async (_, respond, code) => {
    answer(respond);
    await expect(list()).rejects.toMatchObject({ name: 'ApiError', code });
  },
);

it.each([
  ['1 つだけ壊れている', { vaults: [vault, { ...vault, keyWrap: 'AAAA' }] }],
  ['鍵の版がない', { vaults: [{ ...vault, keyVersion: undefined }] }],
  ['一覧がない', {}],
  ['中身がない', null],
])('%s応答は、読めた分だけを返さずに断る', async (_, body) => {
  answer(() => Response.json(body));
  await expect(list()).rejects.toThrow();
});

it('identity の API は、形の違う応答も ApiError にし、中身を例外に入れない', async () => {
  const api = identityApi(httpClient(), {
    vaultKeyWraps: () => Promise.resolve([]),
    deviceLabel: 'other',
  });
  answer(() => Response.json({ status: 'secret-in-response', email: 1 }));
  const calls = [
    api.session(),
    api.standing(),
    api.recoveryKeyWrap(),
    api.passkeys(),
    api.security(),
    api.account(),
    api.people(),
    api.unlockChallenge(),
    api.openableAccounts(),
  ];
  for (const failed of await Promise.allSettled(calls)) {
    expect(failed).toMatchObject({
      status: 'rejected',
      reason: { name: 'ApiError', code: 'trouble', message: 'trouble' },
    });
  }
});
