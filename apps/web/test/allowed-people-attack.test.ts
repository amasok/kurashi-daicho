// 「使える人」を足す途中の失敗。画面の状態と、使った鍵が残らないことを確かめる
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { View } from '../src/contexts/identity/index.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { identityApi } from '../src/contexts/identity/infrastructure/identity-api.ts';
import { CODE, FakeAuthenticator, FakeBrowser } from './support/fakes.ts';

const ADDED = 'added@example.com';

async function operator() {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  await identity.requestCode('hanako@example.com');
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  const { text } = view as Extract<View, { screen: 'recovery-key' }>;
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), true);
  await identity.createPasskey();
  const { server } = browser;
  server.isOperator = true;
  const add = async () => {
    await identity.people.add(ADDED);
    await identity.keys.open('passkey');
  };
  const keysLeft = () =>
    [...server.authKeys, ...authenticator.outputs].some((value) =>
      value.some((byte) => byte !== 0),
    );
  return { identity, server, add, keysLeft };
}

const calls = (server: { calls: readonly string[] }, name: string) =>
  server.calls.filter((call) => call === name).length;

describe('足す途中の失敗', () => {
  it('応答も、確かめの一覧も届かなければ、鍵を開く画面に残る。もう一度押すと、もう使えると伝える', async () => {
    const { identity, server, add, keysLeft } = await operator();
    server.lose('addPerson');
    server.fail('people');
    await add();
    expect(identity.state()).toMatchObject({
      ...{ view: { screen: 'key-unlock' }, problem: 'unreachable', notice: null },
    });
    await identity.keys.open('passkey');
    expect(identity.state()).toMatchObject({
      ...{ view: { screen: 'open' }, problem: 'already-listed', notice: null },
    });
    expect(server.added.size).toBe(1);
    expect(keysLeft()).toBe(false);
  });

  it.each(['daily-limit', 'forbidden', 'people-full'] as const)(
    '%s は、一覧に戻って伝える',
    async (code) => {
      const { identity, server, add, keysLeft } = await operator();
      server.fail('addPerson', code);
      await add();
      expect(identity.state()).toMatchObject({
        ...{ view: { screen: 'open' }, problem: code, notice: null },
      });
      expect(keysLeft()).toBe(false);
    },
  );

  it.each(['trouble', 'too-many-requests'] as const)(
    '%s は、鍵を開く画面に残り、もう一度押せば足せる',
    async (code) => {
      const { identity, server, add } = await operator();
      server.fail('addPerson', code);
      await add();
      expect(identity.state()).toMatchObject({ view: { screen: 'key-unlock' }, problem: code });
      await identity.keys.open('passkey');
      expect(identity.state().notice).toBe('person-added');
    },
  );

  it('鍵の証しが断られたら、鍵を開く画面に残り、足したとは伝えない', async () => {
    const { identity, server, add, keysLeft } = await operator();
    server.fail('addPerson', 'proof-rejected');
    await add();
    expect(identity.state()).toMatchObject({
      ...{ view: { screen: 'key-unlock' }, problem: 'key-not-changed', notice: null },
    });
    expect(server.added.size).toBe(0);
    expect(keysLeft()).toBe(false);
  });

  it('送っている間に何度押しても、送るのは 1 回', async () => {
    const { identity, server } = await operator();
    await identity.people.add(ADDED);
    const release = server.hold('addPerson');
    const first = identity.keys.open('passkey');
    const second = identity.keys.open('passkey');
    identity.people.leave();
    release();
    await Promise.all([first, second]);
    expect(calls(server, 'addPerson')).toBe(1);
    expect(identity.state().notice).toBe('person-added');
  });

  it('外す応答が届かなくても、もう一度押すと済む', async () => {
    const { identity, server, add } = await operator();
    await add();
    const [id = ''] = server.added.keys();
    server.lose('removePerson');
    expect(await identity.people.remove(id)).toBe('unreachable');
    expect(await identity.people.remove(id)).toBeNull();
  });
});

describe('API の失敗の受け取り方', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const api = identityApi(httpClient(), {
    vaultKeyWraps: () => Promise.resolve([]),
    deviceLabel: 'iphone',
  });
  const answer = (status: number, body: unknown) =>
    vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(Response.json(body, { status })));

  it.each([
    ['not_found', 404, 'forbidden'],
    ['daily_limit_reached', 429, 'daily-limit'],
    ['person_in_use', 409, 'person-in-use'],
  ])('%s を、決まった失敗にする', async (error, status, code) => {
    answer(status, { error });
    const key = new Uint8Array(32) as Parameters<typeof api.addPerson>[0];
    for (const call of [
      () => api.people(),
      () => api.addPerson(key, ADDED),
      () => api.removePerson(crypto.randomUUID()),
    ]) {
      await expect(call()).rejects.toMatchObject({ code });
    }
  });

  it('運営者かどうかを答えないサーバーでは、運営者にしない', async () => {
    answer(200, { email: ADDED });
    expect(await api.account()).toEqual({ email: ADDED, isOperator: false });
  });

  it('知らない形の一覧は、受け取らない', async () => {
    answer(200, { people: [{ email: ADDED, addedBy: 'root', state: 'using' }], limit: 3 });
    await expect(api.people()).rejects.toThrow();
  });
});
