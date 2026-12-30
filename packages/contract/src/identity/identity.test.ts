import { describe, expect, it } from 'vitest';
import { accepts, bytes, ID, KEY, OTHER, PUBLIC_KEY, without, WRAP } from '../test-support.ts';
import {
  accountResponseSchema,
  addPasskeyRequestSchema,
  confirmResetRequestSchema,
  deviceStatusRequestSchema,
  deviceStatusResponseSchema,
  logInWithPasskeyRequestSchema,
  newDeviceSchema,
  passkeysResponseSchema,
  peopleResponseSchema,
  registerRequestSchema,
  securityResponseSchema,
  sessionResponseSchema,
  unlockWithAuthKeyRequestSchema,
  verifyEmailCodeRequestSchema,
} from './index.ts';

const device = { id: ID, publicKey: PUBLIC_KEY, label: 'mac' };
const signature = bytes(64);
const account = {
  registrationId: ID,
  accountId: OTHER,
  authKey: KEY,
  recoveryKeyWrap: WRAP,
  vault: { id: ID, keyWrap: WRAP },
  device,
};

describe('メールのコード', () => {
  it.each(['12345', '1234567', '１２３４５６', '12345a', ' 123456', '123456\n', '-12345'])(
    '6 桁の半角の数字でない %j は断る',
    (code) => {
      expect(accepts(verifyEmailCodeRequestSchema, { requestId: ID, code })).toBe(false);
    },
  );

  it('0 で始まるコードを、文字のまま受け取る', () => {
    expect(verifyEmailCodeRequestSchema.parse({ requestId: ID, code: '000001' }).code).toBe(
      '000001',
    );
    expect(accepts(verifyEmailCodeRequestSchema, { requestId: ID, code: 100_001 })).toBe(false);
  });
});

describe('登録と作り直し', () => {
  it('アドレスは 320 文字まで。作り直しでは受け取らない', () => {
    const email = (length: number) => ({ ...account, email: 'a'.repeat(length) });
    expect(accepts(registerRequestSchema, email(320))).toBe(true);
    expect(accepts(registerRequestSchema, email(321))).toBe(false);
    expect(accepts(confirmResetRequestSchema, account)).toBe(true);
    expect(accepts(confirmResetRequestSchema, email(10))).toBe(false);
  });

  it('覚えない端末は null と書く。書き忘れとは分ける', () => {
    expect(accepts(confirmResetRequestSchema, { ...account, device: null })).toBe(true);
    expect(accepts(confirmResetRequestSchema, without(account, 'device'))).toBe(false);
  });

  it('端末の公開鍵は、圧縮しない点だけ。種類は、決めた言葉だけ', () => {
    expect(accepts(newDeviceSchema, device)).toBe(true);
    const compressed = `Ag${PUBLIC_KEY.slice(2)}`;
    expect(accepts(newDeviceSchema, { ...device, publicKey: compressed })).toBe(false);
    // 人の名前が入らないようにする
    expect(accepts(newDeviceSchema, { ...device, label: '花子の iPhone' })).toBe(false);
  });

  it.each(['accountKey', 'recoveryKey', 'privateKey'])('知らない項目の %s は断る', (name) => {
    expect(accepts(confirmResetRequestSchema, { ...account, [name]: KEY })).toBe(false);
    expect(
      accepts(confirmResetRequestSchema, { ...account, vault: { ...account.vault, [name]: KEY } }),
    ).toBe(false);
  });
});

describe('鍵を開く', () => {
  const request = { authKey: KEY, device: null };

  it('退会の取り消しは、はっきり true と書いたときだけ', () => {
    expect(unlockWithAuthKeyRequestSchema.parse(request)).not.toHaveProperty('cancelWithdrawal');
    expect(accepts(unlockWithAuthKeyRequestSchema, { ...request, cancelWithdrawal: true })).toBe(
      true,
    );
    for (const cancelWithdrawal of [false, 'true', 1, null]) {
      expect(accepts(unlockWithAuthKeyRequestSchema, { ...request, cancelWithdrawal })).toBe(false);
    }
  });

  it('鍵待ちと、開いたセッションを取り違えない', () => {
    const open = { state: 'open', sessionId: ID, accountId: ID, deviceId: null, expiresAt: 1 };
    expect(accepts(sessionResponseSchema, open)).toBe(true);
    // 端末の ID がないのは、覚えない端末ではなく、壊れた応答
    expect(accepts(sessionResponseSchema, without(open, 'deviceId'))).toBe(false);
    expect(accepts(sessionResponseSchema, { ...open, state: 'key-pending' })).toBe(false);
    expect(accepts(sessionResponseSchema, { ...open, token: 'secret' })).toBe(false);
  });
});

describe('端末の様子', () => {
  const request = { accountId: ID, deviceId: ID, challenge: KEY, signature };
  const standing = { detached: null, previousDeletedAt: null, reset: null };

  it('アカウントの様子は、頼まれたときだけ返す', () => {
    expect(deviceStatusRequestSchema.parse(request)).not.toHaveProperty('withStanding');
    expect(accepts(deviceStatusRequestSchema, { ...request, withStanding: true })).toBe(true);
    expect(accepts(deviceStatusRequestSchema, { ...request, withStanding: false })).toBe(false);
  });

  // `removed` と読むと、端末のデータを消す
  it('知らない様子や、書き方の違う様子を、外されたとは読まない', () => {
    expect(accepts(deviceStatusResponseSchema, { status: 'removed' })).toBe(true);
    expect(accepts(deviceStatusResponseSchema, { status: 'active', standing })).toBe(true);
    for (const status of ['Removed', 'unknown', '', null, undefined, false]) {
      expect(accepts(deviceStatusResponseSchema, { status })).toBe(false);
    }
  });
});

describe('パスキー', () => {
  const passkey = { id: bytes(16), clientDataJSON: 'AAAA', attestationObject: 'AAAA' };
  const request = { authKey: KEY, challenge: KEY, passkey, label: 'external', keyWrap: null };

  // PRF の出力は鍵のもとなので、サーバーに届いてはいけない
  it('認証器の応答に PRF の結果が付いていたら断る', () => {
    const extra = { clientExtensionResults: { prf: { results: { first: KEY } } } };
    expect(accepts(addPasskeyRequestSchema, request)).toBe(true);
    expect(accepts(addPasskeyRequestSchema, { ...request, ...extra })).toBe(false);
    expect(
      accepts(addPasskeyRequestSchema, { ...request, passkey: { ...passkey, ...extra } }),
    ).toBe(false);
    const assertion = {
      ...{ id: passkey.id, clientDataJSON: 'AAAA', authenticatorData: 'AAAA' },
      ...{ signature: 'AAAA', userHandle: 'AA' },
    };
    const login = { challenge: KEY, passkey: assertion };
    expect(accepts(logInWithPasskeyRequestSchema, login)).toBe(true);
    expect(
      accepts(logInWithPasskeyRequestSchema, { ...login, passkey: { ...assertion, ...extra } }),
    ).toBe(false);
  });

  it('鍵を開けないパスキーは null と書く。書き忘れとは分ける', () => {
    expect(accepts(addPasskeyRequestSchema, { ...request, keyWrap: WRAP })).toBe(true);
    expect(accepts(addPasskeyRequestSchema, without(request, 'keyWrap'))).toBe(false);
  });

  it.each([
    [15, false],
    [16, true],
    [1023, true],
    [1024, false],
  ])('ID が %i バイトなら %s', (length, accepted) => {
    const changed = { ...request, passkey: { ...passkey, id: bytes(length) } };
    expect(accepts(addPasskeyRequestSchema, changed)).toBe(accepted);
  });
});

describe('一覧の応答', () => {
  it('知らない種類の端末とパスキーがあっても、一覧は読める', () => {
    const listed = { id: ID, label: 'watch', lastUsedAt: 1, signedIn: true };
    const recoveryKey = { createdAt: 1 };
    expect(accepts(securityResponseSchema, { recoveryKey, devices: [listed] })).toBe(true);
    const passkeys = [{ id: bytes(16), label: 'watch', createdAt: 1, opensKeys: false }];
    expect(accepts(passkeysResponseSchema, { rpId: 'example.com', passkeys })).toBe(true);
  });

  it('運営者かどうかを答えない、前のサーバーの応答も読める', () => {
    const { data } = accountResponseSchema.safeParse({ email: 'hanako@example.com' });
    expect(data).toEqual({ email: 'hanako@example.com' });
  });

  it('外せない人は null と書く。上限のない応答は断る', () => {
    const person = { email: 'a@example.com', addedBy: 'none', state: 'using', removableId: null };
    expect(accepts(peopleResponseSchema, { people: [person], limit: 1 })).toBe(true);
    expect(
      accepts(peopleResponseSchema, { people: [without(person, 'removableId')], limit: 1 }),
    ).toBe(false);
    expect(accepts(peopleResponseSchema, { people: [], limit: 0 })).toBe(false);
  });
});
