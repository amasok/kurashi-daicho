// 設定の「ログインと鍵」からの、鍵の変更と、「使わないときは鍵を閉じる」
import { MAX_PASSKEYS } from '@torisetsu/domain/identity';
import { describe, expect, it, vi } from 'vitest';
import type { Identity, KeyChange, View } from '../src/contexts/identity/index.ts';
import { CODE, FakeAuthenticator, FakeBrowser, type FakeServer } from './support/fakes.ts';

const HANAKO = 'hanako@example.com';
const HOUR = 60 * 60_000;

function viewOf<Screen extends View['screen']>(identity: Identity, screen: Screen) {
  const { view, problem } = identity.state();
  expect([view.screen, problem]).toEqual([screen, null]);
  return view as Extract<View, { screen: Screen }>;
}

async function enter(identity: Identity) {
  await identity.requestCode(HANAKO);
  await identity.verifyCode(CODE);
}

/** 登録し、パスキーを 1 つ作る */
async function signUp({ remember = true } = {}) {
  const authenticator = new FakeAuthenticator();
  const browser = new FakeBrowser(undefined, authenticator);
  const identity = await browser.open();
  await enter(identity);
  const { text: recoveryKey } = viewOf(identity, 'recovery-key');
  await identity.recoveryKeySaved();
  await identity.register(recoveryKey.slice(-4), remember);
  await identity.createPasskey();
  viewOf(identity, 'open');
  const [passkeyId = ''] = browser.server.passkeys.keys();
  return { browser, server: browser.server, authenticator, identity, recoveryKey, passkeyId };
}

const allZero = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

async function change(
  identity: Identity,
  keyChange: KeyChange,
  method: Parameters<Identity['keys']['open']>[0] = 'passkey',
) {
  await identity.keys.start(keyChange);
  expect(viewOf(identity, 'key-unlock').change).toEqual(keyChange);
  await identity.keys.open(method);
}

/** 新しい復旧キーを控え、最後の 4 文字を入れる手前まで進む */
async function noteNewKey(identity: Identity) {
  await change(identity, { kind: 'replace-recovery-key' });
  const { text } = viewOf(identity, 'new-recovery-key');
  await identity.keys.recoveryKeySaved();
  viewOf(identity, 'new-recovery-key-check');
  return text;
}

/** 新しい端末で、復旧キーで開けるか */
async function opensWith(server: FakeServer, recoveryKey: string): Promise<boolean> {
  const { session } = server;
  const identity = await new FakeBrowser(server).open();
  server.session = null;
  await identity.start();
  await enter(identity);
  await identity.unlockWithRecoveryKey(recoveryKey, false);
  const { view, problem } = identity.state();
  server.session = session;
  if (view.screen !== 'open') expect(problem).toBe('recovery-key-wrong');
  return view.screen === 'open';
}

describe('パスキーを消す', () => {
  const remove = (id: string): KeyChange => ({ kind: 'remove-passkey', id, label: 'mac' });

  it('消して知らせ、端末の認証器にも伝え、使った鍵を残さない', async () => {
    const { identity, server, authenticator, passkeyId } = await signUp();
    await change(identity, remove(passkeyId));
    expect(viewOf(identity, 'open').connection).toBe('online');
    expect(identity.state().notice).toBe('passkey-removed');
    expect(server.passkeys.size).toBe(0);
    expect(authenticator.forgotten).toEqual([passkeyId]);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
    await identity.keys.start({ kind: 'add-passkey' });
    expect(identity.state().notice).toBeNull();
  });

  it('応答が届かなくても、消えていれば済んだと分かる', async () => {
    const { identity, server, passkeyId } = await signUp();
    server.lose('removePasskey');
    await change(identity, remove(passkeyId));
    viewOf(identity, 'open');
    expect(identity.state().notice).toBe('passkey-removed');
  });

  it('届かなかったときは、消えたことにせず、もう一度試せる', async () => {
    const { identity, server, authenticator, passkeyId, recoveryKey } = await signUp();
    server.fail('removePasskey');
    await change(identity, remove(passkeyId), { recoveryKey });
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'unreachable',
      notice: null,
    });
    expect([server.passkeys.size, authenticator.forgotten]).toEqual([1, []]);
    await identity.keys.open({ recoveryKey });
    expect(identity.state().notice).toBe('passkey-removed');
  });

  it('いまのログインに使ったものを消すと、ログインが切れたと伝え、端末の鍵は残す', async () => {
    const { identity, server, browser, passkeyId } = await signUp();
    server.startedBy = passkeyId;
    await change(identity, remove(passkeyId));
    expect(viewOf(identity, 'open').connection).toBe('signed-out');
    expect(identity.state().notice).toBe('passkey-removed');
    expect(browser.store.current).not.toBeNull();
  });
});

it('上限まで足していたら、認証器を呼ばずに断る', async () => {
  const { identity, server, authenticator, passkeyId } = await signUp();
  const passkey = server.passkeys.get(passkeyId);
  if (!passkey) throw new Error('unexpected');
  for (let index = 1; index < MAX_PASSKEYS; index += 1) {
    server.passkeys.set(`passkey-${String(index)}`, passkey);
  }
  await change(identity, { kind: 'add-passkey' });
  const asked = authenticator.asked.length;
  await identity.createPasskey();
  expect(identity.state().problem).toBe('passkey-limit');
  expect(authenticator.asked).toHaveLength(asked);
});

describe('復旧キーを作り直す', () => {
  it('確かめてから替え、新しいほうだけで開ける', async () => {
    const { identity, server, recoveryKey } = await signUp();
    const next = await noteNewKey(identity);
    expect(identity.state().drafting).toBe(true);
    await identity.keys.replaceRecoveryKey('0000');
    expect(identity.state().problem).toBe('ending-mismatch');
    expect(server.calls).not.toContain('replaceRecoveryKey');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    viewOf(identity, 'recovery-key-replaced');
    expect(identity.state().drafting).toBe(false);
    expect(allZero(server.authKeys)).toBe(true);
    await identity.keys.leave();
    expect(viewOf(identity, 'open').connection).toBe('online');
    expect([await opensWith(server, next), await opensWith(server, recoveryKey)]).toEqual([
      true,
      false,
    ]);
  });

  it('送る前にやめたら、いま見せたものは使えないと伝える', async () => {
    const { identity, server, recoveryKey } = await signUp();
    await noteNewKey(identity);
    await identity.keys.leave();
    viewOf(identity, 'open');
    expect(identity.state().notice).toBe('recovery-key-abandoned');
    expect(await opensWith(server, recoveryKey)).toBe(true);
  });

  it('応答だけが届かなければ、包みを受け取り直して、替わったと分かる', async () => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    server.lose('replaceRecoveryKey');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    viewOf(identity, 'recovery-key-replaced');
    expect(await opensWith(server, next)).toBe(true);
  });

  it('1 日の数に達していたら、前のものが使えるまま、理由を伝えて、同じものを送り直せる', async () => {
    const { identity, server, recoveryKey } = await signUp();
    const next = await noteNewKey(identity);
    server.fail('replaceRecoveryKey', 'daily-limit');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(identity.state()).toMatchObject({
      view: { screen: 'new-recovery-key-check' },
      problem: 'daily-limit',
    });
    expect(await opensWith(server, recoveryKey)).toBe(true);
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    viewOf(identity, 'recovery-key-replaced');
  });

  it.each(['届いていた', '届いていなかった'])(
    '確かめることもできなければ、両方を残すよう伝え、つながれば決まる (%s)',
    async (arrived) => {
      const { identity, server, recoveryKey } = await signUp();
      const next = await noteNewKey(identity);
      if (arrived === '届いていた') server.lose('replaceRecoveryKey');
      else server.fail('replaceRecoveryKey');
      server.fail('recoveryKeyWrap');
      await identity.keys.replaceRecoveryKey(next.slice(-4));
      expect(identity.state()).toMatchObject({
        view: { screen: 'recovery-key-unknown' },
        problem: 'unreachable',
        drafting: true,
      });
      server.offline = true;
      await identity.keys.retryRecoveryKey();
      expect(identity.state().view.screen).toBe('recovery-key-unknown');
      server.offline = false;
      await identity.keys.retryRecoveryKey();
      viewOf(identity, 'recovery-key-replaced');
      expect([await opensWith(server, next), await opensWith(server, recoveryKey)]).toEqual([
        true,
        false,
      ]);
    },
  );

  it('届かず、まだ替わっていないだけでは、使えないと決めない。遅れて届くかもしれないため', async () => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    server.fail('replaceRecoveryKey');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(identity.state().view.screen).toBe('recovery-key-unknown');
    await identity.keys.leave();
    expect(identity.state().notice).toBe('recovery-key-uncertain');
  });

  it('ほかの端末が先に替えていたら、控えたものは使えないと伝える', async () => {
    const { identity, server, browser } = await signUp();
    const next = await noteNewKey(identity);
    const other = await browser.open();
    const theirs = await noteNewKey(other);
    await other.keys.replaceRecoveryKey(theirs.slice(-4));
    viewOf(other, 'recovery-key-replaced');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(viewOf(identity, 'new-recovery-key-void').reason).toBe('replaced-elsewhere');
    expect([await opensWith(server, theirs), await opensWith(server, next)]).toEqual([true, false]);
  });

  it('回数の上限で断られたら、替わっていないと分かり、同じものを送り直せる', async () => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    server.fail('replaceRecoveryKey', 'too-many-requests');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(identity.state()).toMatchObject({
      view: { screen: 'new-recovery-key-check' },
      problem: 'too-many-requests',
    });
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    viewOf(identity, 'recovery-key-replaced');
  });

  it('済んでいるのに断られ、確かめることもできなければ、使えないと言わない', async () => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    server.lose('replaceRecoveryKey', 'too-many-requests');
    server.fail('recoveryKeyWrap', 'too-many-requests');
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(identity.state().view.screen).toBe('recovery-key-unknown');
    await identity.keys.retryRecoveryKey();
    viewOf(identity, 'recovery-key-replaced');
    expect(await opensWith(server, next)).toBe(true);
  });

  it.each([
    ['ログインが切れて', (server: FakeServer) => (server.session = null)],
    [
      '別のアカウントに入られて',
      (server: FakeServer) =>
        (server.session = {
          state: 'open',
          sessionId: 'session',
          accountId: 'another',
          deviceId: null,
        }),
    ],
  ])('%s いたら、送らずに、控えたものは使えないと伝える', async (_name, replaceSession) => {
    const { identity, server } = await signUp();
    const next = await noteNewKey(identity);
    replaceSession(server);
    await identity.keys.replaceRecoveryKey(next.slice(-4));
    expect(viewOf(identity, 'new-recovery-key-void').reason).toBe('not-replaced');
    expect(server.calls).not.toContain('replaceRecoveryKey');
  });

  it('控えた後に、ほかのタブでログアウトしても、控えたものが使えないと伝える', async () => {
    const { identity, browser } = await signUp();
    await noteNewKey(identity);
    const other = await browser.open();
    await other.signOut();
    await browser.idle();
    expect(viewOf(identity, 'new-recovery-key-void').reason).toBe('not-replaced');
    await identity.keys.leave();
    viewOf(identity, 'entry');
  });

  it('送っている間に、ほかのタブでログアウトしても、結果を伝える', async () => {
    const { identity, browser, server } = await signUp();
    const next = await noteNewKey(identity);
    const other = await browser.open();
    const release = server.hold('replaceRecoveryKey');
    const replacing = identity.keys.replaceRecoveryKey(next.slice(-4));
    await expect.poll(() => server.calls.at(-1)).toBe('replaceRecoveryKey');
    const signingOut = other.signOut();
    await expect.poll(() => other.state().view.screen).toBe('entry');
    release();
    await Promise.all([replacing, signingOut]);
    viewOf(identity, 'recovery-key-replaced');
    await identity.keys.leave();
    viewOf(identity, 'entry');
  });
});

describe('何も変えずに、本人かどうかを確かめる', () => {
  it('パスキーか復旧キーで開けたときだけ true。画面を替えず、使った鍵を残さない', async () => {
    const { identity, authenticator, recoveryKey } = await signUp();
    const { account } = viewOf(identity, 'open');
    expect(await identity.keys.canUsePasskey()).toBe(true);
    const screens = new Set<string>();
    const stop = identity.subscribe(() => screens.add(identity.state().view.screen));
    expect(await identity.keys.confirm('passkey')).toBe(true);
    expect(await identity.keys.confirm({ recoveryKey })).toBe(true);
    stop();
    expect([...screens]).toEqual(['open']);
    expect(viewOf(identity, 'open').account.accountId).toBe(account.accountId);
    expect(allZero(authenticator.outputs)).toBe(true);
  });

  it('違う復旧キー・取り消したパスキー・つながらないときは false で、理由を伝える', async () => {
    const { identity, authenticator, server, recoveryKey } = await signUp();
    const { recoveryKey: others } = await signUp();
    const problemAfter = async (method: Parameters<Identity['keys']['confirm']>[0]) => {
      expect(await identity.keys.confirm(method)).toBe(false);
      expect(identity.state().view.screen).toBe('open');
      return identity.state().problem;
    };
    expect(await problemAfter({ recoveryKey: others })).toBe('recovery-key-wrong');
    expect(await problemAfter({ recoveryKey: 'ABC' })).toBe('recovery-key-typo');
    authenticator.fail('get');
    expect(await problemAfter('passkey')).toBe('passkey-cancelled');
    server.offline = true;
    expect(await problemAfter({ recoveryKey })).toBe('unreachable');
  });

  it('確かめている間にログインが切れたら、true にしない', async () => {
    const { identity, authenticator, server } = await signUp();
    const release = authenticator.hold();
    const confirmed = identity.keys.confirm('passkey');
    await vi.waitFor(() => {
      expect(authenticator.asked.at(-1)).toBe('get');
    });
    server.session = null;
    release();
    expect(await confirmed).toBe(false);
  });
});

describe('ほかの端末', () => {
  /** 同じアカウントに、別の端末からも入る */
  async function withOther() {
    const base = await signUp();
    const { server, recoveryKey } = base;
    const mine = server.session;
    server.session = null;
    const phone = new FakeBrowser(server);
    const other = await phone.open();
    await enter(other);
    await other.unlockWithRecoveryKey(recoveryKey, true);
    viewOf(other, 'open');
    const id = phone.store.current?.deviceId ?? '';
    server.session = mine;
    return { ...base, phone, other, id };
  }

  it('外された端末は、次につながったときに、ほかのタブも含めて鍵を消す', async () => {
    const { identity, server, phone, other, id } = await withOther();
    const tab = phone.tab();
    const mine = server.session;
    server.session = null;
    await tab.start();
    expect(viewOf(tab, 'open').connection).toBe('signed-out');
    server.session = mine;

    await change(identity, { kind: 'remove-device', id, label: 'mac' });
    expect(identity.state().notice).toBe('device-removed');
    expect((await identity.keys.summary()).devices.map((device) => device.id)).not.toContain(id);

    server.session = null;
    server.offline = true;
    await other.wake();
    viewOf(other, 'open');
    expect(phone.store.current).not.toBeNull();
    server.offline = false;
    await other.wake();
    await phone.idle();
    expect(viewOf(other, 'entry').notice).toBe('device-removed');
    viewOf(tab, 'entry');
    expect(phone.store.current).toBeNull();
  });

  it('ログアウトさせられただけの端末は、鍵を残す', async () => {
    const { identity, server, phone, other } = await withOther();
    await change(identity, { kind: 'end-other-sessions' });
    expect(identity.state().notice).toBe('other-sessions-ended');
    server.session = null;
    await other.wake();
    expect(viewOf(other, 'open').connection).toBe('signed-out');
    expect(phone.store.current).not.toBeNull();
  });

  it('設定を出したときに外されたと分かれば、鍵を消す', async () => {
    const { identity, browser, server } = await signUp();
    server.removeDevices();
    await expect(identity.keys.summary()).rejects.toThrow('unauthenticated');
    await browser.idle();
    expect(viewOf(identity, 'entry').notice).toBe('device-removed');
    expect(browser.store.current).toBeNull();
  });
});

describe('使わないときは鍵を閉じる', () => {
  it('選ばなければ、いつまでも残す', async () => {
    const { browser } = await signUp();
    browser.time += 1000 * HOUR;
    viewOf(await browser.open(), 'open');
  });

  it.each([true, false])('24 時間で、つながらなくても消す (つながる: %s)', async (online) => {
    const { identity, browser, server, recoveryKey } = await signUp();
    await identity.setLocksWhenIdle(true);
    browser.time += 24 * HOUR - 1;
    viewOf(await browser.open(), 'open');
    browser.time += 1;
    server.offline = !online;
    const next = await browser.open();
    expect(browser.store.current).toBeNull();
    server.offline = false;
    await next.start();
    expect(viewOf(next, 'entry').notice).toBe('idle-locked');
    // 設定は残り、開き直した直後には閉じない
    await enter(next);
    await next.unlockWithRecoveryKey(recoveryKey, true);
    viewOf(next, 'open');
    expect(await next.locksWhenIdle()).toBe(true);
    viewOf(await browser.open(), 'open');
  });

  it('使っている間は延び、開いたままでも、触らなければ閉じる', async () => {
    const { identity, browser } = await signUp();
    const other = await browser.open();
    await identity.setLocksWhenIdle(true);
    browser.time += 20 * HOUR;
    await identity.used();
    browser.time += 20 * HOUR;
    await other.lockIfIdle();
    viewOf(other, 'open');
    browser.time += 4 * HOUR;
    await other.used();
    await browser.idle();
    expect(browser.store.current).toBeNull();
    viewOf(other, 'entry');
    viewOf(identity, 'entry');
  });

  it('起動の確かめの途中で時間が来ても、止まらずに入口まで進む', async () => {
    const { identity, browser, server } = await signUp();
    await identity.setLocksWhenIdle(true);
    const tab = browser.tab();
    const release = server.hold('session');
    const starting = tab.start();
    await expect.poll(() => tab.state().view.screen).toBe('open');
    browser.time += 24 * HOUR;
    await tab.lockIfIdle();
    const again = tab.used();
    release();
    await Promise.all([starting, again]);
    await browser.idle();
    expect(viewOf(tab, 'entry').notice).toBe('idle-locked');
  });

  it('外せば、もう閉じない', async () => {
    const { identity, browser } = await signUp();
    await identity.setLocksWhenIdle(true);
    await identity.setLocksWhenIdle(false);
    browser.time += 100 * HOUR;
    await identity.lockIfIdle();
    viewOf(identity, 'open');
  });

  it('閉じた後は、コードだけでは開けない', async () => {
    const { identity, browser } = await signUp();
    await identity.setLocksWhenIdle(true);
    browser.server.session = null;
    await identity.start();
    identity.signIn();
    await identity.requestCode(HANAKO);
    browser.time += 24 * HOUR;
    await identity.verifyCode(CODE);
    viewOf(identity, 'unlock');
    expect(browser.store.current).toBeNull();
  });
});

describe('使える人を足す', () => {
  const ADDED = 'added@example.com';

  async function operator() {
    const at = await signUp();
    at.server.isOperator = true;
    const add = async (input = ADDED) => {
      await at.identity.people.add(input);
      viewOf(at.identity, 'key-unlock');
      await at.identity.keys.open('passkey');
    };
    return { ...at, add };
  }

  it('鍵を開いて足し、使った鍵を残さない。画面を離れたら、伝えたことを消す', async () => {
    const { identity, server, authenticator, add } = await operator();
    await add(' Added@Example.com ');
    viewOf(identity, 'open');
    expect(identity.state().notice).toBe('person-added');
    expect((await identity.people.list()).people.map(({ email }) => email)).toEqual([ADDED]);
    expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
    identity.people.leave();
    expect(identity.state().notice).toBeNull();
  });

  it('アドレスの形がおかしければ、鍵を開く前に伝える', async () => {
    const { identity, server } = await operator();
    await identity.people.add('added@');
    expect(identity.state()).toMatchObject({ view: { screen: 'open' }, problem: 'invalid-email' });
    expect(server.calls).not.toContain('addPerson');
  });

  it('応答が届かなくても、足せていれば済んだと分かる', async () => {
    const { identity, server, add } = await operator();
    server.lose('addPerson');
    await add();
    viewOf(identity, 'open');
    expect(identity.state().notice).toBe('person-added');
  });

  it('届かなければ、鍵を開く画面に残り、もう一度押せる', async () => {
    const { identity, server, add } = await operator();
    server.fail('addPerson');
    await add();
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'unreachable',
    });
    await identity.keys.open('passkey');
    expect(identity.state().notice).toBe('person-added');
  });

  it.each([
    ['daily-limit', 'daily-limit'],
    ['proof-rejected', 'key-not-changed'],
    ['unreachable', 'unreachable'],
    ['trouble', 'trouble'],
  ] as const)(
    '許可から外れている人が一覧にいても、足せていなければ、足したと伝えない (%s)',
    async (code, problem) => {
      const { identity, server, add } = await operator();
      server.unlisted.add(ADDED);
      server.fail('addPerson', code);
      await add();
      expect(identity.state()).toMatchObject({ problem, notice: null });
    },
  );

  it('もう使える人・上限・運営者でないときは、一覧に戻って伝える', async () => {
    const { identity, server, add } = await operator();
    await add();
    await add();
    // いま足したとは伝えない
    expect(identity.state()).toMatchObject({
      ...{ view: { screen: 'open' }, problem: 'already-listed', notice: null },
    });
    await add('second@example.com');
    await add('third@example.com');
    await add('fourth@example.com');
    expect(identity.state()).toMatchObject({ view: { screen: 'open' }, problem: 'people-full' });
    server.isOperator = false;
    await add('fifth@example.com');
    expect(identity.state()).toMatchObject({ view: { screen: 'open' }, problem: 'forbidden' });
  });

  describe('待っている人', () => {
    async function waiting() {
      const at = await operator();
      expect(await at.identity.waitlist.join(' Added@Example.com ')).toBeNull();
      const [person] = (await at.identity.people.waiting()).people;
      if (!person) throw new Error('not waiting');
      expect(person.email).toBe(ADDED);
      const approve = async () => {
        await at.identity.people.approve(person);
        viewOf(at.identity, 'key-unlock');
        await at.identity.keys.open('passkey');
      };
      return { ...at, person, approve };
    }

    it('鍵を開いて使えるようにし、使った鍵を残さない', async () => {
      const { identity, server, authenticator, approve } = await waiting();
      await approve();
      viewOf(identity, 'open');
      expect(identity.state().notice).toBe('person-approved');
      expect([...server.added.values()]).toEqual([ADDED]);
      expect((await identity.people.waiting()).count).toBe(0);
      expect(allZero([...server.authKeys, ...authenticator.outputs])).toBe(true);
    });

    it('応答が届かなくても、足せていれば済んだと分かる', async () => {
      const { identity, server, approve } = await waiting();
      server.lose('approveWaiting');
      await approve();
      expect(identity.state()).toMatchObject({ notice: 'person-approved', problem: null });
    });

    it('もういない・上限のときは、一覧に戻って伝える', async () => {
      const { identity, server, person, approve } = await waiting();
      for (const name of ['a', 'b', 'c']) server.added.set(name, `${name}@example.com`);
      await approve();
      expect(identity.state()).toMatchObject({
        ...{ view: { screen: 'open' }, problem: 'people-full', notice: null },
      });
      expect(await identity.people.dismiss(person.id)).toBeNull();
      await approve();
      expect(identity.state()).toMatchObject({
        ...{ view: { screen: 'open' }, problem: 'not-waiting', notice: null },
      });
    });

    it('申し込めなければ、理由を返す', async () => {
      const { identity, server } = await operator();
      expect(await identity.waitlist.join('added@')).toBe('invalid-email');
      expect(server.calls).not.toContain('joinWaitlist');
      server.fail('joinWaitlist', 'daily-limit');
      expect(await identity.waitlist.join(ADDED)).toBe('daily-limit');
      server.waitlistOpen = false;
      expect(await identity.waitlist.join(ADDED)).toBe('closed');
      expect(await identity.waitlist.isOpen()).toBe(false);
    });
  });

  it('外せなければ、理由を返す', async () => {
    const { identity, server, add } = await operator();
    await add();
    const [id = ''] = server.added.keys();
    server.fail('removePerson', 'person-in-use');
    expect(await identity.people.remove(id)).toBe('person-in-use');
    expect(await identity.people.remove(id)).toBeNull();
    expect(server.added.size).toBe(0);
  });
});
