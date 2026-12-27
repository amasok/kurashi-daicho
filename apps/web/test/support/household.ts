// 共有の保管庫のサーバーの代わり。確かめる条件は apps/worker のうち、画面の動きに関わるものだけ。名前は架空のもの
import type { AuthKey } from '@torisetsu/crypto';
import {
  MAX_JOINED_HOUSEHOLDS,
  MAX_OWNED_HOUSEHOLDS,
  type MemberRole,
} from '@torisetsu/domain/household';
import { createHouseholds, type Households } from '../../src/contexts/household/index.ts';
import {
  type Approval,
  type FoundInvite,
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
} from '../../src/contexts/household/application/ports.ts';
import type { Identity } from '../../src/contexts/identity/index.ts';
import type { FakeBrowser } from './fakes.ts';

type Method = keyof HouseholdApi;

interface Member {
  accountId: string;
  name: StoredName;
  role: MemberRole;
  notes: StoredHousehold['notes'];
  keyWrap: StoredHousehold['keyWrap'];
  joinedAt: number;
}

interface Invite {
  request: NewInvite;
  expiresAt: number;
  asked: (NewRequest & { accountId: string; requestedAt: number }) | null;
}

export interface Home {
  id: string;
  keyVersion: number;
  managerId: string | null;
  term: number;
  latestChange: number;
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
  /** 招待を開いた人に返すものに手を加える */
  tamperInvite: ((invite: FoundInvite) => FoundInvite) | null = null;
  /** 認めた招待と、その保管庫 */
  readonly #admitted = new Map<string, string>();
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
      keep: (accountId, keys) => identity().keepHouseholds(accountId, keys),
      sessionLost: () => void identity().sessionLost(),
      now: () => this.time,
    });
  }

  /** 入っている保管庫 */
  homesOf(accountId: string): Home[] {
    return this.homes.filter(({ members }) => members.some((it) => it.accountId === accountId));
  }

  api(accountOf: () => string): HouseholdApi {
    const write = (method: Method, body: unknown, authKey: AuthKey, work: () => void) => {
      this.authKeys.push(authKey);
      return this.#answer(method, body, work);
    };
    return {
      list: () =>
        this.#answer('list', null, () => ({
          enabled: this.enabled,
          households: this.homesOf(accountOf())
            .map((home) => this.#view(home, accountOf()))
            .map((home) => this.tamper?.(home) ?? home),
        })),
      events: (vaultId, since) =>
        this.#answer('events', { vaultId, since }, () =>
          this.#joined(accountOf(), vaultId).events.filter(({ createdAt }) => createdAt >= since),
        ),
      keyPair: () => this.#answer('keyPair', null, () => this.keyPairs.get(accountOf()) ?? null),
      create: (made, authKey) =>
        write('create', made, authKey, () => {
          this.#create(accountOf(), made);
        }),
      rewrap: (vaultId, rewrap, authKey) =>
        write('rewrap', rewrap, authKey, () => {
          const home = this.#joined(accountOf(), vaultId);
          const member = home.members.find((it) => it.accountId === accountOf());
          if (!member || home.keyVersion !== rewrap.keyVersion) throw refused('vault-key-changed');
          if (rewrap.notes.version !== member.notes.version + 1) throw refused('household-changed');
          member.keyWrap = { kind: 'shared', wrap: rewrap.keyWrap };
          member.notes = rewrap.notes;
        }),
      invite: (vaultId, invite, authKey) =>
        write('invite', invite, authKey, () => {
          const home = this.#managed(accountOf(), vaultId);
          if (home.invites.some(({ request }) => request.id === invite.id)) return;
          if (home.invites.length >= 3) throw refused('too-many-invites');
          home.invites.push({ request: invite, expiresAt: this.time + 7 * DAY, asked: null });
        }),
      cancelInvite: (vaultId, id) =>
        this.#answer('cancelInvite', id, () => {
          const home = this.#managed(accountOf(), vaultId);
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
          const { id, keyVersion, content, role } = invite.request;
          const shown = {
            ...{ id, keyVersion, content, role, expiresAt },
            householdId: home.id,
            managerId: home.managerId ?? '',
            members: home.members.length,
            requested: asked !== null,
            notesVersion: 0,
          };
          return this.tamperInvite?.(shown) ?? shown;
        }),
      request: (id, request, authKey) =>
        write('request', request, authKey, () => {
          const accountId = accountOf();
          const joined = this.homesOf(accountId);
          // 認められた招待は消えるので、もう入っているかは、申し込んだ保管庫で見分ける
          const was = this.#admitted.get(id);
          if (joined.some((home) => home.id === was)) throw refused('already-in-household');
          const found = this.#invites().find((it) => it.invite.request.id === id);
          if (!found) throw refused('not-found');
          const { home, invite } = found;
          if (joined.includes(home)) throw refused('already-in-household');
          if (joined.length >= MAX_JOINED_HOUSEHOLDS) throw refused('too-many-joined');
          if (invite.asked) {
            if (isSame(invite.asked, request, ['accountId', 'requestedAt'])) return;
            throw refused('invite-taken');
          }
          this.#keepKeyPair(accountId, request.keyPair);
          invite.asked = { ...structuredClone(request), accountId, requestedAt: this.time };
        }),
      approve: (vaultId, id, approval, authKey) =>
        write('approve', approval, authKey, () => {
          this.#approve(accountOf(), vaultId, id, approval);
        }),
    };
  }

  /** オーナーの端末で作った、新しい版の鍵を配る。外す操作 (5-7) の代わり */
  replaceKey(home: Home, wraps: ReadonlyMap<string, StoredHousehold['keyWrap']>) {
    home.keyVersion += 1;
    for (const member of home.members) {
      member.keyWrap = wraps.get(member.accountId) ?? member.keyWrap;
    }
  }

  #create(accountId: string, made: NewHousehold): void {
    const joined = this.homesOf(accountId);
    if (joined.some(({ id }) => id === made.id)) return;
    const owned = joined.filter(({ managerId }) => managerId === accountId);
    if (owned.length >= MAX_OWNED_HOUSEHOLDS) throw refused('too-many-owned');
    this.#keepKeyPair(accountId, made.keyPair);
    this.homes.push({
      id: made.id,
      keyVersion: 1,
      managerId: accountId,
      term: 1,
      latestChange: 0,
      name: { version: 1, keyVersion: 1, content: made.name },
      members: [
        {
          accountId,
          name: { version: 1, keyVersion: 1, content: made.memberName },
          role: 'edit',
          notes: { version: 1, term: 1, content: made.notes },
          keyWrap: { kind: 'shared', wrap: made.keyWrap },
          joinedAt: this.time,
        },
      ],
      invites: [],
      events: [],
    });
  }

  #approve(managerId: string, vaultId: string, id: string, approval: Approval): void {
    const home = this.#managed(managerId, vaultId);
    if (home.events.some((event) => event.id === approval.event.id)) return;
    const at = home.invites.findIndex(({ request }) => request.id === id);
    const invite = home.invites[at];
    const asked = invite?.asked;
    if (!asked || !isSame(asked.content, approval.request)) throw refused('not-found');
    const manager = home.members.find((it) => it.accountId === managerId);
    if (manager?.notes.version !== approval.notes.version - 1) throw refused('household-changed');
    if (approval.keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    const { accountId, notes } = asked;
    const { keyVersion, term } = home;
    manager.notes = { ...approval.notes, term };
    home.invites.splice(at, 1);
    this.#admitted.set(id, home.id);
    home.members.push({
      ...{ accountId, joinedAt: this.time, role: invite.request.role },
      notes: { ...notes, term },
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

  #managed(accountId: string, vaultId: string): Home {
    const home = this.#joined(accountId, vaultId);
    if (home.managerId !== accountId) throw refused('not-allowed');
    return home;
  }

  #joined(accountId: string, vaultId: string): Home {
    const home = this.homesOf(accountId).find(({ id }) => id === vaultId);
    if (!home) throw refused('not-found');
    return home;
  }

  #invites() {
    return this.homes.flatMap((home) =>
      home.invites
        .filter(({ expiresAt }) => expiresAt > this.time)
        .map((invite) => ({ home, invite })),
    );
  }

  #view(home: Home, accountId: string): StoredHousehold {
    const own = home.members.find((it) => it.accountId === accountId);
    if (!own) throw new Error('not joined');
    const { id, keyVersion, managerId, term, latestChange, name } = home;
    return {
      ...{ id, keyVersion, managerId, term, latestChange, name },
      ...{ keyWrap: own.keyWrap, notes: own.notes },
      members: home.members.map((member) => ({
        ...{ accountId: member.accountId, name: member.name },
        ...{ role: member.role, joinedAt: member.joinedAt },
      })),
      invites:
        managerId === accountId
          ? home.invites.map(({ request, expiresAt, asked }) => ({
              ...{ id: request.id, keyVersion: request.keyVersion, secret: request.secret },
              ...{ role: request.role, expiresAt },
              request: asked && {
                ...{ accountId: asked.accountId, content: asked.content },
                ...{ requestedAt: asked.requestedAt, nameVersion: 0 },
              },
            }))
          : [],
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

/** 共有の保管庫を使わないテストで、つないでおくもの */
export const noHouseholds = {
  open: () => undefined,
  close: () => undefined,
  suspend: () => undefined,
  refresh: () => Promise.resolve(null),
} as unknown as Households;
