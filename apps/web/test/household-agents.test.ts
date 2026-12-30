// 共有の保管庫を、エージェントに使わせる (docs/stage-5.md の「エージェント」)。名前は架空のもの
import {
  setMemberAgentsRequestSchema,
  setVaultAgentsRequestSchema,
} from '@torisetsu/contract/household';
import { createAgentTokenRequestSchema } from '@torisetsu/contract/agent';
import { describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import { agentApi } from '../src/contexts/agent/infrastructure/agent-api.ts';
import { newEvent } from '../src/contexts/household/application/names.ts';
import { householdApi } from '../src/contexts/household/infrastructure/household-api.ts';
import { noticeText } from '../src/contexts/household/ui/messages.ts';
import { FakeHouseholdServer, type Home } from './support/household.ts';
import { Tab } from './support/household-tab.ts';

const HOME = 'みどり家';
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
  await aoi.change({ kind: 'create', name: HOME, memberName: 'あおい' });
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

const texts = async (tab: Tab) => (await tab.notices())?.map(noticeText);

describe('許す・止める', () => {
  it('はじめは、保管庫も人も許していない', async () => {
    const { aoi, sora } = await two();
    for (const { household } of [aoi, sora]) {
      expect(household).toMatchObject({ agentAccess: false, agentPeople: false });
      expect(household.members.map(({ agentAllowed }) => agentAllowed)).toEqual([false, false]);
    }
  });

  it('許すのは鍵を開いてから、止めるのは鍵を開かずに。どちらも全員に知らせる', async () => {
    const { server, aoi, sora, id } = await two();
    const setting = { setting: 'access' } as const;
    server.time += 1;
    await aoi.change({ kind: 'allow-agents', household: id, target: setting });
    expect(aoi.households.state()).toMatchObject({ problem: null, done: { kind: 'allow-agents' } });
    expect(aoi.household.agentAccess).toBe(true);
    server.time += 1;
    await aoi.change({
      ...{ kind: 'allow-agents', household: id },
      target: { member: sora.accountId },
    });
    expect(zeros(server.authKeys)).toBe(true);
    const used = aoi.accountKeys.length;
    server.time += 1;
    expect(await aoi.households.stopAgents(id, setting)).toBeNull();
    expect(aoi.accountKeys).toHaveLength(used);
    await sora.refresh();
    expect(sora.household).toMatchObject({ agentAccess: false, agentPeople: false });
    expect((await texts(sora))?.slice(0, 3)).toEqual([
      'オーナーが、エージェントに使わせることを止めました',
      'オーナーが、あなたのエージェントに使わせることを許しました',
      'オーナーが、エージェントに使わせることを許しました',
    ]);
  });

  it('オーナーでない人は、変えられない', async () => {
    const { sora, id, home } = await two();
    const target = { setting: 'people' } as const;
    await sora.change({ kind: 'allow-agents', household: id, target });
    expect(sora.households.state().problem).toBe('not-allowed');
    expect(await sora.households.stopAgents(id, target)).toBe('not-allowed');
    expect(home.agentPeople).toBe(false);
  });

  it('参加する前に、いま許しているかが分かる', async () => {
    const { server, aoi, id } = await two();
    const target = { setting: 'access' } as const;
    await aoi.change({ kind: 'allow-agents', household: id, target });
    const umi = await Tab.signUp(server, 'umi@example.com');
    const secret = await aoi.invite('view');
    umi.households.receive(`https://app.example/join#${secret}`);
    await umi.households.openLink();
    expect(umi.households.state().joining).toMatchObject({ step: 'opened', agentAccess: true });
  });

  it.each([
    ['保管庫', { setting: 'people' }, '/agents', setVaultAgentsRequestSchema],
    ['人', { member: 'm' }, '/members/m/agents', setMemberAgentsRequestSchema],
  ] as const)('サーバーが受け取れる形で送る: %s', async (_, target, path, schema) => {
    const { aoi, id } = await two();
    const vault = aoi.keysOf(id)?.vault ?? expect.fail('鍵がない');
    const event = await newEvent(vault, { name: 'そら', allowed: true });
    const sent: [string, object][] = [];
    const none = () => Promise.resolve(null);
    const put = (to: string, body: object) => Promise.resolve(void sent.push([to, body]));
    const http = { get: none, post: none, put, patch: none, delete: none };
    const api = householdApi(http, { encode: toBase64Url, decode: fromBase64Url });
    await api.setAgents(id, target, event, new Uint8Array(32) as never);
    await api.setAgents(id, target, event, null);
    expect(sent.map(([to]) => to)).toEqual(Array(2).fill(`/api/shared/${id}${path}`));
    const read = sent.map(([, body]) => schema.safeParse(body));
    expect(read.map(({ data }) => data?.allowed)).toEqual([true, false]);
  });
});

describe('エージェントが書いた知らせ', () => {
  const write = async (tab: Tab, home: Home, id: string, detail: object) => {
    const vault = tab.keysOf(id)?.vault ?? expect.fail('鍵がない');
    const event = await newEvent(vault, detail);
    const createdAt = (tab.server.time += 1);
    home.events.push({ ...event, kind: 'agent-edited', accountId: tab.accountId, createdAt });
  };

  it('だれのエージェントが、何を直したかを出す。「人」の名前は出ない', async () => {
    const { aoi, sora, id, home } = await two();
    await write(sora, home, id, { agent: 'お手伝いさん', name: '冷蔵庫' });
    await write(sora, home, id, { agent: 'お手伝いさん' });
    await aoi.refresh();
    expect((await texts(aoi))?.slice(0, 2)).toEqual([
      'そらさんのエージェント「お手伝いさん」が、記録を直しました',
      'そらさんのエージェント「お手伝いさん」が、「冷蔵庫」を直しました',
    ]);
  });

  it('形の違う中身は、画面に出さない', async () => {
    const { aoi, sora, id, home } = await two();
    await write(sora, home, id, { agent: 5, name: { text: 'x' }, allowed: 'yes', setting: 'all' });
    await aoi.refresh();
    expect((await aoi.notices())?.[0]).toMatchObject({
      ...{ agent: { name: null, record: null }, allowed: null, setting: null },
    });
  });
});

describe('つなぐときに選ぶ', () => {
  it('選んだ保管庫だけの鍵を、いまの版で包んで渡し、使い終わった鍵は消す', async () => {
    const { aoi, id } = await two();
    const lent: Uint8Array[] = [];
    const lend = aoi.households.lendKeys;
    aoi.households.lendKeys = async (...given) => {
      const keys = await lend(...given);
      lent.push(...keys.map(({ key }) => key));
      return keys;
    };
    await connect(aoi, []);
    await connect(aoi, [id]);
    const [alone, both] = aoi.agentServer.requests;
    expect(alone?.shared).toEqual([]);
    expect(both?.shared).toMatchObject([{ vaultId: id, keyVersion: 1 }]);
    expect(lent).toHaveLength(1);
    expect(zeros(lent)).toBe(true);
    await aoi.agents.refresh();
    const { list } = aoi.agents.state();
    expect(typeof list === 'object' && list.agents.map((it) => it.sharedVaultIds)).toEqual([
      [],
      [id],
    ]);
  });

  it('入っていない保管庫や、確かめ直す前の保管庫が混ざっていれば、作らない', async () => {
    const { aoi, id, home } = await two();
    await connect(aoi, [id, 'elsewhere']);
    expect(aoi.agents.state()).toMatchObject({ connecting: null, problem: 'vault-unavailable' });
    home.needsCheck = true;
    await connect(aoi, [id]);
    expect(aoi.agents.state().problem).toBe('vault-unavailable');
    expect(aoi.agentServer.requests).toEqual([]);
  });

  it('共有を選ばなければ、前の版の Worker も受け取れる形で送る', async () => {
    const { aoi, id } = await two();
    await connect(aoi, []);
    await connect(aoi, [id]);
    const sent: object[] = [];
    const none = () => Promise.resolve(null);
    const post = (_: string, body: object) => Promise.resolve(void sent.push(body));
    const http = { get: none, post, put: none, delete: none };
    const api = agentApi(http, { encode: toBase64Url, decode: fromBase64Url });
    for (const request of aoi.agentServer.requests) {
      await api.create(request, new Uint8Array(32) as never);
    }
    expect(sent.map((body) => 'shared' in body)).toEqual([false, true]);
    for (const body of sent) {
      expect(createAgentTokenRequestSchema.safeParse(body).error).toBeUndefined();
    }
  });
});
