// 画面の application を壊しにいく側のテスト。失敗する応答と、操作やタブの重なり。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiErrorCode } from '../src/contexts/identity/application/ports.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { identityApi } from '../src/contexts/identity/infrastructure/identity-api.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const CODES: ApiErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'unauthenticated',
  'forbidden',
  'proof-rejected',
  'trouble',
  'closed',
];

async function enter(identity: Identity, email = HANAKO) {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
}

async function note(identity: Identity): Promise<string> {
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  await identity.recoveryKeySaved();
  return view.text;
}

async function signUp(identity: Identity, remember = true): Promise<string> {
  await enter(identity);
  const text = await note(identity);
  await identity.register(text.slice(-4), remember);
  expect(identity.state().view.screen).toBe('open');
  return text;
}

describe('失敗する応答', () => {
  const methods = [
    'session',
    'unlockChallenge',
    'unlockWithDevice',
    'deviceStatusChallenge',
    'deviceStatus',
  ] as const;

  it.each(methods.flatMap((method) => CODES.map((code) => [method, code] as const)))(
    '覚えた端末の鍵は、%s が %s でも消さない',
    async (method, code) => {
      const browser = new FakeBrowser();
      const { server, store } = browser;
      await signUp(await browser.open());
      const device = store.current;
      server.session = null;
      server.fail(method, code);
      const identity = await browser.open();
      identity.signIn();
      server.fail(method, code);
      await enter(identity);

      expect(store.current).toBe(device);
    },
  );

  it.each(CODES)('登録の応答が %s でも、次も同じ内容を送る', async (code) => {
    const browser = new FakeBrowser();
    const { server } = browser;
    const identity = await browser.open();
    await enter(identity);
    const text = await note(identity);
    server.fail('register', code);
    await identity.register(text.slice(-4), true);
    if (identity.state().view.screen === 'entry') await enter(identity);
    else await identity.retryRegistration();

    expect(identity.state().view.screen).toBe('open');
    expect(server.registrations.at(-1)?.recoveryKeyWrap).toBeDefined();
    expect(server.accounts.size).toBe(1);
    await identity.signOut();
    await enter(identity);
    await identity.unlockWithRecoveryKey(text, true);
    expect(identity.state().view.screen).toBe('open');
  });
});

describe('二度押しと重なり', () => {
  it('登録と「開く」を続けて押しても、1 回だけ送る', async () => {
    const browser = new FakeBrowser();
    const { server } = browser;
    const identity = await browser.open();
    await Promise.all([identity.requestCode(HANAKO), identity.requestCode(HANAKO)]);
    expect(server.calls.filter((name) => name === 'requestEmailCode')).toHaveLength(1);
    await Promise.all([identity.verifyCode(CODE), identity.verifyCode(CODE)]);
    expect(identity.state().problem).toBeNull();
    expect(server.calls.filter((name) => name === 'verifyEmailCode')).toHaveLength(1);
    const text = await note(identity);
    await Promise.all([
      identity.register(text.slice(-4), true),
      identity.register(text.slice(-4), false),
      identity.retryRegistration(),
    ]);
    expect(server.calls.filter((name) => name === 'register')).toHaveLength(1);

    await identity.signOut();
    await enter(identity);
    await Promise.all([
      identity.unlockWithRecoveryKey(text, true),
      identity.unlockWithRecoveryKey(text, false),
    ]);
    expect(server.calls.filter((name) => name === 'unlockWithAuthKey')).toHaveLength(1);
  });

  it('2 つのタブで同じアドレスを登録しようとしても、アカウントは 1 つで、置く鍵もそのもの', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const first = await browser.open();
    const second = await browser.open();
    await enter(first);
    const one = await note(first);
    await enter(second);
    const two = await note(second);

    await Promise.all([first.register(one.slice(-4), true), second.register(two.slice(-4), true)]);
    await browser.idle();

    expect(server.accounts.size).toBe(1);
    expect(store.current?.accountId).toBe(server.accounts.get(HANAKO)?.id);
    expect(store.candidate).toBeNull();
    expect(second.state().view.screen).not.toBe('open');
  });

  it('「開く」の途中でほかのタブがログアウトしたら、開かず、鍵もサーバーのセッションも残さない', async () => {
    const browser = new FakeBrowser();
    const { server, store } = browser;
    const text = await signUp(await browser.open());
    server.session = null;
    const other = await browser.open();
    await store.clear();
    const identity = await browser.open();
    await enter(identity);
    server.calls.length = 0;
    const release = server.hold('unlockWithAuthKey');
    const unlocking = identity.unlockWithRecoveryKey(text, true);
    await vi.waitFor(() => {
      expect(server.calls).toContain('unlockWithAuthKey');
    });
    const leaving = other.signOut();
    // 一瞬でも、中身の画面にしない
    const shown: string[] = [];
    identity.subscribe(() => shown.push(identity.state().view.screen));
    release();
    await Promise.all([unlocking, leaving]);
    await browser.idle();

    expect(shown).not.toContain('open');
    expect(identity.state().view.screen).not.toBe('open');
    expect(store).toMatchObject({ current: null, candidate: null, logoutPending: false });
    expect(server.session).toBeNull();
  });
});

describe('API の応答の形', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const api = (status: number, body: string) => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response(status === 204 ? null : body, { status })),
    );
    return identityApi(httpClient(), {
      vaultKeyWraps: () => Promise.resolve([]),
      deviceLabel: 'other',
    });
  };

  it.each([
    [500, '<!doctype html><p>error</p>', 'trouble'],
    [502, '', 'trouble'],
    [429, '<html>rate limited</html>', 'trouble'],
    [429, '{"error":"too_many_requests"}', 'too-many-requests'],
    [404, '<html></html>', 'closed'],
    [403, '{"error":"__proto__"}', 'trouble'],
    [403, '{"error":"constructor"}', 'trouble'],
  ])('%i %s は %s', async (status, body, code) => {
    await expect(api(status, body).logOut()).rejects.toMatchObject({ code });
  });

  it.each([429, 500, 503])('%i を「セッションがない」にしない', async (status) => {
    await expect(api(status, '').session()).rejects.toMatchObject({ code: 'trouble' });
  });

  it.each(['<!doctype html>', '', '{}', '{"state":"open"}'])(
    '200 で %j が返っても、セッションの有無を決めつけない',
    async (body) => {
      await expect(api(200, body).session()).rejects.toThrow();
    },
  );
});
