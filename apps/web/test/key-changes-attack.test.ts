// 鍵の管理の画面の application を壊しにいく: 失敗の組み合わせ、割り込み、メモリ、時計、タブ
import { describe, expect, it } from 'vitest';
import type { Identity, KeyChange, View } from '../src/contexts/identity/index.ts';
import {
  ApiError,
  type ApiErrorCode,
  type IdentityApi,
} from '../src/contexts/identity/application/ports.ts';
import { CODE, FakeAuthenticator, FakeBrowser, FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const HOUR = 60 * 60_000;

/** 1 回の呼び出しの失敗。`lost` はサーバーでは済んでいる */
interface Fault {
  readonly lost: boolean;
  readonly code: ApiErrorCode;
}

/** 応答が届かないだけでなく、どんな失敗の応答にもできるサーバー */
class Hostile extends FakeServer {
  readonly #planned = new Map<keyof IdentityApi, Fault[]>();
  /** 送られた復旧キーの作り直し。遅れて届かせるのに使う */
  readonly sent: Parameters<IdentityApi['replaceRecoveryKey']>[] = [];

  /** 次に作り直しを送った後の、セッションの確かめを落とす */
  dropSessionAfterSend = false;

  plan(method: keyof IdentityApi, ...faults: Fault[]) {
    this.#planned.set(method, faults);
  }

  override get api(): IdentityApi {
    const real = super.api;
    return new Proxy(real, {
      get: (target, name: keyof IdentityApi) => {
        const call = Reflect.get(target, name) as (...args: unknown[]) => Promise<unknown>;
        return async (...args: unknown[]) => {
          if (name === 'replaceRecoveryKey') {
            const [authKey, version, wrap] = args as Parameters<IdentityApi['replaceRecoveryKey']>;
            this.sent.push([authKey.slice() as typeof authKey, version, wrap]);
            if (this.dropSessionAfterSend) {
              this.dropSessionAfterSend = false;
              this.plan('session', { lost: false, code: 'unreachable' });
            }
          }
          const fault = this.#planned.get(name)?.shift();
          if (!fault) return call(...args);
          if (fault.lost) await call(...args);
          throw new ApiError(fault.code);
        };
      },
    });
  }
}

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity) {
  await identity.requestCode(HANAKO);
  await identity.verifyCode(CODE);
}

async function signUp() {
  const authenticator = new FakeAuthenticator();
  const server = new Hostile();
  const browser = new FakeBrowser(server, authenticator);
  const identity = await browser.open();
  await enter(identity);
  const { text: recoveryKey } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), true);
  await identity.createPasskey();
  viewOf(identity, 'open');
  const [passkeyId = ''] = server.passkeys.keys();
  return { browser, server, authenticator, identity, recoveryKey, passkeyId };
}

async function unlockKeys(identity: Identity, change: KeyChange) {
  await identity.keys.start(change);
  await identity.keys.open('passkey');
}

async function noteNewKey(identity: Identity) {
  await unlockKeys(identity, { kind: 'replace-recovery-key' });
  const { text } = viewOf(identity, 'new-recovery-key');
  await identity.keys.recoveryKeySaved();
  viewOf(identity, 'new-recovery-key-check');
  return text;
}

async function opensWith(server: FakeServer, recoveryKey: string): Promise<boolean> {
  const { session } = server;
  server.session = null;
  const identity = await new FakeBrowser(server).open();
  await enter(identity);
  await identity.unlockWithRecoveryKey(recoveryKey, false);
  const opened = identity.state().view.screen === 'open';
  server.session = session;
  return opened;
}

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

/** 画面が言っていることが、サーバーの本当の状態と食い違わないか */
async function assertTruthful(
  identity: Identity,
  server: FakeServer,
  previous: string,
  next: string,
) {
  const { view } = identity.state();
  const [old, fresh] = [await opensWith(server, previous), await opensWith(server, next)];
  expect([old, fresh].filter(Boolean)).toHaveLength(1);
  switch (view.screen) {
    case 'recovery-key-replaced':
      expect(fresh).toBe(true);
      break;
    case 'new-recovery-key-check':
      expect(old).toBe(true);
      break;
    case 'new-recovery-key-void':
      expect(fresh).toBe(false);
      if (view.reason === 'not-replaced') expect(old).toBe(true);
      break;
    default:
      expect(view.screen).toBe('recovery-key-unknown');
  }
}

const CODES: ApiErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'daily-limit',
  'trouble',
  'unauthenticated',
  'forbidden',
  'proof-rejected',
];
/** 送るときの失敗。サーバーで済んだ後の「断り」は、ブラウザの送り直しへの proof-rejected だけ */
const SENDS: (Fault | null)[] = [
  null,
  ...CODES.map((code) => ({ lost: false, code })),
  ...(['unreachable', 'trouble', 'proof-rejected'] as const).map((code) => ({ lost: true, code })),
];
const CHECKS: ('session' | 'recoveryKeyWrap' | null)[] = [null, 'session', 'recoveryKeyWrap'];

describe('復旧キーの作り直しの、送信と確かめの失敗の組み合わせ', () => {
  const cases = SENDS.flatMap((send) =>
    CHECKS.map((check) => ({
      name: `送信 ${send ? `${send.code}${send.lost ? ' (済)' : ''}` : '成功'}、確かめ ${check ?? '成功'}`,
      send,
      check,
    })),
  );

  it.each(cases)('$name', async ({ send, check }) => {
    const { identity, server, recoveryKey } = await signUp();
    const next = await noteNewKey(identity);
    if (send) server.plan('replaceRecoveryKey', send);
    // 送る前のセッションの確かめは通し、送った後の確かめを落とす
    if (check === 'session') server.dropSessionAfterSend = true;
    if (check === 'recoveryKeyWrap') server.plan(check, { lost: false, code: 'unreachable' });
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    server.plan('session');
    server.plan('recoveryKeyWrap');
    await assertTruthful(identity, server, recoveryKey, next);

    // つながり直せば、必ずどちらかに決まり、本当の状態と合う
    const { screen } = identity.state().view;
    if (screen === 'recovery-key-unknown') await identity.keys.retryRecoveryKey();
    if (screen === 'new-recovery-key-check') {
      await identity.keys.replaceRecoveryKey(next.slice(-4));
    }
    await assertTruthful(identity, server, recoveryKey, next);
    expect(['recovery-key-replaced', 'new-recovery-key-void']).toContain(
      identity.state().view.screen,
    );
    await identity.keys.leave();
    expect(identity.state().drafting).toBe(false);
    expect(server.authKeys.length).toBeGreaterThan(0);
    expect(allZero(server.authKeys)).toBe(true);
  });
});

/** 送ったが届かず、画面が「分からない」になったところ */
async function stuck() {
  const base = await signUp();
  const next = await noteNewKey(base.identity);
  base.server.plan('replaceRecoveryKey', { lost: false, code: 'unreachable' });
  await base.identity.keys.replaceRecoveryKey(next.slice(-4));
  expect(base.identity.state().view.screen).toBe('recovery-key-unknown');
  return { ...base, next };
}

describe('「分からない」の後', () => {
  it('送り直す直前に、前の分が遅れて届いても、替わったと伝える', async () => {
    const { identity, server, next, recoveryKey } = await stuck();
    const [delayed] = server.sent;
    if (!delayed) throw new Error('unexpected');
    const release = server.hold('replaceRecoveryKey');
    const retrying = identity.keys.retryRecoveryKey();
    await expect.poll(() => server.calls.at(-1)).toBe('replaceRecoveryKey');
    // 遅れて届いた分を、サーバーに反映する
    const authKey = delayed[0];
    const account = server.accounts.get(HANAKO);
    if (!account) throw new Error('unexpected');
    expect(allZero([authKey])).toBe(false);
    account.recoveryKeyWrap = delayed[2];
    account.recoveryKeyVersion = delayed[1] + 1;
    release();
    await retrying;
    viewOf(identity, 'recovery-key-replaced');
    await assertTruthful(identity, server, recoveryKey, next);
  });

  it.each(['too-many-requests', 'unauthenticated', 'forbidden'] as const)(
    '送り直しが %s で断られ、確かめられなければ、「前のものが使える」と言わない',
    async (code) => {
      const { identity, server } = await stuck();
      server.plan('replaceRecoveryKey', { lost: false, code });
      server.dropSessionAfterSend = true;
      await identity.keys.retryRecoveryKey();
      expect(identity.state()).toMatchObject({
        view: { screen: 'recovery-key-unknown' },
        problem: code,
      });
    },
  );

  it('ほかの端末が割り込んで替えたら、控えたものは使えないと伝え、鍵を消す', async () => {
    const { identity, server, browser, next } = await stuck();
    const other = await browser.open();
    const theirs = await noteNewKey(other);
    await other.keys.replaceRecoveryKey(theirs.slice(-4));
    await identity.keys.retryRecoveryKey();
    expect(viewOf(identity, 'new-recovery-key-void').reason).toBe('replaced-elsewhere');
    expect(await opensWith(server, next)).toBe(false);
    expect(allZero(server.authKeys)).toBe(true);
  });

  it('ほかのタブがログアウトしても、「前のものが使える」とは言わず、鍵を消す', async () => {
    const { identity, server, browser } = await stuck();
    const other = await browser.open();
    await other.signOut();
    await browser.idle();
    expect(identity.state().view.screen).toBe('recovery-key-unknown');
    expect(identity.state().drafting).toBe(false);
    expect(allZero(server.authKeys)).toBe(true);
    await identity.keys.retryRecoveryKey();
    viewOf(identity, 'entry');
  });

  it('セッションが切れていたら、送り直さず、「分からない」のままにする', async () => {
    const { identity, server } = await stuck();
    server.session = null;
    await identity.keys.retryRecoveryKey();
    expect(identity.state()).toMatchObject({
      view: { screen: 'recovery-key-unknown' },
      problem: 'unauthenticated',
    });
    expect(server.sent).toHaveLength(1);
    await identity.keys.leave();
    expect(identity.state().view.screen).not.toBe('recovery-key-unknown');
    expect(allZero(server.authKeys)).toBe(true);
  });

  it('送り直す途中で、ほかのタブがログアウトしても、本当の状態を伝える', async () => {
    const { identity, server, browser, next, recoveryKey } = await stuck();
    const other = await browser.open();
    const release = server.hold('session');
    const retrying = identity.keys.retryRecoveryKey();
    const signingOut = other.signOut();
    await expect.poll(() => other.state().view.screen).toBe('entry');
    release();
    await Promise.all([retrying, signingOut]);
    await browser.idle();
    viewOf(identity, 'recovery-key-replaced');
    await assertTruthful(identity, server, recoveryKey, next);
    expect(allZero(server.authKeys)).toBe(true);
  });
});

describe('二度押し', () => {
  it('替える・送り直すは、同時に何度押しても 1 回だけ送る', async () => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    server.plan('replaceRecoveryKey', { lost: false, code: 'unreachable' });
    const press = () => identity.keys.replaceRecoveryKey(next.slice(-4));
    await Promise.all([press(), press(), press()]);
    expect(server.sent).toHaveLength(1);
    const retry = () => identity.keys.retryRecoveryKey();
    await Promise.all([retry(), retry(), identity.keys.leave()]);
    expect(server.sent).toHaveLength(2);
    viewOf(identity, 'recovery-key-replaced');
  });

  it.each(['remove-passkey', 'end-other-sessions'] as const)(
    '%s は、鍵を開くのを二度押ししても 1 回だけ',
    async (kind) => {
      const { identity, server, passkeyId } = await signUp();
      await identity.keys.start(
        kind === 'remove-passkey' ? { kind, id: passkeyId, label: 'mac' } : { kind },
      );
      await Promise.all([identity.keys.open('passkey'), identity.keys.open('passkey')]);
      const method = kind === 'remove-passkey' ? 'removePasskey' : 'endOtherSessions';
      expect(server.calls.filter((call) => call === method)).toHaveLength(1);
      expect(identity.state().problem).toBeNull();
    },
  );
});

describe('変えられなかったとき', () => {
  it.each(CODES)('%s なら、済んだと言わず、鍵も残さない', async (code) => {
    const { identity, server, passkeyId, authenticator } = await signUp();
    server.plan('removePasskey', { lost: false, code });
    await unlockKeys(identity, { kind: 'remove-passkey', id: passkeyId, label: 'mac' });
    expect(identity.state().notice).toBeNull();
    expect(identity.state().problem).not.toBeNull();
    expect(authenticator.forgotten).toEqual([]);
    expect(server.passkeys.size).toBe(1);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
  });

  it('復旧キーで開く途中で、ほかのタブがログアウトしたら、何も変えない', async () => {
    const { identity, server, browser, recoveryKey } = await signUp();
    const other = await browser.open();
    await identity.keys.start({ kind: 'end-other-sessions' });
    const release = server.hold('recoveryKeyWrap');
    const opening = identity.keys.open({ recoveryKey });
    await expect.poll(() => server.calls.at(-1)).toBe('recoveryKeyWrap');
    const signingOut = other.signOut();
    release();
    await Promise.all([opening, signingOut]);
    await browser.idle();
    expect(server.calls).not.toContain('endOtherSessions');
    expect(identity.state().view.screen).toBe('entry');
    expect(identity.state().notice).toBeNull();
  });
});

describe('使わないときは鍵を閉じる', () => {
  async function chosen() {
    const base = await signUp();
    await base.identity.setLocksWhenIdle(true);
    return base;
  }

  it.each([
    [24 * HOUR, true],
    [-24 * HOUR, true],
    [24 * HOUR - 1, false],
    [-(24 * HOUR - 1), false],
    [365 * 24 * HOUR, true],
  ])('時計が %i ミリ秒ずれたら、閉じるのは %s', async (shift, locked) => {
    const { identity, browser } = await chosen();
    browser.time += shift;
    await identity.lockIfIdle();
    await browser.idle();
    expect(browser.store.current === null).toBe(locked);
  });

  it('時間が過ぎた後に画面に触っても、延びずに閉じる', async () => {
    const { identity, browser } = await chosen();
    browser.time += 25 * HOUR;
    await identity.used();
    await browser.idle();
    expect(browser.store.current).toBeNull();
    expect(identity.state().view.screen).not.toBe('open');
  });

  it('端末に書けなくても失敗を外に出さず、時間が来たら中身を出さない', async () => {
    const { identity, browser } = await chosen();
    browser.store.broken = true;
    browser.time += 25 * HOUR;
    await expect(identity.used()).resolves.toBeUndefined();
    await expect(identity.lockIfIdle()).resolves.toBeUndefined();
    await browser.idle();
    expect(identity.state().view.screen).not.toBe('open');
  });

  it('新しい復旧キーを送っている間は閉じず、結果を伝える', async () => {
    const { identity, server, browser } = await chosen();
    const next = await noteNewKey(identity);
    const release = server.hold('replaceRecoveryKey');
    const replacing = identity.keys.replaceRecoveryKey(next.slice(-4));
    await expect.poll(() => server.calls.at(-1)).toBe('replaceRecoveryKey');
    browser.time += 25 * HOUR;
    await identity.lockIfIdle();
    release();
    await replacing;
    viewOf(identity, 'recovery-key-replaced');
  });

  it('鍵を閉じた理由は、ほかのタブでも同じように伝える', async () => {
    const { identity, browser } = await chosen();
    const other = await browser.open();
    browser.time += 25 * HOUR;
    await other.lockIfIdle();
    await browser.idle();
    for (const tab of [other, identity]) {
      expect(tab.state().view).toMatchObject({ screen: 'entry', notice: 'idle-locked' });
    }
  });

  it('つながらないまま閉じて、開き直してから電波が戻っても、理由を取り違えない', async () => {
    const { browser, server } = await chosen();
    server.offline = true;
    browser.time += 25 * HOUR;
    await browser.open();
    await browser.idle();
    expect(browser.store.current).toBeNull();
    server.offline = false;
    const reopened = await browser.open();
    expect(reopened.state().view).not.toMatchObject({ notice: 'keys-lost' });
  });
});
