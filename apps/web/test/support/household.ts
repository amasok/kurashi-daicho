// 家族のサーバーの代わり。確かめる条件は apps/worker のうち、画面の動きに関わるものだけ。名前は架空のもの
import type { AuthKey } from '@torisetsu/crypto';
import { createHouseholds, type Households } from '../../src/contexts/household/index.ts';
import {
  type Approval,
  type HouseholdApi,
  HouseholdError,
  type HouseholdErrorCode,
  type NewHousehold,
  type NewInvite,
  type NewRequest,
  type StoredEvent,
  type StoredHousehold,
  type StoredKeyPair,
  type StoredName,
  type Versioned,
} from '../../src/contexts/household/application/ports.ts';
import type { Identity } from '../../src/contexts/identity/index.ts';
import type { FakeBrowser } from './fakes.ts';

type Method = keyof HouseholdApi;

interface Member {
  accountId: string;
  name: StoredName;
  notes: Versioned;
  keyWrap: StoredHousehold['keyWrap'];
  joinedAt: number;
}

interface Invite {
  request: NewInvite;
  expiresAt: number;
  asked: (NewRequest & { accountId: string; requestedAt: number }) | null;
}

interface Home {
  id: string;
  keyVersion: number;
  managerId: string;
  name: StoredName;
  members: Member[];
  invites: Invite[];
  events: StoredEvent[];
}

const DAY = 24 * 60 * 60_000;

export class FakeHouseholdServer {
  enabled = true;
  time = 1_800_000_000_000;
  readonly homes: Home[] = [];
  readonly keyPairs = new Map<string, StoredKeyPair>();
  /** 届いた要求。その時点の中身を写しておく */
  readonly requests: { method: Method; body: unknown }[] = [];
  /** 使い終わったら 0 になる、送った側のバイト列 */
  readonly authKeys: AuthKey[] = [];
  /** 返す前に手を加える。サーバーが乗っ取られたときのため */
  tamper: ((home: StoredHousehold) => StoredHousehold) | null = null;
  readonly #faults: { method: Method; when: 'before' | 'after'; code: HouseholdErrorCode }[] = [];

  /** 次の 1 回を、届く前に失敗させる */
  fail(method: Method, code: HouseholdErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'before', code });
  }

  /** 次の 1 回は、サーバーでは済み、応答だけが届かない */
  lose(method: Method, code: HouseholdErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'after', code });
  }

  sent(method: Method): unknown[] {
    return this.requests.filter((request) => request.method === method).map(({ body }) => body);
  }

  households(browser: FakeBrowser, identity: () => Identity): Households {
    return createHouseholds({
      api: this.api(() => {
        const { session } = browser.server;
        return session && 'accountId' in session ? session.accountId : '';
      }),
      asOpened: (question) => identity().keys.ask(question),
      keep: (accountId, keys) => identity().keepHousehold(accountId, keys),
      sessionLost: () => void identity().sessionLost(),
      now: () => this.time,
    });
  }

  homeOf(accountId: string): Home | undefined {
    return this.homes.find(({ members }) => members.some((it) => it.accountId === accountId));
  }

  api(accountOf: () => string): HouseholdApi {
    const write = (method: Method, body: unknown, authKey: AuthKey, work: () => void) => {
      this.authKeys.push(authKey);
      return this.#answer(method, body, work);
    };
    return {
      get: (since) =>
        this.#answer('get', since, () => {
          const own = this.homeOf(accountOf());
          const household = own ? this.#view(own, accountOf(), since) : null;
          const shown = household && this.tamper ? this.tamper(household) : household;
          return { enabled: this.enabled, household: shown };
        }),
      keyPair: () => this.#answer('keyPair', null, () => this.keyPairs.get(accountOf()) ?? null),
      create: (made, authKey) =>
        write('create', made, authKey, () => {
          this.#create(accountOf(), made);
        }),
      rewrap: (keyVersion, wrap, authKey) =>
        write('rewrap', wrap, authKey, () => {
          const home = this.homeOf(accountOf());
          const member = home?.members.find((it) => it.accountId === accountOf());
          if (!member || home?.keyVersion !== keyVersion) throw refused('vault-key-changed');
          member.keyWrap = { kind: 'account', wrap };
        }),
      invite: (invite, authKey) =>
        write('invite', invite, authKey, () => {
          const home = this.#managed(accountOf());
          if (home.invites.some(({ request }) => request.id === invite.id)) return;
          if (home.invites.length >= 3) throw refused('too-many-invites');
          home.invites.push({ request: invite, expiresAt: this.time + 7 * DAY, asked: null });
        }),
      cancelInvite: (id) =>
        this.#answer('cancelInvite', id, () => {
          const home = this.#managed(accountOf());
          const at = home.invites.findIndex(({ request }) => request.id === id);
          if (at === -1) throw refused('not-found');
          home.invites.splice(at, 1);
        }),
      openInvite: (lookup) =>
        this.#answer('openInvite', lookup, () => {
          const found = this.#invites().find(({ invite }) => isSame(invite.request.lookup, lookup));
          if (!found) throw refused('not-found');
          const { home, invite } = found;
          const { asked, expiresAt } = invite;
          if (asked && asked.accountId !== accountOf()) throw refused('invite-taken');
          const { id, keyVersion, content } = invite.request;
          return {
            ...{ id, keyVersion, content, expiresAt },
            householdId: home.id,
            members: home.members.length,
            requested: asked !== null,
            notesVersion: 0,
          };
        }),
      request: (id, request, authKey) =>
        write('request', request, authKey, () => {
          const accountId = accountOf();
          if (this.homeOf(accountId)) throw refused('already-in-household');
          const invite = this.#invites().find((it) => it.invite.request.id === id)?.invite;
          if (!invite) throw refused('not-found');
          if (invite.asked) {
            if (isSame(invite.asked, request, ['accountId', 'requestedAt'])) return;
            throw refused('invite-taken');
          }
          this.#keepKeyPair(accountId, request.keyPair);
          invite.asked = { ...structuredClone(request), accountId, requestedAt: this.time };
        }),
      approve: (id, approval, authKey) =>
        write('approve', approval, authKey, () => {
          this.#approve(accountOf(), id, approval);
        }),
    };
  }

  /** 管理者の端末で作った、新しい版の鍵を配る。外す操作 (5-4) の代わり */
  replaceKey(home: Home, wraps: ReadonlyMap<string, StoredHousehold['keyWrap']>) {
    home.keyVersion += 1;
    for (const member of home.members) {
      member.keyWrap = wraps.get(member.accountId) ?? member.keyWrap;
    }
  }

  #create(accountId: string, made: NewHousehold): void {
    const own = this.homeOf(accountId);
    if (own?.id === made.id) return;
    if (own) throw refused('already-in-household');
    this.#keepKeyPair(accountId, made.keyPair);
    this.homes.push({
      id: made.id,
      keyVersion: 1,
      managerId: accountId,
      name: { version: 1, keyVersion: 1, content: made.name },
      members: [
        {
          accountId,
          name: { version: 1, keyVersion: 1, content: made.memberName },
          notes: { version: 1, content: made.notes },
          keyWrap: { kind: 'account', wrap: made.keyWrap },
          joinedAt: this.time,
        },
      ],
      invites: [],
      events: [],
    });
  }

  #approve(managerId: string, id: string, approval: Approval): void {
    const home = this.#managed(managerId);
    if (home.events.some((event) => event.id === approval.event.id)) return;
    const at = home.invites.findIndex(({ request }) => request.id === id);
    const asked = home.invites[at]?.asked;
    if (!asked || !isSame(asked.content, approval.request)) throw refused('not-found');
    const manager = home.members.find((it) => it.accountId === managerId);
    if (manager?.notes.version !== approval.notes.version - 1) throw refused('household-changed');
    if (approval.keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    const { accountId, notes } = asked;
    const { keyVersion } = home;
    manager.notes = approval.notes;
    home.invites.splice(at, 1);
    home.members.push({
      ...{ accountId, notes, joinedAt: this.time },
      name: { ...approval.memberName, keyVersion },
      keyWrap: { kind: 'member', wrap: approval.keyWrap },
    });
    home.events.push({
      ...{ ...approval.event, kind: 'joined', accountId, keyVersion },
      createdAt: this.time,
    });
  }

  #keepKeyPair(accountId: string, keyPair: StoredKeyPair): void {
    const kept = this.keyPairs.get(accountId);
    if (kept && !isSame(kept, keyPair)) throw refused('key-pair-changed');
    this.keyPairs.set(accountId, structuredClone(keyPair));
  }

  #managed(accountId: string): Home {
    const home = this.homes.find(({ managerId }) => managerId === accountId);
    if (!home) throw refused('not-allowed');
    return home;
  }

  #invites() {
    return this.homes.flatMap((home) =>
      home.invites
        .filter(({ expiresAt }) => expiresAt > this.time)
        .map((invite) => ({ home, invite })),
    );
  }

  #view(home: Home, accountId: string, since: number): StoredHousehold | null {
    const own = home.members.find((it) => it.accountId === accountId);
    if (!own) return null;
    const isManager = home.managerId === accountId;
    return {
      ...{ id: home.id, keyVersion: home.keyVersion, managerId: home.managerId, name: home.name },
      ...{ keyWrap: own.keyWrap, notes: own.notes },
      members: home.members.map(({ accountId: id, name, joinedAt }) => ({
        ...{ accountId: id, name, joinedAt },
      })),
      invites: isManager
        ? home.invites.map(({ request: { id, keyVersion, secret }, expiresAt, asked }) => ({
            ...{ id, keyVersion, secret, expiresAt },
            request: asked && {
              ...{ accountId: asked.accountId, content: asked.content },
              ...{ requestedAt: asked.requestedAt, nameVersion: 0 },
            },
          }))
        : [],
      events: home.events.filter(({ createdAt }) => createdAt >= since),
    };
  }

  async #answer<T>(method: Method, body: unknown, work: () => T): Promise<T> {
    const at = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = at === -1 ? [] : this.#faults.splice(at, 1);
    if (fault?.when === 'before') throw refused(fault.code);
    this.requests.push({ method, body: structuredClone(body) });
    const result = structuredClone(work());
    await Promise.resolve();
    if (fault) throw refused(fault.code);
    return result;
  }
}

const refused = (code: HouseholdErrorCode) => new HouseholdError(code);

function isSame(a: unknown, b: unknown, except: readonly string[] = []): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (key, part: unknown) =>
      except.includes(key)
        ? undefined
        : ArrayBuffer.isView(part)
          ? [...new Uint8Array(part.buffer, part.byteOffset, part.byteLength)]
          : part,
    );
  return text(a) === text(b);
}

/** 家族を使わないテストで、つないでおくもの */
export const noHouseholds = {
  open: () => undefined,
  close: () => undefined,
  suspend: () => undefined,
  refresh: () => Promise.resolve(),
} as unknown as Households;
