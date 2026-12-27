// 壊しにいく側のテスト: ログアウトとの重なり、送り直し、乗っ取られたサーバー、端末の鍵。名前は架空のもの
import {
  approveRequestSchema,
  createHouseholdRequestSchema,
  createSharedInviteRequestSchema,
  requestToJoinRequestSchema,
  rewrapSharedRequestSchema,
} from '@torisetsu/contract/household';
import { parseInviteSecret } from '@torisetsu/crypto';
import { describe, expect, it, vi } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import type { Agents } from '../src/contexts/agent/index.ts';
import type { HouseholdApi } from '../src/contexts/household/application/ports.ts';
import {
  householdApi,
  householdError,
} from '../src/contexts/household/infrastructure/household-api.ts';
import type { Household, Households } from '../src/contexts/household/index.ts';
import { toBase64Url, fromBase64Url } from '../src/contexts/identity/infrastructure/base64-url.ts';
import type { HouseholdChange, Identity } from '../src/contexts/identity/index.ts';
import type { Library } from '../src/contexts/library/index.ts';
import { CODE, FakeBrowser } from './support/fakes.ts';
import { FakeHouseholdServer } from './support/household.ts';

/** 決めた要求を、放すまで止めておけるサーバー */
class GatedServer extends FakeHouseholdServer {
  readonly #gates = new Map<keyof HouseholdApi, { enter: () => void; wait: Promise<void> }>();
  /** 届いた順の要求の名前 */
  readonly calls: (keyof HouseholdApi)[] = [];

  gate(method: keyof HouseholdApi) {
    const reached = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    this.#gates.set(method, {
      enter: () => {
        reached.resolve(undefined);
      },
      wait: released.promise,
    });
    return {
      reached: reached.promise,
      release: () => {
        released.resolve(undefined);
      },
    };
  }

  override api(accountOf: () => string): HouseholdApi {
    const api = super.api(accountOf);
    const wrapped = Object.entries(api).map(([name, call]) => [
      name,
      async (...args: unknown[]) => {
        const method = name as keyof HouseholdApi;
        this.calls.push(method);
        const gate = this.#gates.get(method);
        if (gate) {
          this.#gates.delete(method);
          gate.enter();
          await gate.wait;
        }
        return (call as (...all: unknown[]) => unknown)(...args);
      },
    ]);
    return Object.fromEntries(wrapped) as HouseholdApi;
  }
}

class Tab {
  readonly identity: Identity;
  readonly households: Households;
  readonly server: GatedServer;
  readonly browser: FakeBrowser;
  recoveryKey = '';

  constructor(server: GatedServer, browser = new FakeBrowser()) {
    this.server = server;
    this.browser = browser;
    this.households = server.households(browser, () => this.identity);
    this.identity = browser.tab(undefined, {
      open: (accountId, accountKey, personal) =>
        this.households.openAlong(accountId, accountKey, personal),
      change: (accountId, accountKey, change) =>
        this.households.change(accountId, accountKey, change),
    });
    const library = {
      open: () => undefined,
      close: () => undefined,
      sync: () => Promise.resolve(null),
      tidy: () => Promise.resolve(),
      follow: () => undefined,
    } as unknown as Library;
    const agents = {
      open: () => undefined,
      close: () => undefined,
      suspend: () => undefined,
    } as unknown as Agents;
    followIdentity(this.identity, library, agents, this.households);
  }

  async register(email: string) {
    await this.identity.start();
    await this.identity.requestCode(email);
    await this.identity.verifyCode(CODE);
    const { view } = this.identity.state();
    if (view.screen !== 'recovery-key') throw new Error(view.screen);
    this.recoveryKey = view.text;
    await this.identity.recoveryKeySaved();
    await this.identity.register(view.text.slice(-4), true);
    await this.idle();
    return this;
  }

  get accountId(): string {
    const { view } = this.identity.state();
    if (view.screen !== 'open') throw new Error(view.screen);
    return view.account.accountId;
  }

  get household(): Household {
    const { list } = this.households.state();
    const [household] = typeof list === 'object' ? list.households : [];
    return household ?? expect.fail('保管庫に入っていない');
  }

  get toInvite() {
    return { kind: 'invite', household: this.household.id, role: 'edit' } as const;
  }

  /** 届いた申し込みを開く操作 */
  get toReview() {
    const { id: household, invites } = this.household;
    return { kind: 'review', household, inviteId: invites[0]?.id ?? '' } as const;
  }

  get stored() {
    return this.browser.store.current?.households?.[0];
  }

  /** 鍵を開くところまで。終わりは待たない */
  async begin(change: HouseholdChange) {
    await this.identity.keys.start({ kind: 'household', change });
    return { done: this.identity.keys.open({ recoveryKey: this.recoveryKey }) };
  }

  async change(change: HouseholdChange) {
    await (
      await this.begin(change)
    ).done;
    await this.idle();
  }

  async invite(): Promise<string> {
    await this.change(this.toInvite);
    const { invite } = this.households.state();
    if (!invite) throw new Error(this.households.state().problem ?? 'no invite');
    return invite.secret;
  }

  async join(secret: string, memberName: string) {
    this.households.receive(secret);
    await this.households.openLink();
    await this.change({ kind: 'join', memberName });
  }

  async refresh() {
    await this.households.refresh();
    await this.idle();
  }

  async idle() {
    for (let quiet = 0; quiet < 12; quiet += 1) {
      const before = this.households.state();
      await this.browser.idle();
      await crypto.subtle.digest('SHA-256', new Uint8Array(1));
      if (before !== this.households.state()) quiet = 0;
    }
  }

  /** ログアウトするための、ほかのタブ。鍵を開く操作を始める前に開いておく */
  async otherTab() {
    const other = this.browser.tab();
    await other.start();
    /** ログアウトして、こちらに伝わったところで戻る */
    return async () => {
      const done = other.signOut();
      await vi.waitFor(() => {
        expect(this.identity.state().view.screen).not.toMatch(/^(open|key-unlock)$/);
      });
      return { done };
    };
  }
}

const CREATE = { kind: 'create', name: 'みどり家', memberName: 'あおい' } as const;
const zeros = (values: readonly Uint8Array[]) =>
  values.every((value) => value.every((byte) => byte === 0));

async function manager(server = new GatedServer()) {
  const aoi = await new Tab(server).register('aoi@example.com');
  await aoi.change(CREATE);
  return aoi;
}

/** そらの申し込みが届いたところまで */
async function asked(name = 'そら') {
  const server = new GatedServer();
  const aoi = await manager(server);
  const secret = await aoi.invite();
  aoi.households.dismiss();
  const sora = await new Tab(server).register('sora@example.com');
  await sora.join(secret, name);
  await aoi.refresh();
  return { server, aoi, sora, secret };
}

async function joined() {
  const found = await asked();
  const { aoi, sora } = found;
  await aoi.change(aoi.toReview);
  await aoi.households.approve();
  await aoi.idle();
  await sora.refresh();
  return found;
}

const CLEARED = { review: null, invite: null, sending: null, done: null, problem: null };

describe('鍵を開く操作の途中で、ほかのタブがログアウトする', () => {
  /** `method` で止めている間にログアウトし、放して終わりまで待つ */
  async function interrupted(tab: Tab, change: HouseholdChange, method: keyof HouseholdApi) {
    const signOut = await tab.otherTab();
    const gate = tab.server.gate(method);
    const running = await tab.begin(change);
    await gate.reached;
    const out = await signOut();
    expect(tab.households.state()).toMatchObject(CLEARED);
    gate.release();
    await running.done;
    await out.done;
    await tab.idle();
  }

  it('申し込みを開く途中なら、申し込んだ人の名前を残さない', async () => {
    const { aoi } = await asked();
    await interrupted(aoi, aoi.toReview, 'list');
    expect(aoi.households.state().review).toBeNull();
  });

  it('招待を作る途中なら、招待の秘密を画面の状態に残さず、要求も送らない', async () => {
    const aoi = await manager();
    await interrupted(aoi, aoi.toInvite, 'list');
    expect(aoi.households.state().invite).toBeNull();
    expect(aoi.server.sent('invite')).toEqual([]);
  });

  it('残った招待の秘密は、同じタブで次に入った人にも見えない', async () => {
    const aoi = await manager();
    await interrupted(aoi, aoi.toInvite, 'list');
    await aoi.register('umi@example.com');
    expect(aoi.households.state()).toMatchObject(CLEARED);
  });

  it('送っている途中で返事がなくなっても、前の人の要求を持ち続けない', async () => {
    const aoi = await manager();
    aoi.server.fail('invite');
    await interrupted(aoi, aoi.toInvite, 'list');
    await aoi.register('umi@example.com');
    expect(aoi.households.state().sending).toBeNull();
    expect(zeros(aoi.server.authKeys)).toBe(true);
  });

  it('要求の返事を待つ間のログアウトなら、何も残らず、証しは消える', async () => {
    const aoi = await manager();
    await interrupted(aoi, aoi.toInvite, 'invite');
    expect(aoi.households.state()).toMatchObject({ ...CLEARED, list: 'loading' });
    expect(zeros(aoi.server.authKeys)).toBe(true);
  });

  it('申し込む途中なら、0 で埋めた秘密で作った要求を送らない', async () => {
    const server = new GatedServer();
    const aoi = await manager(server);
    const secret = await aoi.invite();
    const sora = await new Tab(server).register('sora@example.com');
    sora.households.receive(secret);
    await sora.households.openLink();
    await interrupted(sora, { kind: 'join', memberName: 'そら' }, 'keyPair');
    expect(server.sent('request')).toEqual([]);
  });
});

describe('結果の分からない要求', () => {
  it('認める要求は、同じ内容で送り直し、2 重に効かない。押し直しても 1 回だけ送る', async () => {
    const { server, aoi } = await asked();
    await aoi.change(aoi.toReview);
    server.lose('approve');
    await aoi.households.approve();
    await aoi.households.approve();
    expect(aoi.households.state().sending).toMatchObject({ kind: 'approve', step: 'unknown' });
    await Promise.all([aoi.households.retry(), aoi.households.retry()]);
    await aoi.idle();
    const [first, second, ...rest] = server.sent('approve');
    expect(second).toEqual(first);
    expect(rest).toEqual([]);
    expect(server.homes[0]?.members).toHaveLength(2);
    expect(server.homes[0]?.events).toHaveLength(1);
    expect(zeros(server.authKeys)).toBe(true);
  });

  it('招待は、鍵を閉じて開き直しても送り直せて、出たリンクは 1 つの招待のもの', async () => {
    const server = new GatedServer();
    const aoi = await manager(server);
    server.lose('invite');
    await aoi.change(aoi.toInvite);
    aoi.households.suspend(aoi.accountId);
    expect(aoi.households.state().sending).toMatchObject({ step: 'unknown' });
    await aoi.households.retry();
    await aoi.idle();
    expect(server.homes[0]?.invites).toHaveLength(1);
    const secret = aoi.households.state().invite?.secret ?? '';
    const sora = await new Tab(server).register('sora@example.com');
    sora.households.receive(secret);
    await sora.households.openLink();
    expect(sora.households.state().joining).toMatchObject({ step: 'opened' });
  });

  it('送り直しが 401 なら、まだ分からないままにして、要求を捨てない', async () => {
    const server = new GatedServer();
    const aoi = await manager(server);
    server.lose('invite');
    await aoi.change(aoi.toInvite);
    server.fail('invite', 'unauthenticated');
    await aoi.households.retry();
    expect(aoi.households.state().sending).toMatchObject({ step: 'unknown' });
    aoi.households.giveUp();
    expect(aoi.households.state()).toMatchObject({ sending: null, invite: null });
    expect(zeros(server.authKeys)).toBe(true);
  });
});

describe('乗っ取られたサーバー', () => {
  it('長い名前や制御文字の名前は、決まりに合う形で出し、認める要求にも持ち込まない', async () => {
    const { aoi } = await asked(`そら\u202e\n${'あ'.repeat(60)}`);
    await aoi.change(aoi.toReview);
    const name = aoi.households.state().review?.name ?? '';
    expect(name).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    expect(name.length).toBeGreaterThan(0);
    expect(name.length).toBeLessThanOrEqual(40);
  });

  it('別の保管庫を返されても、端末の鍵は替えず、名前も出さない', async () => {
    const { server, sora } = await joined();
    const before = sora.browser.store.current?.households;
    server.tamper = (home) => ({ ...home, id: crypto.randomUUID() });
    await sora.refresh();
    expect(sora.households.state().list).toMatchObject({
      households: [{ keys: 'locked', name: null }],
    });
    await sora.change({ kind: 'open' });
    expect(sora.households.state().problem).toBe('unverified');
    expect(sora.browser.store.current?.households).toEqual(before);
  });

  it('版だけを進められても、鍵は受け取らず、前の鍵を使い続ける', async () => {
    const { server, sora } = await joined();
    const before = sora.stored?.vault;
    server.tamper = (home) => ({ ...home, keyVersion: home.keyVersion + 1 });
    await sora.refresh();
    expect(sora.households.state().list).toMatchObject({ households: [{ keys: 'unverified' }] });
    await sora.change({ kind: 'open' });
    expect(sora.stored?.vault).toEqual(before);
  });

  it('招待の秘密を別のものに替えられた申し込みは、認められない', async () => {
    const { server, aoi } = await asked();
    server.tamper = (home) => ({
      ...home,
      invites: home.invites.map((invite) => ({
        ...invite,
        secret: new Uint8Array(invite.secret.length).fill(1),
      })),
    });
    await aoi.change(aoi.toReview);
    expect(aoi.households.state().review).toMatchObject({ name: null });
    await aoi.households.approve();
    expect(server.sent('approve')).toEqual([]);
  });

  it('招待のリンクの秘密は、どの要求にも入らない', async () => {
    const { server, secret } = await asked();
    const raw = [...(parseInviteSecret(secret) ?? [])].join(',');
    const sent = JSON.stringify(server.requests, (_key, value: unknown) =>
      value instanceof Uint8Array ? [...value] : value,
    );
    expect(sent).not.toContain(raw);
    expect(sent).not.toContain(secret);
  });
});

describe('API の形', () => {
  const ENCODING = { encode: toBase64Url, decode: fromBase64Url };
  const recording = () => {
    const bodies: { path: string; body: unknown }[] = [];
    const record = (path: string, body: object) => {
      bodies.push({ path, body: JSON.parse(JSON.stringify(body)) as unknown });
      return Promise.resolve(null);
    };
    const none = () => Promise.resolve(null);
    const api = householdApi(
      { get: none, post: record, put: record, patch: record, delete: none },
      ENCODING,
    );
    return { api, bodies };
  };

  it('いちばん長い名前でも、送る形は contract の schema に合う', async () => {
    const server = new GatedServer();
    const long = '\u{20bb7}'.repeat(20);
    const aoi = await new Tab(server).register('aoi@example.com');
    await aoi.change({ kind: 'create', name: '"'.repeat(40), memberName: long });
    const secret = await aoi.invite();
    const sora = await new Tab(server).register('sora@example.com');
    await sora.join(secret, '\\'.repeat(40));
    await aoi.refresh();
    await aoi.change(aoi.toReview);
    await aoi.households.approve();
    await aoi.idle();
    await sora.change({ kind: 'open' });

    const { api, bodies } = recording();
    const authKey = new Uint8Array(32) as never;
    const id = crypto.randomUUID();
    const [create] = server.sent('create') as Parameters<HouseholdApi['create']>[0][];
    const [invite] = server.sent('invite') as Parameters<HouseholdApi['invite']>[1][];
    const [request] = server.sent('request') as Parameters<HouseholdApi['request']>[1][];
    const [approval] = server.sent('approve') as Parameters<HouseholdApi['approve']>[2][];
    const [wrap] = server.sent('rewrap') as Parameters<HouseholdApi['rewrap']>[1][];
    if (!create || !invite || !request || !approval || !wrap) throw new Error('not sent');
    await api.create(create, authKey);
    await api.invite(id, invite, authKey);
    await api.request(id, request, authKey);
    await api.approve(id, id, approval, authKey);
    await api.rewrap(id, wrap, authKey);
    const schemas = [
      createHouseholdRequestSchema,
      createSharedInviteRequestSchema,
      requestToJoinRequestSchema,
      approveRequestSchema,
      rewrapSharedRequestSchema,
    ];
    expect(bodies).toHaveLength(schemas.length);
    for (const [at, schema] of schemas.entries()) {
      expect(schema.safeParse(bodies[at]?.body).error).toBeUndefined();
    }
  });

  it.each([null, '', {}, { enabled: true }, { enabled: true, households: [{}] }, { keyPair: 1 }])(
    '形の違う応答は trouble: %j',
    async (body) => {
      const answer = () => Promise.resolve(body);
      const api = householdApi(
        { get: answer, post: answer, put: answer, patch: answer, delete: answer },
        ENCODING,
      );
      const trouble = householdError('unexpected_response').code;
      for (const call of [
        api.list(),
        api.events('id', 0),
        api.keyPair(),
        api.openInvite(new Uint8Array(32)),
      ]) {
        await expect(call).rejects.toMatchObject({ code: trouble });
      }
    },
  );
});
