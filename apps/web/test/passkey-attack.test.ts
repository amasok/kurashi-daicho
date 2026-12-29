// 「あとで作る」で先へ進んだ後に、遅れて返る認証器と送信を当てる。
import { describe, expect, it, vi } from 'vitest';
import type { Identity, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser } from './support/fakes.ts';

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function signUp(prf: FakeAuthenticator['prf'] = 'on-create') {
  const authenticator = new FakeAuthenticator();
  authenticator.prf = prf;
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  await identity.requestCode('hanako@example.com');
  await identity.verifyCode(CODE);
  const { text } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(text.slice(-4), true);
  viewOf(identity, 'passkey-setup');
  return { browser, server: browser.server, authenticator, identity, recoveryKey: text };
}

type Signed = Awaited<ReturnType<typeof signUp>>;

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

/** 送信を止めた所まで進めてから、「あとで作る」を押す */
async function leaveWhileSending({ identity, server }: Signed) {
  const release = server.hold('addPasskey');
  const sent = server.calls.filter((call) => call === 'addPasskey').length;
  const creating = identity.createPasskey();
  await vi.waitFor(() => {
    expect(server.calls.filter((call) => call === 'addPasskey')).toHaveLength(sent + 1);
  });
  const leaving = identity.leavePasskeySetup();
  return async () => {
    release();
    await Promise.all([creating, leaving]);
  };
}

/** 設定から、もう一度パスキーを足す画面まで進む */
async function addAgain({ identity, recoveryKey }: Signed) {
  await identity.keys.start({ kind: 'add-passkey' });
  await identity.keys.open({ recoveryKey });
  viewOf(identity, 'passkey-setup');
}

describe('送っている間に「あとで作る」で進んだ後の、遅れた答え', () => {
  it('足せたら、端末からも消さない', async () => {
    const signed = await signUp();
    const answer = await leaveWhileSending(signed);
    await answer();
    expect(viewOf(signed.identity, 'open').connection).toBe('online');
    expect([signed.server.passkeys.size, signed.authenticator.passkeys.size]).toEqual([1, 1]);
    expect(signed.authenticator.forgotten).toEqual([]);
    expect(allZero([...signed.server.authKeys, ...signed.authenticator.outputs])).toBe(true);
  });

  it('応答が届かなければ、足せたか分からないので消さない', async () => {
    const signed = await signUp();
    signed.server.lose('addPasskey');
    const session = signed.server.session;
    const answer = await leaveWhileSending(signed);
    await answer();
    signed.server.session = session;
    expect(viewOf(signed.identity, 'open').connection).toBe('online');
    expect(signed.authenticator.forgotten).toEqual([]);
    expect(signed.authenticator.passkeys.size).toBe(1);
  });

  it('passkey-rejected で、足せていなければ、消して、画面はそのまま', async () => {
    const signed = await signUp();
    signed.server.fail('addPasskey', 'passkey-rejected');
    const answer = await leaveWhileSending(signed);
    await answer();
    viewOf(signed.identity, 'open');
    expect(signed.authenticator.forgotten).toHaveLength(1);
    expect(signed.authenticator.passkeys.size).toBe(0);
  });

  it('passkey-rejected の後、足せたかを聞けなければ、消さない', async () => {
    const signed = await signUp();
    signed.server.fail('addPasskey', 'passkey-rejected');
    signed.server.fail('passkeys');
    const answer = await leaveWhileSending(signed);
    await answer();
    viewOf(signed.identity, 'open');
    expect(signed.authenticator.forgotten).toEqual([]);
    expect(signed.authenticator.passkeys.size).toBe(1);
  });

  it.each(['too-many-requests', 'forbidden'] as const)(
    '送り直しが %s で断られても、前の分が届いたか分からないので消さない',
    async (code) => {
      const signed = await signUp();
      const session = signed.server.session;
      signed.server.lose('addPasskey');
      await signed.identity.createPasskey();
      signed.server.session = session;
      // 前の分は届いていなかったことにして、送り直させる
      signed.server.passkeys.clear();
      signed.server.fail('addPasskey', code);
      const answer = await leaveWhileSending(signed);
      await answer();
      viewOf(signed.identity, 'open');
      expect(signed.authenticator.forgotten).toEqual([]);
    },
  );
});

describe('もう一度の確かめ (ask-again) を待つ間に「あとで作る」', () => {
  async function leaveWhileAsking() {
    const signed = await signUp('on-get');
    const release = signed.authenticator.hold();
    // 作るほうは待たせず、確かめるほうだけを待たせる
    release();
    await Promise.resolve();
    signed.authenticator.fail('get');
    await signed.identity.createPasskey();
    const answer = signed.authenticator.hold();
    const asking = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create', 'get', 'get']);
    });
    await signed.identity.leavePasskeySetup();
    return { ...signed, answer, asking };
  }

  it('待たずに端末から消し、後から答えが来ても、足さずに PRF の出力を消す', async () => {
    const { identity, server, authenticator, answer, asking } = await leaveWhileAsking();
    expect(authenticator.forgotten).toHaveLength(1);
    // 認証器は、消す前に答えを作っていたことにする
    authenticator.passkeys.set(authenticator.forgotten[0] ?? '', {
      accountId: 'account',
      secret: crypto.getRandomValues(new Uint8Array(32)),
    });
    answer();
    await asking;
    viewOf(identity, 'open');
    expect(server.calls).not.toContain('addPasskey');
    expect(authenticator.outputs).toHaveLength(1);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('後から取り消しで返っても、画面は替わらない', async () => {
    const { identity, authenticator, answer, asking } = await leaveWhileAsking();
    authenticator.fail('get');
    answer();
    await asking;
    viewOf(identity, 'open');
    expect(identity.state().busy).toBe(false);
  });
});

describe('「あとで作る」の直後の操作', () => {
  async function leaveWhileCreating() {
    const signed = await signUp();
    const release = signed.authenticator.hold();
    const creating = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create']);
    });
    await signed.identity.leavePasskeySetup();
    return { ...signed, release, creating };
  }

  it.each(['このタブ', 'ほかのタブ'])(
    '%sでログアウトした後に、認証器が返っても、入口のままで、パスキーは残らない',
    async (where) => {
      const { browser, identity, authenticator, server, release, creating } =
        await leaveWhileCreating();
      await (where === 'このタブ' ? identity : await browser.open()).signOut();
      release();
      await creating;
      await browser.idle();
      expect(identity.state()).toMatchObject({ view: { screen: 'entry' }, busy: false });
      expect([server.passkeys.size, authenticator.passkeys.size]).toEqual([0, 0]);
      expect(allZero(authenticator.outputs)).toBe(true);
    },
  );

  it('もう一度足している間に、前の認証器が返っても、待っている表示と画面はそのまま', async () => {
    const signed = await leaveWhileCreating();
    await addAgain(signed);
    const release = signed.authenticator.hold();
    const creating = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create', 'create']);
    });
    signed.release();
    await signed.creating;
    expect(signed.identity.state()).toMatchObject({
      view: { screen: 'passkey-setup' },
      busy: true,
      problem: null,
    });
    release();
    await creating;
    viewOf(signed.identity, 'open');
    expect([signed.server.passkeys.size, signed.authenticator.passkeys.size]).toEqual([1, 1]);
  });

  it('前の送信が順番を持つ間に足し直しても、後から開いた足す画面は使える', async () => {
    const signed = await signUp();
    const answer = await leaveWhileSending(signed);
    // 設定から足し直す。順番は前の送信が持っているので、答えが来てから進む
    const again = addAgain(signed);
    await answer();
    await again;
    // 同じ認証器には 2 つ作れないので、断られれば、認証器まで届いている
    await signed.identity.createPasskey();
    expect(signed.identity.state()).toMatchObject({
      view: { screen: 'passkey-setup' },
      problem: 'passkey-exists',
    });
  });

  it('鍵を包んでいる間に進んだら、作ったパスキーを端末から消して、送らない', async () => {
    const signed = await signUp();
    const release = signed.authenticator.hold();
    const creating = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create']);
    });
    const { promise: gate, resolve: answer } = Promise.withResolvers<undefined>();
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
    const wrapping = vi
      .spyOn(crypto.subtle, 'deriveBits')
      .mockImplementationOnce(async (...args) => {
        const bits = await derive(...args);
        await gate;
        return bits;
      });
    release();
    await vi.waitFor(() => {
      expect(wrapping).toHaveBeenCalled();
    });
    const leaving = signed.identity.leavePasskeySetup();
    answer(undefined);
    await Promise.all([creating, leaving]);
    wrapping.mockRestore();
    viewOf(signed.identity, 'open');
    expect(signed.server.calls).not.toContain('addPasskey');
    expect([signed.server.passkeys.size, signed.authenticator.passkeys.size]).toEqual([0, 0]);
    expect(allZero(signed.authenticator.outputs)).toBe(true);
  });

  it('設定から足す途中で戻り、すぐ戻り直しても、前の認証器の分は残らない', async () => {
    const signed = await signUp();
    await signed.identity.leavePasskeySetup();
    await addAgain(signed);
    const release = signed.authenticator.hold();
    const creating = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create']);
    });
    // 続けて 2 回押す
    await Promise.all([
      signed.identity.leavePasskeySetup(),
      signed.identity.leavePasskeySetup(),
      signed.identity.createPasskey(),
    ]);
    release();
    await creating;
    viewOf(signed.identity, 'open');
    expect(signed.authenticator.asked).toEqual(['create']);
    expect([signed.server.passkeys.size, signed.authenticator.passkeys.size]).toEqual([0, 0]);
  });

  it('送る前のセッションの確かめを待つ間に進んだら、送らない', async () => {
    const signed = await signUp();
    const release = signed.authenticator.hold();
    const creating = signed.identity.createPasskey();
    await vi.waitFor(() => {
      expect(signed.authenticator.asked).toEqual(['create']);
    });
    const answer = signed.server.hold('session');
    const calls = signed.server.calls.length;
    release();
    await vi.waitFor(() => {
      expect(signed.server.calls.slice(calls)).toContain('session');
    });
    const leaving = signed.identity.leavePasskeySetup();
    answer();
    await Promise.all([creating, leaving]);
    viewOf(signed.identity, 'open');
    expect(signed.server.calls).not.toContain('addPasskey');
    expect([signed.server.passkeys.size, signed.authenticator.passkeys.size]).toEqual([0, 0]);
  });
});
