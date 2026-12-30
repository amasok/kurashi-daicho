// 共有の保管庫をエージェントに使わせる画面の側を、壊しにいく。名前は架空のもの
import { type Bytes, encryptRecord, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noticeText } from '../src/contexts/household/ui/messages.ts';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

/** 開いた鍵のバイト列。使い終わったら、どれも 0 になる */
const unwrapped: Uint8Array[] = [];
vi.mock('@torisetsu/crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('@torisetsu/crypto')>();
  return {
    ...real,
    unwrapSecret: async (...given: Parameters<typeof real.unwrapSecret>) => {
      const secret = await real.unwrapSecret(...given);
      unwrapped.push(secret);
      return secret;
    },
  };
});
afterEach(() => {
  unwrapped.length = 0;
});

const AGENT = {
  name: 'お手伝いさん',
  canAdd: true,
  canDelete: false,
  idleDays: 14 as const,
  assetScope: 'none' as const,
};
const zeros = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

/** オーナーのあおいと、編集できるそら */
async function two() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: 'みどり家', memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  const secret = await aoi.invite('edit');
  aoi.households.dismiss();
  await sora.join(secret, 'そら');
  await aoi.refresh();
  await aoi.review();
  await aoi.households.approve();
  await aoi.idle();
  await aoi.refresh();
  await sora.refresh();
  const { id } = aoi.household;
  const home: Home = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
  return { server, aoi, sora, id, home };
}

async function connect(tab: Tab, shared: readonly string[]) {
  const agent = { ...AGENT, shared };
  tab.agents.prepare(agent);
  await tab.identity.keys.start({ kind: 'connect-agent', agent });
  await tab.identity.keys.open({ recoveryKey: tab.recoveryKey });
  await tab.idle();
}

describe('つなぐときの鍵の後始末', () => {
  it('うまくいったときは、開いた鍵をどれも消す', async () => {
    const { aoi, id } = await two();
    unwrapped.length = 0;
    await connect(aoi, [id]);
    expect(aoi.agentServer.requests).toHaveLength(1);
    expect(unwrapped.length).toBeGreaterThan(0);
    expect(zeros(unwrapped)).toBe(true);
  });

  it('2 つ目が開けなければ、先に開いた 1 つ目の鍵も消して、何も送らない', async () => {
    const { aoi, id } = await two();
    unwrapped.length = 0;
    await connect(aoi, [id, 'elsewhere']);
    expect(aoi.agents.state().problem).toBe('vault-unavailable');
    expect(aoi.agentServer.requests).toEqual([]);
    expect(unwrapped.length).toBeGreaterThan(0);
    expect(zeros(unwrapped)).toBe(true);
  });

  it('自分だけの鍵の包みを聞けなければ、開いた共有の鍵を消して、何も送らない', async () => {
    const { aoi, id } = await two();
    const lent: Uint8Array[] = [];
    const lend = aoi.households.lendKeys;
    aoi.households.lendKeys = async (...given) => {
      const keys = await lend(...given);
      // 共有の鍵を開いた後に聞く、自分だけの鍵の包みを失敗させる
      aoi.browser.server.fail('vaultKeyWraps');
      lent.push(...keys.map(({ key }) => key));
      return keys;
    };
    await connect(aoi, [id]);
    expect(aoi.agentServer.requests).toEqual([]);
    expect(aoi.agents.state().problem).not.toBeNull();
    expect(lent).toHaveLength(1);
    expect(zeros(lent)).toBe(true);
  });

  it('選んだ後に保管庫から外された人は、つなげない', async () => {
    const { aoi, sora, id } = await two();
    await aoi.change({ kind: 'rotate', household: id, keep: [], remove: [sora.accountId] });
    expect(aoi.households.state().problem).toBeNull();
    await connect(sora, [id]);
    expect(sora.agents.state()).toMatchObject({ connecting: null, problem: 'vault-unavailable' });
    expect(sora.agentServer.requests).toEqual([]);
  });

  it('鍵が入れ替わった後は、いまの版の鍵を包んで渡す', async () => {
    const { aoi, sora, id } = await two();
    await aoi.change({ kind: 'rotate', household: id, keep: [], remove: [sora.accountId] });
    await connect(aoi, [id]);
    expect(aoi.agentServer.requests[0]?.shared).toMatchObject([{ vaultId: id, keyVersion: 2 }]);
  });
});

describe('壊れた知らせ', () => {
  const sealed = async (tab: Tab, id: string, event: string, plaintext: string): Promise<Bytes> => {
    const vault = tab.keysOf(id)?.vault ?? expect.fail('鍵がない');
    const context = { vault: id, keyVersion: vault.keyVersion, id: event, version: 1 };
    const key = await recordKeyFromVaultKey(vault.key);
    const bytes = new TextEncoder().encode(plaintext);
    return encryptRecord(key, { ...context, type: 'household-event' }, bytes);
  };

  const BROKEN = [
    'null',
    '[]',
    '"x"',
    '{',
    '{"format":2,"agent":"新しい形","name":"新しい形"}',
    '{"format":1,"agent":"\\u202e\\u200b","name":"   "}',
  ];
  const KINDS = [
    'agents-changed',
    'agent-allowed',
    'agent-added',
    'agent-edited',
    'agent-deleted',
  ] as const;

  it.each(KINDS)('%s の中身が壊れていても、定型の文にする', async (kind) => {
    const { server, aoi, id, home } = await two();
    const events = await Promise.all(
      BROKEN.map(async (plaintext) => {
        const event = crypto.randomUUID();
        const content = await sealed(aoi, id, event, plaintext);
        return { id: event, keyVersion: 1, content };
      }),
    );
    // 開けない中身も混ぜる
    events.push({ id: crypto.randomUUID(), keyVersion: 1, content: new Uint8Array(3) });
    events.push({ id: crypto.randomUUID(), keyVersion: 9, content: new Uint8Array(64) });
    for (const event of events) {
      home.events.push({ ...event, kind, accountId: 'nobody', createdAt: (server.time += 1) });
    }
    await aoi.refresh();
    const found = (await aoi.notices())?.filter((notice) => notice.kind === kind) ?? [];
    expect(found).toHaveLength(events.length);
    for (const text of found.map(noticeText)) {
      expect(text).not.toMatch(/新しい形|undefined|null|\u202e|「」/);
    }
  });
});

describe('許す・止めるの失敗', () => {
  const target = { setting: 'access' } as const;

  it('許した応答が届かなければ、送り直して済ませ、知らせは 1 つで authKey も消す', async () => {
    const { server, aoi, id, home } = await two();
    server.lose('setAgents');
    await aoi.change({ kind: 'allow-agents', household: id, target });
    expect(aoi.households.state().sending).toMatchObject({ step: 'unknown' });
    const events = home.events.length;
    await aoi.households.retry();
    await aoi.idle();
    expect(aoi.households.state()).toMatchObject({ sending: null, problem: null });
    expect(aoi.household.agentAccess).toBe(true);
    expect(home.events).toHaveLength(events);
    expect(zeros(server.authKeys)).toBe(true);
    expect(zeros(aoi.accountKeys)).toBe(true);
  });

  it('結果が分からないままやめても、authKey を消す', async () => {
    const { server, aoi, id } = await two();
    server.lose('setAgents');
    await aoi.change({ kind: 'allow-agents', household: id, target });
    aoi.households.giveUp();
    expect(zeros(server.authKeys)).toBe(true);
  });

  it('許す前に届かなければ、許したことにせず、authKey を消す', async () => {
    const { server, aoi, id, home } = await two();
    server.fail('setAgents');
    await aoi.change({ kind: 'allow-agents', household: id, target });
    expect(home.agentAccess).toBe(false);
    expect(aoi.household.agentAccess).toBe(false);
    expect(zeros(aoi.accountKeys)).toBe(true);
  });

  it('止めた応答だけが届かなければ、理由を返し、止まった様子を見せる', async () => {
    const { server, aoi, id } = await two();
    await aoi.change({ kind: 'allow-agents', household: id, target });
    server.lose('setAgents');
    expect(await aoi.households.stopAgents(id, target)).toBe('unreachable');
    await aoi.idle();
    expect(aoi.household.agentAccess).toBe(false);
  });

  it('保管庫にいない人は、許せず、何も送らない', async () => {
    const { server, aoi, id } = await two();
    const sent = server.authKeys.length;
    await aoi.change({ kind: 'allow-agents', household: id, target: { member: 'nobody' } });
    expect(aoi.households.state().problem).toBe('household-changed');
    expect(server.authKeys).toHaveLength(sent);
  });
});
