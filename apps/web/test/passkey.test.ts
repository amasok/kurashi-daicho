import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { browserAuthenticator } from '../src/contexts/identity/infrastructure/authenticator.ts';
import { toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { httpClient } from '../src/contexts/identity/infrastructure/http.ts';
import { identityApi } from '../src/contexts/identity/infrastructure/identity-api.ts';
import { CODE, FakeAuthenticator, FakeBrowser, type FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity) {
  await identity.requestCode(HANAKO);
  await identity.verifyCode(CODE);
}

/** 登録して、パスキーを勧める画面まで進む */
async function signUp(
  authenticator = new FakeAuthenticator(),
  { remember = true, server }: { remember?: boolean; server?: FakeServer } = {},
) {
  const browser = new FakeBrowser(server, authenticator);
  const identity = await browser.open();
  await enter(identity);
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), remember);
  expect(viewOf(identity, 'passkey-setup')).toMatchObject({
    from: 'registration',
    remembered: remember,
  });
  return { browser, server: browser.server, authenticator, identity, recoveryKey: text };
}

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

describe('パスキーを作る', () => {
  it.each([
    ['on-create', ['create']],
    ['on-get', ['create', 'get']],
  ] as const)('PRF の出力が %s で返れば、鍵も開けるようにする', async (prf, asked) => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = prf;
    const { identity, server } = await signUp(authenticator);
    await identity.createPasskey();
    viewOf(identity, 'open');
    expect(authenticator.asked).toEqual(asked);
    expect([...server.passkeys.values()].map(({ keyWrap }) => keyWrap?.length)).toEqual([61]);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
    expect(await identity.passkeys()).toMatchObject([{ opensKeys: true }]);
  });

  it('PRF が使えなければ、ログインだけに使えることを伝える', async () => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = 'none';
    const { identity, server } = await signUp(authenticator);
    await identity.createPasskey();
    viewOf(identity, 'passkey-login-only');
    expect([...server.passkeys.values()]).toMatchObject([{ keyWrap: null }]);
    await identity.leavePasskeySetup();
    expect(viewOf(identity, 'open').connection).toBe('online');
  });

  it('やめても元の画面に残り、作り直せて、あとにすることもできる', async () => {
    const { identity, authenticator, server } = await signUp();
    authenticator.fail('create');
    await identity.createPasskey();
    expect(identity.state()).toMatchObject({
      view: { screen: 'passkey-setup', started: false },
      problem: 'passkey-cancelled',
      busy: false,
    });
    await identity.leavePasskeySetup();
    viewOf(identity, 'open');
    expect(server.passkeys.size).toBe(0);
  });

  it('作った後の確かめをやめたら、作り直さずに続きから確かめる', async () => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = 'on-get';
    const { identity, server } = await signUp(authenticator);
    authenticator.fail('get');
    await identity.createPasskey();
    expect(identity.state().view).toMatchObject({ screen: 'passkey-setup', started: true });
    expect(server.passkeys.size).toBe(0);
    await identity.createPasskey();
    viewOf(identity, 'open');
    expect(authenticator.asked).toEqual(['create', 'get', 'get']);
  });

  it('作った後の確かめをやめて去ったら、使えないパスキーを端末に残さない', async () => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = 'on-get';
    const { identity } = await signUp(authenticator);
    authenticator.fail('get');
    await identity.createPasskey();
    await identity.leavePasskeySetup();
    expect(authenticator.passkeys.size).toBe(0);
  });

  it('応答だけが届かなければ、送り直して、足せていたことを知る', async () => {
    const { identity, authenticator, server } = await signUp();
    const session = server.session;
    server.lose('addPasskey');
    await identity.createPasskey();
    expect(identity.state()).toMatchObject({
      view: { screen: 'passkey-setup', started: true },
      problem: 'unreachable',
    });
    server.session = session;
    await identity.createPasskey();
    viewOf(identity, 'open');
    expect([server.passkeys.size, authenticator.asked, authenticator.forgotten]).toEqual([
      1,
      ['create'],
      [],
    ]);
  });

  it('サーバーが断ったら、端末からも消して、作り直せる', async () => {
    const { identity, authenticator, server } = await signUp();
    server.fail('addPasskey', 'passkey-rejected');
    await identity.createPasskey();
    expect(identity.state()).toMatchObject({
      view: { screen: 'passkey-setup', started: false },
      problem: 'passkey-not-added',
    });
    expect(authenticator.passkeys.size).toBe(0);
    await identity.createPasskey();
    viewOf(identity, 'open');
    expect(server.passkeys.size).toBe(1);
  });

  it.each(['too-many-requests', 'forbidden'] as const)(
    '%s ではっきり断られたら、去るときに端末からも消す',
    async (code) => {
      const { identity, server, authenticator } = await signUp();
      server.fail('addPasskey', code);
      await identity.createPasskey();
      await identity.leavePasskeySetup();
      expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
    },
  );

  it('断られても、先に届いた分で足せていたら、端末から消さない', async () => {
    const { identity, server, authenticator } = await signUp();
    const { api } = server;
    // ブラウザが切れた接続の要求を自動で送り直すと、応答は 2 回目のものになる
    const twice = vi.spyOn(server.passkeys, 'has').mockImplementationOnce((id) => {
      const [created] = authenticator.passkeys;
      server.passkeys.set(id, {
        accountId: created?.[1].accountId ?? '',
        attestation: { id, clientDataJSON: '', attestationObject: '' },
        place: 'this-device',
        keyWrap: new Uint8Array(61),
      });
      return true;
    });
    await identity.createPasskey();
    expect(twice).toHaveBeenCalledOnce();
    viewOf(identity, 'open');
    expect((await api.passkeys()).passkeys).toHaveLength(1);
    expect(authenticator.passkeys.size).toBe(1);
  });

  it('作っている途中に、ほかのタブが設定の一覧を開いても、消えない', async () => {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = 'on-get';
    const { browser, identity, server } = await signUp(authenticator);
    authenticator.fail('get');
    await identity.createPasskey();
    expect(await (await browser.open()).passkeys()).toEqual([]);
    await identity.createPasskey();
    viewOf(identity, 'open');
    expect([...authenticator.passkeys.keys()]).toEqual([...server.passkeys.keys()]);
  });

  it('操作を待つ間にほかのタブでログアウトしたら、足さず、端末にも残さない', async () => {
    const { browser, identity, authenticator, server } = await signUp();
    const other = await browser.open();
    const release = authenticator.hold();
    const creating = identity.createPasskey();
    await vi.waitFor(() => {
      expect(authenticator.asked).toEqual(['create']);
    });
    // 操作を待つ間も、ほかのタブは止まらない
    await other.signOut();
    release();
    await creating;
    await browser.idle();
    expect(viewOf(identity, 'entry').notice).toBeNull();
    expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('認証器が返らなくても「あとで」で進め、後から作り終えたら、足さずに端末からも消す', async () => {
    const { browser, identity, authenticator, server } = await signUp();
    const release = authenticator.hold();
    const creating = identity.createPasskey();
    await vi.waitFor(() => {
      expect(authenticator.asked).toEqual(['create']);
    });
    await identity.leavePasskeySetup();
    expect(viewOf(identity, 'open').connection).toBe('online');
    expect(identity.state().busy).toBe(false);

    release();
    await creating;
    await browser.idle();
    viewOf(identity, 'open');
    expect(authenticator.forgotten).toHaveLength(1);
    expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('ほかのタブの順番が来なくても「あとで」で進め、来たら確かめ直す', async () => {
    const { browser, identity, authenticator, server } = await signUp();
    const { promise: stuck, resolve: release } = Promise.withResolvers<undefined>();
    const holding = browser.exclusive(() => stuck);
    const creating = identity.createPasskey();
    expect(identity.state().busy).toBe(true);
    const leaving = identity.leavePasskeySetup();
    expect(viewOf(identity, 'open').connection).toBe('checking');
    expect(identity.state().busy).toBe(false);

    release(undefined);
    await Promise.all([holding, creating, leaving]);
    expect(viewOf(identity, 'open').connection).toBe('online');
    // やめた後に、確かめの画面を出さず、使い捨ての値も作らせない
    expect(authenticator.asked).toEqual([]);
    expect(server.calls).not.toContain('passkeyRegistrationChallenge');
  });

  it('送っている間に「あとで」で進んで、はっきり断られたら、端末からも消す', async () => {
    const { identity, authenticator, server } = await signUp();
    server.fail('addPasskey', 'too-many-requests');
    const release = server.hold('addPasskey');
    const creating = identity.createPasskey();
    await vi.waitFor(() => {
      expect(server.calls).toContain('addPasskey');
    });
    const leaving = identity.leavePasskeySetup();
    viewOf(identity, 'open');
    release();
    await Promise.all([creating, leaving]);
    viewOf(identity, 'open');
    expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
  });

  it('authKey を導く間に「あとで」で進んだら、端末から消したものを、サーバーに足さない', async () => {
    const { identity, authenticator, server } = await signUp();
    const { promise: gate, resolve: release } = Promise.withResolvers<undefined>();
    const { promise: deriving, resolve: reached } = Promise.withResolvers<undefined>();
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
    let count = 0;
    const spy = vi.spyOn(crypto.subtle, 'deriveBits').mockImplementation(async (...args) => {
      count += 1;
      const isAuthKey = count === 2; // 1 回目は、PRF から包む鍵を導く
      const bits = await derive(...args);
      if (isAuthKey) {
        reached(undefined);
        await gate;
      }
      return bits;
    });
    const creating = identity.createPasskey();
    await deriving;
    const leaving = identity.leavePasskeySetup();
    release(undefined);
    await Promise.all([creating, leaving]);
    spy.mockRestore();
    expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
  });
});

describe('パスキーで入る', () => {
  /** 鍵のない端末に、同じパスキーがある */
  async function newDevice(prf: FakeAuthenticator['prf'] = 'on-create') {
    const authenticator = new FakeAuthenticator();
    authenticator.prf = prf;
    const { identity, server, recoveryKey } = await signUp(authenticator);
    await identity.createPasskey();
    server.session = null;
    const browser = new FakeBrowser(server, authenticator);
    return { browser, server, authenticator, recoveryKey, identity: await browser.open() };
  }

  it.each([true, false])('1 回の操作で、鍵まで開く (覚える: %s)', async (remember) => {
    const { browser, identity, authenticator, server } = await newDevice();
    await identity.logInWithPasskey(remember);
    expect(viewOf(identity, 'open').account.vaults).toHaveLength(1);
    expect(authenticator.asked).toEqual(['create', 'get']);
    expect(browser.store.current !== null).toBe(remember);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
  });

  it('PRF が使えなければ、復旧キーに進む', async () => {
    const { identity, recoveryKey } = await newDevice('none');
    await identity.logInWithPasskey(true);
    expect(viewOf(identity, 'unlock').canUsePasskey).toBe(false);
    await identity.unlockWithRecoveryKey(recoveryKey, true);
    viewOf(identity, 'open');
  });

  it('覚えた端末では、端末を二重に登録しない', async () => {
    const { identity, server } = await signUp();
    await identity.createPasskey();
    server.session = null;
    await identity.start();
    identity.signIn();
    await identity.logInWithPasskey(true);
    viewOf(identity, 'open');
    expect(server.devices.size).toBe(1);
  });

  it('やめたら、入口に残る', async () => {
    const { identity, authenticator } = await newDevice();
    authenticator.fail('get');
    await identity.logInWithPasskey(true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'entry' },
      problem: 'passkey-cancelled',
      busy: false,
    });
  });

  it('知らないパスキーなら入れず、端末のパスキーも消さない', async () => {
    const { identity, server, authenticator } = await newDevice();
    server.passkeys.clear();
    await identity.logInWithPasskey(true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'entry' },
      problem: 'passkey-rejected',
    });
    expect(authenticator.forgotten).toEqual([]);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('入った後に鍵を開けなければ、「鍵を開く」から続けられる', async () => {
    const { identity, server } = await newDevice();
    server.fail('unlockWithAuthKey');
    await identity.logInWithPasskey(true);
    expect(identity.state()).toMatchObject({ view: { screen: 'unlock' }, problem: 'unreachable' });
    await identity.unlockWithPasskey(true);
    viewOf(identity, 'open');
  });

  it('コードで入った後に、パスキーで鍵を開ける', async () => {
    const { identity, server } = await newDevice();
    await enter(identity);
    expect(viewOf(identity, 'unlock').canUsePasskey).toBe(true);
    await identity.unlockWithPasskey(true);
    viewOf(identity, 'open');
    expect(server.calls).not.toContain('logInWithPasskey');
  });

  it('包みを別のパスキーのものと入れ替えられたら、開かない', async () => {
    const { identity, server } = await newDevice();
    const [entry] = [...server.passkeys];
    if (!entry) throw new Error('パスキーがない');
    const [id, passkey] = entry;
    const keyWrap = passkey.keyWrap?.slice() ?? new Uint8Array(61);
    keyWrap[20] = (keyWrap[20] ?? 0) ^ 1;
    server.passkeys.set(id, { ...passkey, keyWrap });
    await identity.logInWithPasskey(true);
    viewOf(identity, 'unlock');
    await identity.unlockWithPasskey(true);
    expect(identity.state()).toMatchObject({
      view: { screen: 'unlock' },
      problem: 'passkey-no-keys',
    });
  });
});

describe('設定からパスキーを足す', () => {
  it.each(['recovery-key', 'passkey'] as const)('%s で鍵を開いてから作る', async (method) => {
    const { identity, server, recoveryKey } = await signUp();
    if (method === 'passkey') await identity.createPasskey();
    else await identity.leavePasskeySetup();
    // 同じ認証器には 2 つ作れないので、2 つめは別の認証器にする
    const second = new FakeAuthenticator();
    const other = await signInElsewhere(server, second, recoveryKey);
    await other.keys.start({ kind: 'add-passkey' });
    expect(viewOf(other, 'key-unlock').canUsePasskey).toBe(method === 'passkey');
    await other.keys.open({ recoveryKey });
    expect(viewOf(other, 'passkey-setup').from).toBe('settings');
    await other.createPasskey();
    viewOf(other, 'open');
    expect(server.passkeys.size).toBe(method === 'passkey' ? 2 : 1);
  });

  it('既にあるパスキーで鍵を開き、同じ認証器には二重に作れない', async () => {
    const { identity, server } = await signUp();
    await identity.createPasskey();
    await identity.keys.start({ kind: 'add-passkey' });
    await identity.keys.open('passkey');
    viewOf(identity, 'passkey-setup');
    await identity.createPasskey();
    expect(identity.state().problem).toBe('passkey-exists');
    expect(server.passkeys.size).toBe(1);
  });

  it('違う復旧キーでは進めず、やめれば中身に戻る', async () => {
    const { identity } = await signUp();
    await identity.leavePasskeySetup();
    const stranger = await signUp();
    await identity.keys.start({ kind: 'add-passkey' });
    await identity.keys.open({ recoveryKey: stranger.recoveryKey });
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'recovery-key-wrong',
    });
    await identity.leavePasskeySetup();
    viewOf(identity, 'open');
  });

  async function signInElsewhere(
    server: FakeServer,
    authenticator: FakeAuthenticator,
    recoveryKey: string,
  ) {
    server.session = null;
    const identity = await new FakeBrowser(server, authenticator).open();
    await enter(identity);
    await identity.unlockWithRecoveryKey(recoveryKey, true);
    return identity;
  }
});

describe('ブラウザの認証器', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const SECRET = Uint8Array.from({ length: 32 }, (_, index) => 200 - index);
  let rpIdHash: Uint8Array;
  beforeAll(async () => {
    const rpId = new TextEncoder().encode('torisetsu.example');
    rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', rpId));
  });

  /** PRF の結果を付けて答えるブラウザと、送った本文の記録 */
  function stubBrowser(prf: object, challenge = request.challenge) {
    const buffer = (text: string) => new TextEncoder().encode(text).buffer;
    const options: unknown[] = [];
    const credential = {
      id: 'Y3JlZGVudGlhbC1pZC0wMQ',
      rawId: buffer('credential-id-01'),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      getClientExtensionResults: () => ({ prf }),
      response: {
        clientDataJSON: buffer(
          JSON.stringify({
            type: 'webauthn.get',
            challenge: toBase64Url(challenge),
            origin: 'https://torisetsu.example',
          }),
        ),
        attestationObject: buffer('attestation'),
        // 本人がいて、本人確認を済ませた印と、署名の回数
        authenticatorData: Uint8Array.of(...rpIdHash, 0b101, 0, 0, 0, 0).buffer,
        signature: buffer('signature'),
        userHandle: buffer('user'),
      },
    };
    const answer = (given: unknown) => {
      options.push(given);
      return Promise.resolve(credential);
    };
    vi.stubGlobal('window', { PublicKeyCredential: () => undefined, location: {} });
    vi.stubGlobal('location', {
      hostname: 'torisetsu.example',
      origin: 'https://torisetsu.example',
    });
    vi.stubGlobal('PublicKeyCredential', () => undefined);
    vi.stubGlobal('navigator', { credentials: { create: answer, get: answer } });
    const bodies: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      bodies.push(init.body as string);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    return { options, bodies };
  }

  const request = { challenge: new Uint8Array(32), rpId: 'torisetsu.example' };

  it.each(['example', 'sub.torisetsu.example', 'other.example', 'torisetsu.example.', ''])(
    'rp.id が、開いているホスト名と違う (%j) なら、認証器を呼ばない',
    async (rpId) => {
      const { options } = stubBrowser({ enabled: true });
      const signal = vi.fn(() => Promise.resolve());
      vi.stubGlobal('PublicKeyCredential', {
        signalUnknownCredential: signal,
        signalCurrentUserDetails: signal,
      });
      const authenticator = browserAuthenticator();
      const own = { accountId: 'account', name: HANAKO, registeredIds: [] };
      await expect(authenticator.create({ ...request, ...own, rpId })).rejects.toMatchObject({
        code: 'passkey-failed',
      });
      await expect(authenticator.get({ ...request, rpId, ids: [] })).rejects.toMatchObject({
        code: 'passkey-failed',
      });
      authenticator.forgetUnknown(rpId, 'Y3JlZGVudGlhbC1pZC0wMQ');
      authenticator.rename(rpId, 'account', HANAKO);
      expect(options).toEqual([]);
      expect(signal).not.toHaveBeenCalled();
    },
  );

  it('名前を変えたことは、登録したときと同じ ID で伝える', () => {
    stubBrowser({ enabled: true });
    const signal = vi.fn(() => Promise.resolve());
    vi.stubGlobal('PublicKeyCredential', { signalCurrentUserDetails: signal });
    browserAuthenticator().rename(request.rpId, 'account', HANAKO);
    expect(signal).toHaveBeenCalledWith({
      rpId: request.rpId,
      userId: 'YWNjb3VudA',
      name: HANAKO,
      displayName: HANAKO,
    });
  });

  it('PRF の結果は、サーバーに送る項目に入らない', async () => {
    const first = SECRET.slice().buffer;
    const { options, bodies } = stubBrowser({ enabled: true, results: { first } });
    const authenticator = browserAuthenticator();
    const created = await authenticator.create({
      ...request,
      accountId: 'account',
      name: HANAKO,
      registeredIds: [],
    });
    expect(created.prf).toEqual(SECRET);
    expect(allZero([new Uint8Array(first)])).toBe(true);

    const api = identityApi(httpClient(), {
      vaultKeyWraps: () => Promise.resolve([]),
      deviceLabel: 'mac',
    });
    const authKey = new Uint8Array(32) as Parameters<typeof api.addPasskey>[0];
    await api.addPasskey(authKey, request.challenge, { ...created, keyWrap: null });
    const again = stubBrowser({ results: { first: SECRET.slice().buffer } });
    const { assertion } = await authenticator.get({ ...request, ids: [] });
    await api.logInWithPasskey(request.challenge, assertion).catch(() => undefined);

    const sent = [...bodies, ...again.bodies];
    expect(
      sent.map((body) => Object.keys((JSON.parse(body) as { passkey: object }).passkey)),
    ).toEqual([
      ['id', 'clientDataJSON', 'attestationObject'],
      ['id', 'clientDataJSON', 'authenticatorData', 'signature', 'userHandle'],
    ]);
    for (const body of sent) {
      expect(body).not.toContain(toBase64Url(SECRET));
      // 乱数の値にたまたま並ぶことがあるので、項目の名前だけを見る
      expect(body).not.toMatch(/"(?:prf|clientExtensionResults)"\s*:/i);
    }
    expect(options).toMatchObject([
      {
        publicKey: {
          attestation: 'none',
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        },
      },
    ]);
    expect(again.options).toMatchObject([{ publicKey: { userVerification: 'required' } }]);
  });

  it('前の問いへの応答は受け取らず、PRF の結果を消す', async () => {
    const first = SECRET.slice().buffer;
    stubBrowser({ results: { first } }, new Uint8Array(32).fill(1));
    await expect(browserAuthenticator().get({ ...request, ids: [] })).rejects.toMatchObject({
      code: 'passkey-failed',
    });
    expect(allZero([new Uint8Array(first)])).toBe(true);
  });

  it.each([
    [{ enabled: true }, 'ask-again'],
    [{ enabled: false }, null],
    [{}, null],
  ])('作るときの答えが %j なら、%s', async (prf, expected) => {
    stubBrowser(prf);
    const options = { ...request, accountId: 'account', name: HANAKO, registeredIds: [] };
    expect((await browserAuthenticator().create(options)).prf).toBe(expected);
  });
});
