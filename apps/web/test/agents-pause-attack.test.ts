// 一時停止の画面の裏側を壊しにいく: 応答が前後する、途中で閉じる、サーバーに送る形。名前は架空のもの
import { changeAgentTokenRequestSchema } from '@torisetsu/contract/agent';
import { describe, expect, it, vi } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import { agentApi } from '../src/contexts/agent/infrastructure/agent-api.ts';
import type { Agents } from '../src/contexts/agent/index.ts';
import { fromBase64Url, toBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import type { Library } from '../src/contexts/library/index.ts';
import { FakeAgentServer } from './support/agents.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { noHouseholds } from './support/household.ts';

const INPUT = {
  name: 'お手伝いさん',
  canAdd: true,
  canDelete: false,
  shared: [],
  idleDays: 14 as const,
  assetScope: 'none' as const,
};

const noLibrary = {
  open: () => undefined,
  close: () => undefined,
  sync: () => Promise.resolve(),
  tidy: () => Promise.resolve(),
} as unknown as Library;

async function setUp() {
  const browser = new FakeBrowser();
  const server = new FakeAgentServer(browser.server);
  const identity: Identity = browser.tab(
    (...given) => agents.connect(...given),
    undefined,
    undefined,
    (...given) => agents.loosen(...given),
  );
  const agents: Agents = server.agents(identity);
  followIdentity(identity, noLibrary, agents, noHouseholds);
  await identity.start();
  await identity.requestCode('hanako@example.com');
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  await identity.recoveryKeySaved();
  await identity.register(view.text.slice(-4), true);
  agents.prepare(INPUT);
  await identity.keys.start({ kind: 'connect-agent', agent: INPUT });
  await identity.keys.open({ recoveryKey: view.text });
  agents.finish();
  await agents.refresh();
  const [id = ''] = server.tokens.keys();
  const rest = () => {
    const { list } = agents.state();
    return typeof list === 'object' ? list.agents[0]?.rest : undefined;
  };
  const resume = async () => {
    const change = { change: 'resume' } as const;
    await identity.keys.start({ kind: 'loosen-agent', id, name: INPUT.name, change });
    await identity.keys.open({ recoveryKey: view.text });
  };
  return { browser, server, identity, agents, id, rest, resume };
}

/** 次の 1 回の応答を、返した関数を呼ぶまで待たせる。サーバーの中身は、呼んだ時点で変わる */
function holdOnce(server: FakeAgentServer, method: 'list' | 'tighten') {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  const api = server.api as unknown as Record<string, (...given: unknown[]) => Promise<unknown>>;
  const original = api[method] as (...given: unknown[]) => Promise<unknown>;
  const asked = vi.fn();
  api[method] = async (...given) => {
    api[method] = original;
    const answer = await original(...given);
    asked();
    await promise;
    return answer;
  };
  return {
    release: () => {
      resolve(undefined);
    },
    reached: () =>
      vi.waitFor(() => {
        expect(asked).toHaveBeenCalled();
      }),
  };
}

describe('応答が前後する', () => {
  it('一覧の返事を待つ間に止めても、順に送り、最後は止まって見える。聞き直しに失敗しても同じ', async () => {
    const { agents, server, id, rest } = await setUp();
    const held = holdOnce(server, 'list');
    const asked = agents.refresh();
    await held.reached();
    const pausing = agents.tighten(id, { change: 'pause' });
    server.fail('list');
    held.release();
    await asked;
    expect(await pausing).toBeNull();
    expect(rest()?.paused).toBe('person');
  });

  it('止める返事を待つ間に日数を短くしても、どちらも届き、サーバーと同じになる', async () => {
    const { agents, server, id, rest } = await setUp();
    const held = holdOnce(server, 'tighten');
    const pausing = agents.tighten(id, { change: 'pause' });
    await held.reached();
    const shortening = agents.tighten(id, { change: 'idle', idleDays: 3 });
    held.release();
    expect(await Promise.all([pausing, shortening])).toEqual([null, null]);
    expect(rest()).toMatchObject({ paused: 'person', idleDays: 3 });
    expect(rest()).toEqual(server.tokens.get(id)?.rest);
  });

  it('再開の応答だけが届かなければ、理由を出し、聞き直せばサーバーと合う', async () => {
    const { agents, server, id, rest, resume } = await setUp();
    await agents.tighten(id, { change: 'pause' });
    server.lose('loosen');
    await resume();
    expect(agents.state().loosenProblem).toMatchObject({ id, problem: 'unreachable' });
    await agents.refresh();
    expect(rest()).toEqual(server.tokens.get(id)?.rest);
    expect(server.authKeys.at(-1)?.every((byte) => byte === 0)).toBe(true);
  });

  it('止めている途中で閉じたら、前の人の一覧も理由も戻らない', async () => {
    const { agents, server, id } = await setUp();
    const held = holdOnce(server, 'tighten');
    const pausing = agents.tighten(id, { change: 'pause' });
    await held.reached();
    agents.close();
    held.release();
    await pausing;
    expect(agents.state()).toMatchObject({ list: 'loading', loosenProblem: null });
  });

  it('ほかの人の分の鍵が開いても、再開を送らない', async () => {
    const { agents, server, id } = await setUp();
    server.authKeys.length = 0;
    const accountKey = new Uint8Array(32) as unknown as Parameters<Agents['loosen']>[1];
    await agents.loosen(crypto.randomUUID(), accountKey, id, { change: 'resume' });
    expect(server.authKeys).toHaveLength(0);
  });
});

describe('サーバーに送る形・受ける形', () => {
  const encoding = { encode: toBase64Url, decode: fromBase64Url };

  it('止める・短くするには証しを入れず、許すほうだけに入れる。どれも Worker の形に合う', async () => {
    const sent: unknown[] = [];
    const record = (_: string, body: unknown) => {
      sent.push(body);
      return Promise.resolve(undefined);
    };
    const api = agentApi({ put: record } as unknown as Parameters<typeof agentApi>[0], encoding);
    const authKey = new Uint8Array(32).fill(3) as unknown as Parameters<typeof api.loosen>[2];
    await api.tighten('a', { change: 'pause' });
    await api.tighten('a', { change: 'idle', idleDays: 3 });
    await api.loosen('a', { change: 'resume' }, authKey);
    await api.loosen('a', { change: 'idle', idleDays: null }, authKey);
    expect(sent.map((body) => changeAgentTokenRequestSchema.safeParse(body).success)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(sent.map((body) => 'authKey' in (body as object))).toEqual([false, false, true, true]);
    expect(sent[3]).toHaveProperty('idleDays', null);
  });

  it('知らない止まり方や日数を返す一覧は、受け取らない', async () => {
    const token = {
      ...{ id: crypto.randomUUID(), vaultId: crypto.randomUUID(), keyVersion: 1 },
      ...{ name: toBase64Url(new Uint8Array(40).fill(1)), canAdd: true, canDelete: false },
      ...{ createdAt: 0, expiresAt: 1, lastUsedOn: null },
    };
    const good = { paused: 'idle', idleDays: 3, triedOn: null, isOutdated: false };
    const listOf = (rest: object) =>
      agentApi(
        {
          get: () => Promise.resolve({ creatable: true, tokens: [{ ...token, rest }] }),
        } as unknown as Parameters<typeof agentApi>[0],
        encoding,
      ).list();
    const { agents } = await listOf(good);
    // 1 つ前の Worker は、範囲を返さない。まだ選んでいないこと (null) と分ける
    expect(agents[0]?.assetScope).toBeUndefined();
    for (const change of [{ paused: 'other' }, { idleDays: 5 }, { triedOn: '<b>x</b>' }]) {
      await expect(listOf({ ...good, ...change })).rejects.toThrow();
    }
  });
});
