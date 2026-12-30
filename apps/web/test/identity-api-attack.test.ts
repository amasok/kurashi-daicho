// identity の API の、すべての読む呼び出し。形の違う応答は決まった失敗にし、省ける項目のある応答と
// 本文のない応答は、失敗にしないこと。値は架空のもの
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IdentityApi } from '../src/contexts/identity/application/ports.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { identityApi } from '../src/contexts/identity/infrastructure/identity-api.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const api = identityApi(httpClient(), {
  vaultKeyWraps: () => Promise.resolve([]),
  deviceLabel: 'other',
});
// 送る値の型 (鍵の種類の印) は、ここでは見ない
const bytes = new Uint8Array(32) as never;
const proof = { deviceId: ID, challenge: bytes, signature: new Uint8Array(64) };
const account = {
  registrationId: ID,
  accountId: ID,
  authKey: bytes,
  recoveryKeyWrap: new Uint8Array(61),
  vault: { id: ID, wrap: new Uint8Array(61) },
  device: null,
};
const assertion = {
  id: 'id',
  clientDataJSON: 'AAAA',
  authenticatorData: 'AAAA',
  signature: 'AAAA',
  userHandle: 'AA',
};

/** 応答の中身を読む呼び出し */
const reading: [string, (api: IdentityApi) => Promise<unknown>][] = [
  ['session', (a) => a.session()],
  ['requestEmailCode', (a) => a.requestEmailCode('hanako@example.com' as never)],
  ['verifyEmailCode', (a) => a.verifyEmailCode(ID, '123456')],
  ['register', (a) => a.register({ ...account, email: 'hanako@example.com' } as never)],
  ['confirmReset', (a) => a.confirmReset(account as never)],
  ['resetStatus', (a) => a.resetStatus()],
  ['openableAccounts', (a) => a.openableAccounts()],
  ['selectAccount', (a) => a.selectAccount(ID)],
  ['standing', (a) => a.standing()],
  ['recoveryKeyWrap', (a) => a.recoveryKeyWrap()],
  ['unlockChallenge', (a) => a.unlockChallenge()],
  ['unlockWithDevice', (a) => a.unlockWithDevice(proof)],
  ['unlockWithAuthKey', (a) => a.unlockWithAuthKey(bytes, null, false)],
  ['passkeys', (a) => a.passkeys()],
  ['passkeyKeyWraps', (a) => a.passkeyKeyWraps()],
  ['passkeyRegistrationChallenge', (a) => a.passkeyRegistrationChallenge()],
  ['requestEmailChangeCode', (a) => a.requestEmailChangeCode('hanako@example.com' as never)],
  ['restoreNeedsEmailCode', (a) => a.restoreNeedsEmailCode()],
  ['security', (a) => a.security()],
  ['passkeyLoginChallenge', (a) => a.passkeyLoginChallenge()],
  ['logInWithPasskey', (a) => a.logInWithPasskey(bytes, assertion)],
  ['deviceStatusChallenge', (a) => a.deviceStatusChallenge()],
  ['deviceStatus', (a) => a.deviceStatus(ID, proof)],
  ['email', (a) => a.email()],
  ['account', (a) => a.account()],
  ['people', (a) => a.people()],
  ['waitingPeople', (a) => a.waitingPeople()],
  ['waitingCount', (a) => a.waitingCount()],
];

afterEach(() => {
  vi.unstubAllGlobals();
});
const answer = (respond: () => Response) => {
  vi.stubGlobal('fetch', () => Promise.resolve(respond()));
};

describe('形の違う応答', () => {
  it.each(reading)('%s は、どれも ApiError の trouble', async (_, call) => {
    for (const body of ['', 'null', '[]', '"ok"', '0', '{}', '{"secret":"in-response"}']) {
      answer(() => new Response(body));
      await expect(call(api)).rejects.toMatchObject({
        name: 'ApiError',
        code: 'trouble',
        message: 'trouble',
      });
    }
  });
});

describe('失敗にしてはいけない応答', () => {
  it('ログインしていなければ、session は null', async () => {
    answer(() => Response.json({ error: 'unauthenticated' }, { status: 401 }));
    expect(await api.session()).toBeNull();
  });

  it('外した端末の答えに、様子がなくても読む', async () => {
    answer(() => Response.json({ status: 'removed' }));
    expect(await api.deviceStatus(ID, proof)).toEqual({ status: 'removed', standing: null });
  });

  it('運営者かどうかを答えないサーバーの答えも読む', async () => {
    answer(() => Response.json({ email: 'hanako@example.com' }));
    expect(await api.account()).toEqual({ email: 'hanako@example.com', isOperator: false });
  });

  it('本文のない 204 で済む呼び出しは、済んだことにする', async () => {
    answer(() => new Response(null, { status: 204 }));
    expect(await api.waitlistOpen()).toBe(true);
    await expect(
      Promise.all([api.logOut(), api.requestReset(), api.joinWaitlist('a@example.com' as never)]),
    ).resolves.toBeDefined();
  });

  it('覚えない端末の null を、そのまま読む', async () => {
    const open = { state: 'open', sessionId: ID, accountId: ID, deviceId: null, expiresAt: 1 };
    answer(() => Response.json(open));
    expect(await api.session()).toEqual(open);
  });
});
