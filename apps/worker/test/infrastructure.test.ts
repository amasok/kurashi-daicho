import { parseEmailAddress } from '@torisetsu/domain/identity';
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { clientKey } from '../src/app/guards.ts';
import worker from '../src/app/index.ts';
import { readEmailKeys, readEmailLimits, readPasskeySettings } from '../src/app/settings.ts';
import {
  type EmailKeys,
  emailProtector,
} from '../src/contexts/identity/infrastructure/email-protector.ts';
import { ALLOWED, Browser, captureMail, count, register, Server } from './support/client.ts';

const email = parseEmailAddress(ALLOWED) ?? expect.fail('アドレスが読めない');
const key = (fill: number) => new Uint8Array(32).fill(fill);
const base64 = (fill: number) => key(fill).toBase64();

describe('メールアドレスの暗号化', () => {
  const keys: EmailKeys = { lookup: key(1), code: key(2), encryption: new Map([[1, key(3)]]) };

  it('アカウントの ID と鍵の版が合うときだけ開ける', async () => {
    const encrypted = await emailProtector(keys).encrypt(email, 'account-1');
    expect(await emailProtector(keys).decrypt(encrypted, 'account-1')).toBe(ALLOWED);
    await expect(emailProtector(keys).decrypt(encrypted, 'account-2')).rejects.toThrow();
    const sameKey = { ...keys, encryption: new Map([[2, key(3)]]) };
    const moved = { ...encrypted, keyVersion: 2 };
    await expect(emailProtector(sameKey).decrypt(moved, 'account-1')).rejects.toThrow();
  });

  it('アカウントのものと、画面から足した人のものは、入れ替えて開けない', async () => {
    const protector = emailProtector(keys);
    const [own, allowed] = [
      await protector.encrypt(email, 'same'),
      await protector.encryptAllowed(email, 'same'),
    ];
    expect(await protector.decryptAllowed(allowed, 'same')).toBe(ALLOWED);
    await expect(protector.decryptAllowed(allowed, 'other')).rejects.toThrow();
    await expect(protector.decryptAllowed(own, 'same')).rejects.toThrow();
    await expect(protector.decrypt(allowed, 'same')).rejects.toThrow();
  });

  it('同じアドレスでも、暗号文は毎回違う', async () => {
    const protector = emailProtector(keys);
    const [a, b] = [await protector.encrypt(email, 'a'), await protector.encrypt(email, 'a')];
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('鍵を足すと新しい版で暗号化し、古い版の暗号文も開ける', async () => {
    const old = await emailProtector(keys).encrypt(email, 'a');
    const rotated = { ...keys, encryption: new Map([...keys.encryption, [2, key(4)]]) };
    const fresh = await emailProtector(rotated).encrypt(email, 'a');
    expect([old.keyVersion, fresh.keyVersion]).toEqual([1, 2]);
    expect(await emailProtector(rotated).decrypt(old, 'a')).toBe(ALLOWED);
    expect(await emailProtector(rotated).decrypt(fresh, 'a')).toBe(ALLOWED);
  });

  it('コードの HMAC は、申し込みの ID ごとに違う', async () => {
    const protector = emailProtector(keys);
    const hmacs = await Promise.all([
      protector.codeHmac('a', '123456'),
      protector.codeHmac('b', '123456'),
      protector.codeHmac('a', '123457'),
    ]);
    expect(new Set(hmacs).size).toBe(3);
  });
});

describe('設定', () => {
  const good = {
    ...env,
    EMAIL_LOOKUP_KEY: base64(1),
    EMAIL_CODE_KEY: base64(2),
    EMAIL_ENCRYPTION_KEYS: `2:${base64(4)}, 1:${base64(3)}`,
  };

  it('鍵を読む', () => {
    expect([...readEmailKeys(good).encryption.keys()]).toEqual([2, 1]);
  });

  it.each([
    { EMAIL_LOOKUP_KEY: undefined },
    { EMAIL_LOOKUP_KEY: '' },
    { EMAIL_CODE_KEY: new Uint8Array(31).toBase64() },
    { EMAIL_CODE_KEY: '!!!' },
    { EMAIL_CODE_KEY: base64(1) },
    { EMAIL_ENCRYPTION_KEYS: undefined },
    { EMAIL_ENCRYPTION_KEYS: base64(3) },
    { EMAIL_ENCRYPTION_KEYS: `0:${base64(3)}` },
    { EMAIL_ENCRYPTION_KEYS: `1:${base64(3)},1:${base64(4)}` },
    { EMAIL_ENCRYPTION_KEYS: `1:${base64(1)}` },
  ])('鍵がない・短い・使い回しなら動かさず、値を例外に入れない: %o', (overrides) => {
    const read = () => readEmailKeys({ ...good, ...overrides } as Env);
    expect(read).toThrow(/^(?:invalid setting: [A-Z_]+|email keys must differ)$/);
  });

  it.each([undefined, '', '0', '-1', '1.5', '1e3', 'NaN'])('送信数の上限 %j を断る', (value) => {
    const settings = { ...env, EMAIL_DAILY_LIMIT: value } as unknown as Env;
    expect(() => readEmailLimits(settings)).toThrow('invalid setting: EMAIL_DAILY_LIMIT');
  });

  it('鍵がなければ、申し込みを受け付けない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sent = captureMail();
    const browser = new Browser(new Server({ EMAIL_LOOKUP_KEY: undefined }));
    const response = await browser.post('/api/identity/email-codes', { email: ALLOWED });
    expect(response.status).toBe(500);
    expect(sent).toEqual([]);
  });
});

describe('パスキーの設定', () => {
  const RP_ID = 'torisetsu.example';
  const read = (vars: Partial<Record<keyof Env, unknown>>) =>
    readPasskeySettings({ APP_ENV: 'production', PASSKEY_RP_ID: RP_ID, ...vars } as Env);

  it('rp.id と同じ https の origin だけを受け付ける。手元だけは localhost も使える', () => {
    const own = `https://${RP_ID}`;
    expect(read({ PASSKEY_ORIGINS: own })).toEqual({ rpId: RP_ID, origins: [own] });
    for (const origins of [
      undefined,
      '',
      `http://${RP_ID}`,
      `https://sub.${RP_ID}`,
      `${own},https://evil.example`,
      'http://localhost:8787',
    ]) {
      expect(() => read({ PASSKEY_ORIGINS: origins })).toThrow('PASSKEY_ORIGINS');
    }
    expect(() => read({ PASSKEY_RP_ID: '', PASSKEY_ORIGINS: 'https://' })).toThrow('PASSKEY_RP_ID');
    const local = { APP_ENV: 'local', PASSKEY_RP_ID: 'localhost' };
    expect(read({ ...local, PASSKEY_ORIGINS: 'http://localhost:8787' }).origins).toHaveLength(1);
    expect(() => read({ ...local, PASSKEY_ORIGINS: 'http://evil.example:80' })).toThrow();
  });
});

describe('メールの送信', () => {
  const deployed = { RESEND_API_KEY: 'test-key', EMAIL_SENDER: 'torisetsu@example.com' };

  it('手元では、自分の端末の受け皿にだけ送る', async () => {
    const sent = captureMail();
    await new Browser(new Server(deployed)).requestCode(ALLOWED);
    expect(sent.map(({ url }) => url)).toEqual(['http://127.0.0.1:8791/emails']);
    expect(sent[0]?.headers.has('Authorization')).toBe(false);
  });

  it.each(['development', 'production'])('%s では Resend に送る', async (APP_ENV) => {
    const sent = captureMail();
    await new Browser(new Server({ ...deployed, APP_ENV })).requestCode(ALLOWED);
    expect(sent.map(({ url }) => url)).toEqual(['https://api.resend.com/emails']);
    expect(sent[0]?.headers.get('Authorization')).toBe('Bearer test-key');
    expect(sent[0]?.body).toMatchObject({ from: deployed.EMAIL_SENDER, to: [ALLOWED] });
  });

  it.each([
    { APP_ENV: 'development', RESEND_API_KEY: undefined },
    { APP_ENV: 'production', RESEND_API_KEY: '' },
    { APP_ENV: 'production', EMAIL_SENDER: undefined },
    { APP_ENV: undefined, RESEND_API_KEY: undefined },
  ])('設定が欠けていれば、どこにも送らずに失敗する: %o', async (overrides) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sent = captureMail();
    await new Browser(new Server({ ...deployed, ...overrides })).requestCode(ALLOWED);
    expect(sent).toEqual([]);
    expect(log.mock.calls).toEqual([['mail_failed']]);
  });

  it('手元でなければ、http の localhost からの書き込みを断る', async () => {
    const localhost = { Origin: 'http://localhost:5173' };
    const post = (APP_ENV: string) =>
      new Browser(new Server({ APP_ENV })).post('/api/identity/logout', {}, localhost);
    expect((await post('local')).status).toBe(204);
    expect((await post('development')).status).toBe(403);
    expect((await post('production')).status).toBe(403);
  });
});

describe('片付け', () => {
  it('期限の切れた行だけを消す', async () => {
    const sent = captureMail();
    const server = new Server();
    const { browser } = await register(server, sent);
    await browser.statusChallenge();
    await new Browser(server).requestCode(ALLOWED);
    const run = (scheduledTime: number) =>
      worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), env);
    const counts = async () => ({
      sessions: await count('sessions'),
      codes: await count('email_codes'),
      challenges: await count('challenges'),
      sends: await count('email_sends'),
    });

    await run(server.time);
    expect(await counts()).toEqual({ sessions: 2, codes: 2, challenges: 1, sends: 6 });
    await run(server.time + 24 * 3_600_000);
    // 残るのは、30 日のセッションと、1 か月の送信数
    expect(await counts()).toEqual({ sessions: 1, codes: 0, challenges: 0, sends: 1 });
    await run(server.time + 31 * 24 * 3_600_000);
    expect(await counts()).toEqual({ sessions: 0, codes: 0, challenges: 0, sends: 0 });
    expect(await count('accounts')).toBe(1);
  });
});

describe('接続元', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:0DB8:0001:2::1', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['2001:db8:1:2::', '2001:db8:1:2'],
    ['::1', '0:0:0:0'],
    [undefined, 'unknown'],
  ])('%s は %s と数える', (ip, expected) => {
    expect(clientKey(ip)).toBe(expected);
  });
});
