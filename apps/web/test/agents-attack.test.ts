// エージェントをつなぐ画面を壊しにいく: 二重に押す、オフラインで確かめ直す、サーバーに送る形
import { createAgentTokenRequestSchema } from '@torisetsu/contract/agent';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import { describe, expect, it, vi } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import { parseAgentName } from '../src/contexts/agent/application/sealed-token.ts';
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

async function setUp(remember = true) {
  const browser = new FakeBrowser();
  const server = new FakeAgentServer(browser.server);
  const identity: Identity = browser.tab((...given) => agents.connect(...given));
  const agents: Agents = server.agents(identity);
  followIdentity(identity, noLibrary, agents, noHouseholds);
  await identity.start();
  await identity.requestCode('hanako@example.com');
  await identity.verifyCode(CODE);
  const { view } = identity.state();
  if (view.screen !== 'recovery-key') throw new Error(view.screen);
  await identity.recoveryKeySaved();
  await identity.register(view.text.slice(-4), remember);
  return { browser, server, identity, agents, recoveryKey: view.text };
}

async function connect(identity: Identity, agents: Agents, recoveryKey: string, agent = INPUT) {
  agents.prepare(agent);
  await identity.keys.start({ kind: 'connect-agent', agent });
  await identity.keys.open({ recoveryKey });
}

describe('二重に押す', () => {
  it('鍵を開くのを続けて押しても、送るのは 1 回', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    agents.prepare(INPUT);
    await identity.keys.start({ kind: 'connect-agent', agent: INPUT });
    await Promise.all([identity.keys.open({ recoveryKey }), identity.keys.open({ recoveryKey })]);
    expect(server.requests).toHaveLength(1);
    expect(agents.state().connecting?.step).toBe('made');
  });

  it('送り直しの返事を待つ間は、もう 1 度送れず、やめることもできない', async () => {
    const { identity, agents, server, recoveryKey } = await setUp();
    server.lose('create');
    await connect(identity, agents, recoveryKey);
    const release = server.hold();
    const first = agents.retry();
    await vi.waitFor(() => {
      expect(server.requests).toHaveLength(2);
    });
    await agents.retry();
    agents.finish();
    expect(agents.state().connecting).toMatchObject({ step: 'unknown', busy: true });
    release();
    await first;
    expect(server.requests).toHaveLength(2);
    expect(agents.state().connecting?.step).toBe('made');
  });
});

describe('電波がないまま、画面に戻ってくる', () => {
  it.each([
    ['覚えた', true],
    ['覚えない', false],
  ])('%s端末で、結果の分からないトークンを捨てない', async (_, remember) => {
    const { identity, agents, browser, server, recoveryKey } = await setUp(remember);
    server.lose('create');
    await connect(identity, agents, recoveryKey);
    browser.server.offline = true;
    await identity.wake();
    await agents.retry();
    expect(agents.state().connecting).toMatchObject({ step: 'unknown', busy: false });
    browser.server.offline = false;
    await identity.wake();
    await agents.retry();
    expect(agents.state().connecting?.step).toBe('made');
    expect(server.tokens.size).toBe(1);
  });
});

describe('サーバーに送る形', () => {
  it.each([
    ['1 文字', 'a'],
    ['3 バイトの文字を上限まで', 'あ'.repeat(MAX_AGENT_NAME_LENGTH)],
    ['絵文字を上限まで', '\u{1F600}'.repeat(MAX_AGENT_NAME_LENGTH / 2)],
    ['記号とタグ', '"><img src=x onerror=alert(1)>'],
  ])('名前が%sでも、サーバーが受け取れる形で送り、開くと元に戻る', async (_, name) => {
    expect(parseAgentName(name)).toBe(name);
    const { identity, agents, server, recoveryKey } = await setUp();
    await connect(identity, agents, recoveryKey, { ...INPUT, name });
    const [request] = server.requests;
    if (!request) throw new Error('not sent');
    const posted: object[] = [];
    const api = agentApi(
      {
        get: () => Promise.resolve(null),
        post: (_path, body) => Promise.resolve(void posted.push(body)),
        put: () => Promise.resolve(null),
        delete: () => Promise.resolve(null),
      },
      { encode: toBase64Url, decode: fromBase64Url },
    );
    await api.create(request, crypto.getRandomValues(new Uint8Array(32)) as never);
    expect(createAgentTokenRequestSchema.safeParse(posted[0]).error).toBeUndefined();
    await agents.refresh();
    expect(agents.state().list).toMatchObject({ agents: [{ name }] });
  });

  it('上限を 1 つ超える名前は、前後の空白を除いてから数える', () => {
    const full = 'a'.repeat(MAX_AGENT_NAME_LENGTH);
    expect(parseAgentName(` \u3000${full}\n`)).toBe(full);
    expect(parseAgentName(`${full}b`)).toBeNull();
    expect(parseAgentName('\u{1F600}'.repeat(21))).toBeNull();
  });

  it('一覧の返事が思った形でなければ、返事の中身を持たない失敗にする', async () => {
    const api = agentApi(
      {
        get: () => Promise.resolve({ creatable: true, tokens: [{ id: 'trs_leaked' }] }),
        post: () => Promise.resolve(null),
        put: () => Promise.resolve(null),
        delete: () => Promise.resolve(null),
      },
      { encode: toBase64Url, decode: fromBase64Url },
    );
    const error: unknown = await api.list().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'trouble' });
    expect(String(error)).not.toContain('trs_');
  });
});
