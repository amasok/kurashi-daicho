// エージェントをつなぐ流れ。トークンの文字列を、いつ見せ、いつ捨てるか
import {
  type AgentToken,
  deriveAgentTokenLookup,
  importVaultKey,
  unwrapSecret,
  wrappingKeyFromAgentToken,
} from '@torisetsu/crypto';
import type { AgentLoosening } from '@torisetsu/domain/agent';
import { describe, expect, it, vi } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import type { AgentErrorCode } from '../src/contexts/agent/application/ports.ts';
import { parseAgentName } from '../src/contexts/agent/application/sealed-token.ts';
import type { Agents } from '../src/contexts/agent/index.ts';
import { fromBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import type { Library } from '../src/contexts/library/index.ts';
import { FakeAgentServer } from './support/agents.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { noHouseholds } from './support/household.ts';

const HANAKO = 'hanako@example.com';
const TARO = 'taro@example.com';
const INPUT = {
  name: 'お手伝いさん',
  canAdd: true,
  canDelete: false,
  shared: [],
  idleDays: 14 as const,
  assetScope: 'none' as const,
};

/** 製品のほうは、ここでは見ない */
const noLibrary = {
  open: () => undefined,
  close: () => undefined,
  sync: () => Promise.resolve(),
  tidy: () => Promise.resolve(),
} as unknown as Library;

async function signUp(identity: Identity, email: string, remember = true): Promise<string> {
  await identity.requestCode(email);
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  await identity.recoveryKeySaved();
  await identity.register(view.text.slice(-4), remember);
  return view.text;
}

async function setUp(remember = true) {
  const browser = new FakeBrowser();
  const server = new FakeAgentServer(browser.server);
  const open = async () => {
    const identity = browser.tab(
      (...given) => agents.connect(...given),
      undefined,
      (...given) => agents.allowVault(...given),
      (...given) => agents.loosen(...given),
    );
    const agents: Agents = server.agents(identity);
    followIdentity(identity, noLibrary, agents, noHouseholds);
    await identity.start();
    return { identity, agents };
  };
  const tab = await open();
  const recoveryKey = await signUp(tab.identity, HANAKO, remember);
  return { browser, server, open, recoveryKey, ...tab };
}

/** 画面と同じ順に、名前を入れてから鍵を開く */
async function connect(identity: Identity, agents: Agents, recoveryKey: string, agent = INPUT) {
  agents.prepare(agent);
  await identity.keys.start({ kind: 'connect-agent', agent });
  await identity.keys.open({ recoveryKey });
}

const screenOf = (identity: Identity) => identity.state().view.screen;
const zeros = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

function madeText(agents: Agents): string {
  const { connecting } = agents.state();
  if (connecting?.step !== 'made') throw new Error(connecting?.step ?? 'none');
  return connecting.text;
}

describe('つなぐ', () => {
  it('文字列を見せ、その文字列だけで保管庫の鍵を開ける。送るものに、文字列も名前も入れない', async () => {
    const { identity, agents, server, browser, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    expect(screenOf(identity)).toBe('open');
    const text = madeText(agents);
    const token = fromBase64Url(text.slice(4)) as AgentToken;
    const [request] = server.requests;
    if (!request) throw new Error('unexpected');
    expect(request.lookup).toEqual(await deriveAgentTokenLookup(token));
    const accountId = [...browser.server.accounts.values()][0]?.id ?? '';
    const vaultKey = await unwrapSecret(
      await wrappingKeyFromAgentToken(token),
      { account: accountId, target: request.vaultId, version: request.keyVersion },
      request.keyWrap,
    );
    await expect(importVaultKey(vaultKey)).resolves.toBeDefined();
    const hex = (bytes: Uint8Array) =>
      Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    for (const value of Object.values(request)) {
      const sent = value instanceof Uint8Array ? hex(value) : String(value);
      expect(sent).not.toContain(hex(token));
      expect(sent).not.toContain(hex(new TextEncoder().encode(INPUT.name)));
      expect(sent).not.toContain(INPUT.name);
    }
    // 使い終わった証しは消す
    expect(zeros(server.authKeys)).toBe(true);

    await agents.refresh();
    expect(agents.state().list).toMatchObject({
      creatable: true,
      agents: [{ name: INPUT.name, canAdd: true, canDelete: false }],
    });
    agents.finish();
    expect(JSON.stringify(agents.state())).not.toContain(text);
    expect(agents.draft()).toBeNull();
  });

  it.each(['unreachable', 'trouble'] as const)(
    '応答が %s なら、文字列を見せずに持ち、同じものを送り直す。作られるのは 1 つだけ',
    async (code) => {
      const { identity, agents, server, recoveryKey } = await setUp();
      server.lose('create', code);
      await connect(identity, agents, recoveryKey);
      expect(agents.state().connecting).toEqual({
        step: 'unknown',
        name: INPUT.name,
        busy: false,
        problem: code,
      });
      server.fail('create');
      await agents.retry();
      expect(agents.state().connecting?.step).toBe('unknown');
      await agents.retry();
      expect(madeText(agents)).toMatch(/^trs_/);
      expect(server.tokens.size).toBe(1);
      expect(server.requests).toHaveLength(3);
      expect(server.requests[1]).toEqual(server.requests[0]);
      expect(server.requests[2]).toEqual(server.requests[0]);
      expect(zeros(server.authKeys)).toBe(true);
    },
  );

  it.each([
    'too-many-requests',
    'unauthenticated',
    'closed',
    'read-only',
    'trouble',
  ] satisfies AgentErrorCode[])(
    '結果が分からないうちに %s と断られても、文字列を捨てない',
    async (code) => {
      const { identity, agents, server, recoveryKey } = await setUp();
      server.lose('create');
      await connect(identity, agents, recoveryKey);
      server.fail('create', code);
      await agents.retry();
      expect(agents.state().connecting).toMatchObject({ step: 'unknown', problem: code });
      await agents.retry();
      madeText(agents);
      expect(server.tokens.size).toBe(1);
    },
  );

  it.each([
    'too-many-agents',
    'daily-limit',
    'read-only',
    'rejected',
    'closed',
  ] satisfies AgentErrorCode[])(
    '%s と断られたら、理由を伝え、入れたものは残し、鍵は消す',
    async (code) => {
      const { identity, agents, server, recoveryKey } = await setUp();
      server.fail('create', code);
      await connect(identity, agents, recoveryKey);
      expect(screenOf(identity)).toBe('open');
      expect(agents.state()).toMatchObject({ connecting: null, problem: code });
      expect(agents.draft()).toEqual(INPUT);
      expect(zeros(server.authKeys)).toBe(true);
      await connect(identity, agents, recoveryKey);
      madeText(agents);
    },
  );

  it('鍵を開けなければ、何も送らない。やめて戻ると、入れたものが残っている', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    agents.prepare(INPUT);
    await identity.keys.start({ kind: 'connect-agent', agent: INPUT });
    await identity.keys.open({ recoveryKey: `${recoveryKey.slice(0, -1)}?` });
    expect(identity.state()).toMatchObject({
      view: { screen: 'key-unlock' },
      problem: 'recovery-key-typo',
    });
    await identity.keys.leave();
    expect([server.requests.length, screenOf(identity)]).toEqual([0, 'open']);
    expect(agents.draft()).toEqual(INPUT);
  });

  it('確かめずにやめたら、文字列と鍵を捨て、名前だけを伝える', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    server.lose('create');
    await connect(identity, agents, recoveryKey);
    agents.finish();
    expect(agents.state()).toMatchObject({ connecting: null, abandoned: INPUT.name });
    expect(zeros(server.authKeys)).toBe(true);
    await agents.retry();
    expect(server.requests).toHaveLength(1);
  });
});

describe('ログアウトと重なる', () => {
  it('ログアウトすると、見せている文字列も、一覧も消える', async () => {
    const { identity, agents, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    await agents.refresh();
    madeText(agents);
    await identity.signOut();
    expect(agents.state()).toEqual({
      list: 'loading',
      vault: null,
      vaultProblem: null,
      loosenProblem: null,
      uses: null,
      connecting: null,
      problem: null,
      abandoned: null,
    });
  });

  it('送っている間にほかのタブでログアウトしたら、文字列を出さず、鍵を消す', async () => {
    const { identity, agents, server, open, recoveryKey } = await setUp();
    const other = await open();
    agents.prepare(INPUT);
    const release = server.hold();
    await identity.keys.start({ kind: 'connect-agent', agent: INPUT });
    const opening = identity.keys.open({ recoveryKey });
    await vi.waitFor(() => {
      expect(server.requests).toHaveLength(1);
    });
    const leaving = other.identity.signOut();
    release();
    await Promise.all([opening, leaving]);
    expect(agents.state().connecting).toBeNull();
    expect(zeros(server.authKeys)).toBe(true);
  });

  it('切れたログインを同じ人が続けたら、結果の分からないものを続けられる。別の人なら捨てる', async () => {
    const { identity, agents, browser, server, recoveryKey } = await setUp();
    server.lose('create');
    await connect(identity, agents, recoveryKey);
    browser.server.session = null;
    await agents.retry();
    expect(agents.state().connecting).toMatchObject({ problem: 'unauthenticated' });
    await browser.idle();
    identity.signIn();
    expect(screenOf(identity)).toBe('entry');
    browser.time += 60 * 60_000;
    await identity.requestCode(HANAKO);
    await identity.verifyCode(CODE);
    expect(screenOf(identity)).toBe('open');
    await agents.retry();
    madeText(agents);

    identity.signIn();
    await signUp(identity, TARO);
    expect(agents.state().connecting).toBeNull();
  });
});

describe('返事を待つ間と、開き直し', () => {
  it('はじめて送って返事を待つ間も、つないでいる途中だと分かり、やめたことにできない', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    const release = server.hold();
    const connecting = connect(identity, agents, recoveryKey);
    await vi.waitFor(() => {
      expect(server.requests).toHaveLength(1);
    });
    expect(agents.state().connecting).toEqual({ step: 'sending', name: INPUT.name });
    agents.finish();
    expect(agents.state().connecting?.step).toBe('sending');
    release();
    await connecting;
    madeText(agents);
  });

  it.each([
    [HANAKO, 'unknown'],
    [TARO, undefined],
  ])('覚えない端末で %s が鍵を開き直すと、作りかけは %s になる', async (email, step) => {
    const { identity, agents, browser, server, recoveryKey } = await setUp(false);
    server.lose('create');
    await connect(identity, agents, recoveryKey);
    browser.server.session = null;
    await agents.retry();
    await browser.idle();
    identity.signIn();
    browser.time += 60 * 60_000;
    if (email === TARO) {
      await signUp(identity, TARO);
    } else {
      await identity.requestCode(email);
      await identity.verifyCode(CODE);
      expect(screenOf(identity)).toBe('unlock');
      await identity.unlockWithRecoveryKey(recoveryKey, false);
    }
    expect(screenOf(identity)).toBe('open');
    expect(agents.state().connecting?.step).toBe(step);
    if (step) {
      await agents.retry();
      madeText(agents);
      expect(server.tokens.size).toBe(1);
    } else {
      expect(zeros(server.authKeys)).toBe(true);
    }
  });

  it('待つ間に同じ人のまま確かめ直しても、一覧と停止の結果を捨てない', async () => {
    const { identity, agents, server, browser, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    const { view } = identity.state();
    if (view.screen !== 'open') throw new Error(view.screen);
    const { accountId, vaults } = view.account;
    // 端末の保存先は、読むたびに新しい並びを返す
    const again = () => {
      agents.open(accountId, [...vaults]);
    };
    const listing = agents.refresh();
    again();
    await listing;
    expect(agents.state().list).toMatchObject({ agents: [{ name: INPUT.name }] });
    const [id = ''] = server.tokens.keys();
    const stopping = agents.stop(id);
    again();
    await stopping;
    expect(agents.state().list).toMatchObject({ agents: [] });
    await browser.idle();
  });
});

describe('一覧と停止', () => {
  it('ほかのタブで別の人が入っていたら、その人の分を見せない', async () => {
    const { identity, agents, browser, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    const { session } = browser.server;
    if (session?.state !== 'open') throw new Error('unexpected');
    browser.server.session = { ...session, accountId: crypto.randomUUID() };
    await agents.refresh();
    expect(agents.state().list).toBe('failed');
    await expect(agents.stop('x')).resolves.toBe('unauthenticated');
  });

  it('止めると一覧から消える。届かなければ残して伝え、もうなければ済んだことにする', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    await agents.refresh();
    const [id = ''] = server.tokens.keys();
    const shown = () => {
      const { list } = agents.state();
      return typeof list === 'object' ? list.agents.map((agent) => agent.id) : list;
    };
    server.fail('stop');
    await expect(agents.stop(id)).resolves.toBe('unreachable');
    expect(shown()).toEqual([id]);
    server.lose('stop');
    await expect(agents.stop(id)).resolves.toBe('unreachable');
    await expect(agents.stop(id)).resolves.toBeNull();
    expect(shown()).toEqual([]);
  });

  it('止める前に聞いた一覧が後から届いても、止めたものを戻さない', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    await agents.refresh();
    const [id = ''] = server.tokens.keys();
    const before = agents.refresh();
    await agents.stop(id);
    await before;
    expect(agents.state().list).toMatchObject({ agents: [] });
  });

  it('名前を開けないものも並べ、止められる', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey);
    const [token] = server.tokens.values();
    if (!token) throw new Error('unexpected');
    server.tokens.set(token.id, { ...token, keyVersion: 2 });
    await agents.refresh();
    expect(agents.state().list).toMatchObject({ agents: [{ id: token.id, name: null }] });
    await expect(agents.stop(token.id)).resolves.toBeNull();
  });

  it('聞き直せなくても、前に聞いたものを出し続ける', async () => {
    const { agents, server } = await setUp();
    server.fail('list');
    await agents.refresh();
    expect(agents.state().list).toBe('failed');
    await agents.refresh();
    server.fail('list');
    await agents.refresh();
    expect(agents.state().list).toEqual({ creatable: true, agents: [] });
  });
});

it.each([
  ['  お手伝い ', 'お手伝い'],
  ['あ'.repeat(40), 'あ'.repeat(40)],
  ['あ'.repeat(41), null],
  [' 　', null],
  ['\ud800', null],
])('名前 %j は %j になる', (input, expected) => {
  expect(parseAgentName(input)).toBe(expected);
});

describe('自分だけの保管庫の設定', () => {
  const allow = async (identity: Identity, recoveryKey: string, setting: 'access' | 'people') => {
    await identity.keys.start({ kind: 'allow-agents', setting });
    await identity.keys.open({ recoveryKey });
  };

  it('許すのは鍵を開いてから、止めるのは鍵を開かずに', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    await agents.askVault();
    expect(agents.state().vault).toEqual({ access: true, people: false });
    await allow(identity, recoveryKey, 'people');
    expect(screenOf(identity)).toBe('open');
    expect(server.vault).toEqual({ access: true, people: true });
    expect(agents.state().vault).toEqual(server.vault);
    expect(zeros(server.authKeys)).toBe(true);
    await agents.stopVault('access');
    expect(server.vault).toEqual({ access: false, people: true });
    expect(agents.state().vault).toEqual(server.vault);
  });

  it('断られたら、理由を出し、設定は元のまま', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    await agents.askVault();
    server.fail('setVault', 'daily-limit');
    await allow(identity, recoveryKey, 'people');
    expect(agents.state()).toMatchObject({
      vault: { access: true, people: false },
      vaultProblem: 'daily-limit',
    });
  });

  it('止めた応答だけが届かなければ、聞き直して合わせる', async () => {
    const { agents, server } = await setUp();
    await agents.askVault();
    server.lose('setVault');
    await agents.stopVault('access');
    expect(agents.state()).toMatchObject({
      ...{ vault: { access: false }, vaultProblem: 'unreachable' },
    });
  });
});

async function connected() {
  const made = await setUp();
  await connect(made.identity, made.agents, made.recoveryKey);
  made.agents.finish();
  await made.agents.refresh();
  const [id = ''] = made.server.tokens.keys();
  const shown = () => {
    const { list } = made.agents.state();
    return typeof list === 'object' ? list.agents[0] : undefined;
  };
  const rest = () => shown()?.rest;
  const places = () => shown()?.places;
  const loosen = async (change: AgentLoosening) => {
    await made.identity.keys.start({ kind: 'loosen-agent', id, name: INPUT.name, change });
    await made.identity.keys.open({ recoveryKey: made.recoveryKey });
  };
  made.server.authKeys.length = 0;
  return { ...made, id, rest, places, loosen };
}

describe('資産を見せる範囲', () => {
  it('作るときに選んだ範囲を送る。広げるのは鍵を開いてから、狭めるのは鍵を開かずに', async () => {
    const { agents, server, id, loosen } = await connected();
    const scope = () => {
      const { list } = agents.state();
      return typeof list === 'object' ? list.agents[0]?.assetScope : undefined;
    };
    expect([server.tokens.get(id)?.assetScope, scope()]).toEqual(['none', 'none']);
    await loosen({ change: 'assets', scope: 'all' });
    expect(scope()).toBe('all');
    expect(server.authKeys).toHaveLength(1);
    expect(zeros(server.authKeys)).toBe(true);
    // 応答だけが届かなくても、聞き直して合わせる
    server.lose('tighten');
    expect(await agents.tighten(id, { change: 'assets', scope: 'prices' })).toBeNull();
    expect(scope()).toBe('prices');
    server.fail('loosen', 'daily-limit');
    await loosen({ change: 'assets', scope: 'all' });
    expect(agents.state().loosenProblem).toMatchObject({ id, problem: 'daily-limit' });
    expect(scope()).toBe('prices');
    expect(server.authKeys).toHaveLength(2);
  });
});

describe('一時停止', () => {
  it('止めるのは鍵を開かずに、再開と長くするのは鍵を開いてから。証しは使い終わったら消す', async () => {
    const { identity, agents, server, id, rest, loosen } = await connected();
    expect(rest()).toMatchObject({ paused: null, idleDays: 14 });
    expect(await agents.tighten(id, { change: 'pause' })).toBeNull();
    expect(rest()?.paused).toBe('person');
    expect(await agents.tighten(id, { change: 'idle', idleDays: 3 })).toBeNull();
    expect(rest()).toMatchObject({ paused: 'person', idleDays: 3 });
    expect(server.authKeys).toHaveLength(0);

    await loosen({ change: 'idle', idleDays: null });
    expect(screenOf(identity)).toBe('open');
    expect(rest()).toMatchObject({ paused: 'person', idleDays: null });
    await loosen({ change: 'resume' });
    expect(rest()?.paused).toBeNull();
    expect(server.tokens.get(id)?.rest).toEqual(rest());
    expect(server.authKeys).toHaveLength(2);
    expect(zeros(server.authKeys)).toBe(true);
  });

  it('断られたら、理由を出し、一覧は元のまま。次に変えると、理由は消える', async () => {
    const { agents, server, id, rest, loosen } = await connected();
    await agents.tighten(id, { change: 'pause' });
    server.fail('loosen', 'daily-limit');
    await loosen({ change: 'resume' });
    expect(agents.state().loosenProblem).toMatchObject({ id, problem: 'daily-limit' });
    expect(rest()?.paused).toBe('person');
    await loosen({ change: 'resume' });
    expect(agents.state().loosenProblem).toBeNull();
    server.fail('tighten');
    expect(await agents.tighten(id, { change: 'pause' })).toBe('unreachable');
    expect(rest()?.paused).toBeNull();
  });

  it('応答だけが届かなくても、聞き直して合わせ、できていれば失敗の文を残さない', async () => {
    const { agents, server, id, rest, loosen } = await connected();
    server.lose('tighten');
    expect(await agents.tighten(id, { change: 'pause' })).toBeNull();
    expect(rest()?.paused).toBe('person');
    server.lose('loosen');
    await loosen({ change: 'resume' });
    expect(agents.state().loosenProblem?.problem).toBe('unreachable');
    await agents.refresh();
    expect(agents.state().loosenProblem).toBeNull();
    expect(rest()?.paused).toBeNull();
  });

  it('一時停止を知らないサーバーの一覧も、そのまま読める', async () => {
    const { agents, server, id, rest } = await connected();
    const token = server.tokens.get(id);
    if (!token) throw new Error('unexpected');
    server.tokens.set(id, { ...token, rest: null });
    await agents.refresh();
    expect(rest()).toBeNull();
  });
});

describe('使える国と、使った記録', () => {
  const BLOCKED = { country: 'US', at: 1 };

  async function away() {
    const made = await connected();
    const token = made.server.tokens.get(made.id);
    if (!token) throw new Error('unexpected');
    const places = { anywhere: false, countries: ['JP'], blocked: [BLOCKED] };
    made.server.tokens.set(made.id, { ...token, places });
    await made.agents.refresh();
    return made;
  }

  it('減らすのは鍵を開かずに、増やすのは鍵を開いてから。証しは使い終わったら消す', async () => {
    const { agents, server, id, places, loosen } = await away();
    expect(places()).toEqual({ anywhere: false, countries: ['JP'], blocked: [BLOCKED] });
    await loosen({ change: 'allow-country', country: 'US' });
    expect(places()).toEqual({ anywhere: false, countries: ['JP', 'US'], blocked: [] });
    await loosen({ change: 'anywhere' });
    expect(places()?.anywhere).toBe(true);
    expect(server.authKeys).toHaveLength(2);
    expect(zeros(server.authKeys)).toBe(true);
    expect(await agents.tighten(id, { change: 'usual-countries' })).toBeNull();
    expect(await agents.tighten(id, { change: 'forbid-country', country: 'JP' })).toBeNull();
    expect(places()).toEqual({ anywhere: false, countries: ['US'], blocked: [] });
    expect(server.tokens.get(id)?.places).toEqual(places());
    expect(server.authKeys).toHaveLength(2);
  });

  it('断られたら理由を出し、応答だけが届かなければ、聞き直して合わせる', async () => {
    const { agents, server, id, places, loosen } = await away();
    const change = { change: 'allow-country', country: 'US' } as const;
    server.fail('loosen', 'too-many-countries');
    await loosen(change);
    expect(agents.state().loosenProblem).toEqual({ id, change, problem: 'too-many-countries' });
    expect(places()?.countries).toEqual(['JP']);
    server.lose('loosen');
    await loosen(change);
    expect(agents.state().loosenProblem?.problem).toBe('unreachable');
    await agents.refresh();
    expect(agents.state().loosenProblem).toBeNull();
    server.lose('tighten');
    expect(await agents.tighten(id, { change: 'forbid-country', country: 'JP' })).toBeNull();
    expect(places()?.countries).toEqual(['US']);
  });

  it('使った記録を聞く。聞き直せなくても前のものを出し、閉じたら捨てる', async () => {
    const { identity, agents, server, id } = await connected();
    const use = { day: '2026-12-30', place: null, reads: 1, writes: 0, deletes: 0, lastAt: 1 };
    server.uses.set(id, [use]);
    server.fail('uses');
    await agents.askUses(id);
    expect(agents.state().uses).toEqual({ id, list: 'failed' });
    await agents.askUses(id);
    expect(agents.state().uses).toEqual({ id, list: [use] });
    server.fail('uses');
    await agents.askUses(id);
    expect(agents.state().uses).toEqual({ id, list: [use] });

    const release = server.hold();
    const asking = agents.askUses('other');
    expect(agents.state().uses).toEqual({ id: 'other', list: 'loading' });
    // 聞き終わるのを待ってから、ログアウトする
    const leaving = identity.signOut();
    release();
    await Promise.all([asking, leaving]);
    expect(agents.state().uses).toBeNull();
  });
});
