// 共有の保管庫のサーバーの代わり。確かめる条件は apps/worker のうち、画面の動きに関わるものだけ。名前は架空のもの
import type { AuthKey } from '@torisetsu/crypto';
import {
  MAX_JOINED_HOUSEHOLDS,
  MAX_OWNED_HOUSEHOLDS,
  type MemberRole,
  TAKEOVER,
} from '@torisetsu/domain/household';
import { createHouseholds, type Households } from '../../src/contexts/household/index.ts';
import {
  type Approval,
  type Choice,
  type EndedHousehold,
  type FoundInvite,
  type Handover,
  type HandoverMessage,
  type HouseholdApi,
  HouseholdError,
  type HouseholdErrorCode,
  type NewDirectInvite,
  type NewHousehold,
  type NewInvite,
  type KeyedEvent,
  type NewRequest,
  type NewRoster,
  type PreviousKey,
  type ReceivedInvite,
  type Removal,
  type StoredEvent,
  type StoredHousehold,
  type StoredKeyPair,
  type StoredName,
  type StoredRoster,
  type Takeover,
  type Versioned,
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
  agentAllowed: boolean;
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
  /** 名前で招いて、まだ受けていないもの */
  directInvites: { request: NewDirectInvite; expiresAt: number }[];
  roster: (NewRoster & { term: number; keyVersion: number }) | null;
  events: StoredEvent[];
  previousKeys: PreviousKey[];
  needsNewKey: boolean;
  needsCheck: boolean;
  versionFloor: number;
  /** 鍵を入れ替えるまでの間の、抜けた人 */
  left: { accountId: string; name: StoredName }[];
  managerDetachedBy: StoredHousehold['managerDetachedBy'];
  /** 譲る頼み */
  handover: { id: string; accountId: string; expiresAt: number; acceptedAt: number | null } | null;
  handoverMessages: (HandoverMessage & { accountId: string; request: string })[];
  /** あとを頼む人。サーバーが覚えている値 */
  successor: string | null;
  takeover: StoredHousehold['takeover'];
  agentAccess: boolean;
  agentPeople: boolean;
  /** 「消したもの」のほかに、中身がある */
  hasProducts: boolean;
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
  /** 届いた名前の招待に手を加える */
  tamperReceived: ((invite: ReceivedInvite) => ReceivedInvite) | null = null;
  /** 相手の控え */
  readonly contacts = new Map<string, Versioned>();
  /** もう入っていない人と、その保管庫 */
  readonly ended: (EndedHousehold & { accountId: string })[] = [];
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
        this.#answer('list', null, () => {
          this.#cancelOffers(accountOf());
          return {
            enabled: this.enabled,
            ended: this.ended.filter(
              ({ accountId, id }) =>
                accountId === accountOf() &&
                !this.homesOf(accountId).some((home) => home.id === id),
            ),
            households: this.homesOf(accountOf())
              .map((home) => this.#view(home, accountOf()))
              .map((home) => this.tamper?.(home) ?? home),
            received: this.#received(accountOf()),
            contacts: this.contacts.get(accountOf()) ?? null,
          };
        }),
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
          requireNext(home, member.notes.version, rewrap.notes.version);
          member.keyWrap = { kind: 'shared', wrap: rewrap.keyWrap };
          member.notes = rewrap.notes;
          if (rewrap.roster) {
            if (home.managerId !== accountOf()) throw refused('household-changed');
            this.#putRoster(home, rewrap.roster);
          }
          this.#keepContacts(accountOf(), rewrap.contacts);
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
            agentAccess: home.agentAccess,
            requested: asked !== null,
            notesVersion: home.versionFloor,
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
      inviteDirectly: (vaultId, invite, authKey) =>
        write('inviteDirectly', invite, authKey, () => {
          const home = this.#managed(accountOf(), vaultId);
          const { id, accountId, keyVersion, notes, roster } = invite;
          if (home.directInvites.some(({ request }) => request.id === id)) return;
          const manager = home.members.find((it) => it.accountId === accountOf());
          if (!manager || home.directInvites.some((it) => it.request.accountId === accountId)) {
            throw refused('household-changed');
          }
          if (home.members.some((it) => it.accountId === accountId)) {
            throw refused('already-in-household');
          }
          if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
          requireNext(home, manager.notes.version, notes.version);
          manager.notes = { ...notes, term: home.term };
          this.#putRoster(home, roster);
          home.directInvites.push({
            request: structuredClone(invite),
            expiresAt: this.time + 7 * DAY,
          });
        }),
      endDirectInvite: (vaultId, id, replaceKey) =>
        this.#answer('endDirectInvite', { id, replaceKey }, () => {
          const home = this.homes.find((it) => it.id === vaultId);
          const invite = home?.directInvites.find(({ request }) => request.id === id);
          if (!home || !invite) throw refused('not-found');
          const isManager = home.managerId === accountOf();
          if (!isManager && (invite.request.accountId !== accountOf() || replaceKey)) {
            throw refused('not-allowed');
          }
          home.directInvites.splice(home.directInvites.indexOf(invite), 1);
          if (replaceKey) home.needsNewKey = true;
        }),
      acceptInvite: (vaultId, id, acceptance, authKey) =>
        write('acceptInvite', acceptance, authKey, () => {
          const accountId = accountOf();
          const home = this.homes.find((it) => it.id === vaultId);
          if (home?.events.some((event) => event.id === acceptance.event.id)) return;
          const invite = home?.directInvites.find(
            ({ request, expiresAt }) =>
              request.id === id && request.accountId === accountId && expiresAt > this.time,
          );
          if (!home || !invite) throw refused('not-found');
          if (this.homesOf(accountId).length >= MAX_JOINED_HOUSEHOLDS) {
            throw refused('too-many-joined');
          }
          const { keyVersion, keyWrap, notes, memberName, event } = acceptance;
          if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
          home.directInvites.splice(home.directInvites.indexOf(invite), 1);
          home.handover = null;
          home.members.push({
            ...{ accountId, joinedAt: this.time, role: invite.request.role, agentAllowed: false },
            notes: { ...notes, term: home.term },
            name: { ...memberName, keyVersion },
            keyWrap: { kind: 'shared', wrap: keyWrap },
          });
          this.#note(home, accountId, 'joined', { ...event, keyVersion });
        }),
      remove: (vaultId, removal, authKey) =>
        write('remove', removal, authKey, () => {
          this.#remove(accountOf(), vaultId, removal);
        }),
      leave: (vaultId, event) =>
        this.#answer('leave', event, () => {
          const accountId = accountOf();
          if (this.ended.some((it) => it.id === vaultId && it.accountId === accountId)) {
            if (!this.homesOf(accountId).some(({ id }) => id === vaultId)) return;
          }
          const home = this.#joined(accountId, vaultId);
          if (home.managerId === accountId) throw refused('not-allowed');
          if (event) this.#note(home, accountId, 'left', event);
          this.#end(home, accountId, 'left');
        }),
      changeRole: (vaultId, accountId, event, authKey) => {
        if (authKey) this.authKeys.push(authKey);
        const role: MemberRole = authKey ? 'edit' : 'view';
        return this.#answer('changeRole', { accountId, role }, () => {
          const home = this.#managed(accountOf(), vaultId);
          const member = home.members.find((it) => it.accountId === accountId);
          if (!member) throw refused('household-changed');
          if (home.events.some(({ id }) => id === event.id)) return;
          this.#note(home, accountId, 'role-changed', event);
          member.role = role;
          if (role === 'view' && home.handover?.accountId === accountId) home.handover = null;
          if (role === 'view') this.#unchoose(home, accountId);
        });
      },
      setAgents: (vaultId, target, event, authKey) => {
        if (authKey) this.authKeys.push(authKey);
        const allowed = authKey !== null;
        return this.#answer('setAgents', { target, allowed }, () => {
          const home = this.#managed(accountOf(), vaultId);
          if (home.events.some(({ id }) => id === event.id)) return;
          if ('setting' in target) {
            home[target.setting === 'access' ? 'agentAccess' : 'agentPeople'] = allowed;
            this.#note(home, accountOf(), 'agents-changed', event);
            return;
          }
          const member = home.members.find((it) => it.accountId === target.member);
          if (!member) throw refused('household-changed');
          member.agentAllowed = allowed;
          this.#note(home, target.member, 'agent-allowed', event);
        });
      },
      rename: (vaultId, name) =>
        this.#answer('rename', name, () => {
          const home = this.#managed(accountOf(), vaultId);
          if (name.keyVersion !== home.keyVersion) throw refused('vault-key-changed');
          requireNext(home, home.name.version, name.version);
          home.name = name;
        }),
      renameSelf: (vaultId, name) =>
        this.#answer('renameSelf', name, () => {
          const home = this.#joined(accountOf(), vaultId);
          const member = home.members.find((it) => it.accountId === accountOf());
          if (!member || name.keyVersion !== home.keyVersion) throw refused('vault-key-changed');
          requireNext(home, member.name.version, name.version);
          member.name = name;
        }),
      disband: (vaultId, authKey) =>
        write('disband', vaultId, authKey, () => {
          const accountId = accountOf();
          if (this.ended.some((it) => it.id === vaultId && it.accountId === accountId)) return;
          const home = this.#managed(accountId, vaultId);
          if (home.members.length > 1) throw refused('has-members');
          if (home.hasProducts) throw refused('not-empty');
          this.homes.splice(this.homes.indexOf(home), 1);
          this.ended.push({ id: vaultId, accountId, endedAt: this.time, reason: 'disbanded' });
        }),
      askHandover: (vaultId, id, member) =>
        this.#answer('askHandover', { id, member }, () => {
          const home = this.#managed(accountOf(), vaultId);
          const { handover } = home;
          if (handover?.id === id) return;
          const asked = home.members.find((it) => it.accountId === member);
          if (handover || asked?.role !== 'edit' || member === accountOf()) {
            throw refused('household-changed');
          }
          home.handover = {
            ...{ id, accountId: member, acceptedAt: null },
            expiresAt: this.time + 7 * DAY,
          };
        }),
      cancelHandover: (vaultId, id) =>
        this.#answer('cancelHandover', id, () => {
          const home = this.#joined(accountOf(), vaultId);
          if (home.handover?.id !== id) throw refused('not-found');
          if (![home.managerId, home.handover.accountId].includes(accountOf())) {
            throw refused('not-found');
          }
          home.handover = null;
        }),
      acceptHandover: (vaultId, id, authKey) =>
        write('acceptHandover', id, authKey, () => {
          const { handover } = this.#joined(accountOf(), vaultId);
          if (handover?.id !== id || handover.accountId !== accountOf()) {
            throw refused('not-found');
          }
          handover.acceptedAt ??= this.time;
        }),
      completeHandover: (vaultId, handover, authKey) =>
        write('completeHandover', handover, authKey, () => {
          this.#handOver(accountOf(), vaultId, handover);
        }),
      chooseSuccessor: (vaultId, choice, authKey) =>
        write('chooseSuccessor', choice, authKey, () => {
          this.#choose(accountOf(), vaultId, choice);
        }),
      requestTakeover: (vaultId, id, event, authKey) =>
        write('requestTakeover', { id, event }, authKey, () => {
          const accountId = accountOf();
          const home = this.#joined(accountId, vaultId);
          if (home.successor !== accountId) throw refused('not-allowed');
          if (home.takeover?.id === id) return;
          const again = (home.takeover?.requestedAt ?? 0) + TAKEOVER.interval;
          if (!isCurrent(home) || this.time < again) throw refused('household-changed');
          this.#note(home, accountId, 'takeover-requested', event);
          const readyAt = home.managerId ? null : this.time + TAKEOVER.waitWithoutOwner;
          home.takeover = { id, requestedAt: this.time, readyAt };
        }),
      completeTakeover: (vaultId, takeover, authKey) =>
        write('completeTakeover', takeover, authKey, () => {
          this.#takeOver(accountOf(), vaultId, takeover);
        }),
    };
  }

  /**
   * 運営者が、サーバーを `before` を写した時点に戻し、docs/release.md の手順をした後の様子にする
   * @param generation 新しい世代。版の下限は、この 1000 倍
   */
  restore(home: Home, before: Home, generation: number) {
    const { needsCheck, versionFloor } = { needsCheck: true, versionFloor: generation * 1000 };
    Object.assign(home, structuredClone(before), { needsCheck, versionFloor });
    Object.assign(home, { invites: [], directInvites: [], handover: null });
  }

  /** オーナーへの知らせのメールが送れた */
  sendNotice(home: Home) {
    if (!home.takeover?.id) throw new Error('申し出がない');
    home.takeover = { ...home.takeover, readyAt: this.time + TAKEOVER.wait };
  }

  /** オーナーのアカウントが消えた */
  loseOwner(home: Home) {
    const at = home.members.findIndex((it) => it.accountId === home.managerId);
    home.members.splice(at, 1);
    Object.assign(home, { managerId: null, needsNewKey: true });
  }

  /** オーナーが一覧を受け取ると、申し出は取りやめになる */
  #cancelOffers(accountId: string): void {
    for (const home of this.homesOf(accountId)) {
      if (home.managerId === accountId && home.takeover?.id) {
        home.takeover = { ...home.takeover, id: null, readyAt: null };
      }
    }
  }

  #unchoose(home: Home, accountId: string): void {
    if (home.successor === accountId) Object.assign(home, { successor: null, takeover: null });
  }

  #choose(managerId: string, vaultId: string, { keyVersion, accountId, roster }: Choice): void {
    const home = this.#managed(managerId, vaultId);
    if (isSame(home.roster?.content, roster.content)) return;
    if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    if (accountId !== (roster.successor ?? null)) throw refused('rejected');
    this.#putRoster(home, roster);
  }

  #takeOver(accountId: string, vaultId: string, request: Takeover): void {
    const home = this.#joined(accountId, vaultId);
    const { id, keyVersion, term, messages, event } = request;
    if (home.handoverMessages.some((it) => it.request === id)) return;
    const readyAt = home.takeover?.readyAt ?? Infinity;
    const isReady = readyAt <= this.time && this.time < readyAt + TAKEOVER.lifetime;
    if (home.successor !== accountId || home.takeover?.id !== id || !isReady) {
      throw refused('not-found');
    }
    if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    const joined = home.members.map((it) => it.accountId).sort();
    const told = messages.map((it) => it.accountId).sort();
    if (!isCurrent(home) || told.join() !== joined.join()) throw refused('household-changed');
    requireNext(home, home.term, term);
    this.#note(home, accountId, 'taken-over', { ...event, keyVersion });
    for (const message of messages) {
      const to = message.accountId;
      const roster = this.#rosterFor(home, to);
      const keyWrap = home.members.find((it) => it.accountId === to)?.keyWrap ?? null;
      if (!roster?.seal) throw refused('household-changed');
      home.handoverMessages.push({
        ...{ ...message, request: id, managerId: accountId, keyVersion, term },
        takeover: structuredClone({ roster: { ...roster, seal: roster.seal }, keyWrap }),
      });
    }
    Object.assign(home, { managerId: accountId, term, handover: null });
    Object.assign(home, { invites: [], directInvites: [], successor: null, takeover: null });
  }

  #handOver(managerId: string, vaultId: string, request: Handover): void {
    const home = this.#joined(managerId, vaultId);
    if (home.events.some(({ id }) => id === request.event.id)) return;
    if (home.managerId !== managerId) throw refused('not-allowed');
    const { id, accountId, keyVersion, term, messages, event } = request;
    if (home.handover?.id !== id || home.handover.acceptedAt === null) throw refused('not-found');
    if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    const joined = home.members.map((it) => it.accountId).sort();
    const told = messages.map((it) => it.accountId).sort();
    if (home.needsCheck || home.handover.accountId !== accountId || told.join() !== joined.join()) {
      throw refused('household-changed');
    }
    requireNext(home, home.term, term);
    this.#note(home, accountId, 'handed-over', { ...event, keyVersion });
    home.handoverMessages.push(
      ...messages.map((message) => ({
        ...{ ...message, request: id, managerId, keyVersion, term },
        takeover: null,
      })),
    );
    Object.assign(home, { managerId: accountId, term, handover: null });
    Object.assign(home, { successor: null, takeover: null });
    Object.assign(home, { invites: [], directInvites: [] });
  }

  #received(accountId: string): ReceivedInvite[] {
    return this.homes.flatMap((home) =>
      home.directInvites
        .filter(({ request, expiresAt }) => {
          return request.accountId === accountId && expiresAt > this.time;
        })
        .map(({ request, expiresAt }) => {
          const { id, role, keyVersion, content, keyWrap } = request;
          const shown = {
            ...{ id, role, keyVersion, content, keyWrap, expiresAt },
            ...{ householdId: home.id, managerId: home.managerId ?? '', term: home.term },
            members: home.members.length,
            agentAccess: home.agentAccess,
            ...{ notesVersion: home.versionFloor, nameVersion: home.versionFloor },
          };
          return this.tamperReceived?.(shown) ?? shown;
        }),
    );
  }

  #keepContacts(accountId: string, contacts: Versioned | undefined): void {
    if (!contacts) return;
    const before = this.contacts.get(accountId)?.version ?? 0;
    if (contacts.version !== before + 1) throw refused('household-changed');
    this.contacts.set(accountId, structuredClone(contacts));
  }

  #putRoster(home: Home, roster: NewRoster, keyVersion = home.keyVersion): void {
    requireNext(home, home.roster?.version ?? 0, roster.version);
    home.roster = { ...structuredClone(roster), term: home.term, keyVersion };
    const successor = roster.successor ?? null;
    if (successor !== null) {
      const chosen = home.members.find((it) => it.accountId === successor);
      if (chosen?.role !== 'edit' || successor === home.managerId) {
        throw refused('household-changed');
      }
    }
    // 名簿を書くと、申し出は終わる。別の人にしたら、前の人の日時で待たせない
    home.takeover =
      home.takeover && home.successor === successor
        ? { ...home.takeover, id: null, readyAt: null }
        : null;
    home.successor = successor;
  }

  #rosterFor(home: Home, accountId: string): StoredRoster | null {
    if (!home.roster) return null;
    const { version, content, term, keyVersion, seals } = home.roster;
    const seal = seals.find((it) => it.accountId === accountId)?.seal ?? null;
    return { version, content, term, keyVersion, seal };
  }

  #note(
    home: Home,
    accountId: string,
    kind: StoredEvent['kind'],
    { id, keyVersion, content }: KeyedEvent,
  ): void {
    if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    home.events.push({ id, keyVersion, content, kind, accountId, createdAt: this.time });
  }

  #end(home: Home, accountId: string, reason: EndedHousehold['reason']): void {
    const at = home.members.findIndex((it) => it.accountId === accountId);
    const [member] = home.members.splice(at, 1);
    home.handoverMessages = home.handoverMessages.filter((it) => it.accountId !== accountId);
    if (home.handover?.accountId === accountId) home.handover = null;
    this.#unchoose(home, accountId);
    if (member && reason === 'left') {
      home.needsNewKey = true;
      home.left.push({ accountId, name: member.name });
    }
    this.ended.push({ id: home.id, accountId, endedAt: this.time, reason });
  }

  #remove(managerId: string, vaultId: string, removal: Removal): void {
    const home = this.#managed(managerId, vaultId);
    const manager = home.members.find((it) => it.accountId === managerId);
    if (!manager) throw refused('not-found');
    const { keyVersion, nextKeyVersion, members, removed } = removal;
    if (home.keyVersion === nextKeyVersion && isSame(manager.keyWrap?.wrap, removal.keyWrap))
      return;
    if (keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    const named = [managerId, ...[...members, ...removed].map(({ accountId }) => accountId)];
    const joined = home.members.map(({ accountId }) => accountId);
    if (named.sort().join() !== joined.sort().join()) throw refused('household-changed');
    if (removed.length === 0 && !home.needsNewKey && !home.needsCheck) throw refused('rejected');
    requireNext(home, keyVersion, nextKeyVersion);
    requireNext(home, home.name.version, removal.name.version);
    requireNext(home, manager.notes.version, removal.notes.version);
    this.#putRoster(home, removal.roster, nextKeyVersion);
    for (const { accountId } of removed) this.#end(home, accountId, 'removed');
    home.previousKeys.push({
      ...{ keyVersion: nextKeyVersion, previousVersion: keyVersion },
      key: removal.previousKey,
    });
    home.keyVersion = nextKeyVersion;
    home.name = { ...removal.name, keyVersion: nextKeyVersion };
    manager.name = { ...removal.memberName, keyVersion: nextKeyVersion };
    manager.keyWrap = { kind: 'shared', wrap: removal.keyWrap };
    manager.notes = { ...removal.notes, term: home.term };
    for (const { accountId, keyWrap, memberName } of members) {
      const member = home.members.find((it) => it.accountId === accountId);
      if (!member) continue;
      member.keyWrap = { kind: 'member', wrap: keyWrap };
      member.name = { ...memberName, keyVersion: nextKeyVersion };
    }
    for (const { accountId, event } of removed) {
      this.#note(home, accountId, 'removed', { ...event, keyVersion: nextKeyVersion });
    }
    Object.assign(home, { needsNewKey: false, needsCheck: false, left: [] });
    Object.assign(home, { invites: [], directInvites: [] });
  }

  /** オーナーの端末で作った、新しい版の鍵を配る。前の鍵を渡さない、行儀の悪いサーバーの代わり */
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
          agentAllowed: false,
        },
      ],
      invites: [],
      directInvites: [],
      roster: { ...structuredClone(made.roster), term: 1, keyVersion: 1 },
      events: [],
      previousKeys: [],
      ...{ needsNewKey: false, needsCheck: false, versionFloor: 0, left: [] },
      ...{ managerDetachedBy: null, hasProducts: false },
      ...{ handover: null, handoverMessages: [], successor: null, takeover: null },
      ...{ agentAccess: false, agentPeople: false },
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
    if (!manager) throw refused('household-changed');
    requireNext(home, manager.notes.version, approval.notes.version);
    if (approval.keyVersion !== home.keyVersion) throw refused('vault-key-changed');
    this.#keepContacts(managerId, approval.contacts);
    this.#putRoster(home, approval.roster);
    const { accountId, notes } = asked;
    home.directInvites = home.directInvites.filter((it) => it.request.accountId !== accountId);
    const { keyVersion, term } = home;
    manager.notes = { ...approval.notes, term };
    home.invites.splice(at, 1);
    this.#admitted.set(id, home.id);
    home.handover = null;
    home.members.push({
      ...{ accountId, joinedAt: this.time, role: invite.request.role, agentAllowed: false },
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
      ...{ previousKeys: home.previousKeys, versionFloor: home.versionFloor },
      ...{ needsNewKey: home.needsNewKey, needsCheck: home.needsCheck },
      left: managerId === accountId ? home.left : [],
      roster: this.#rosterFor(home, accountId),
      directInvites:
        managerId === accountId
          ? home.directInvites
              .filter(({ expiresAt }) => expiresAt > this.time)
              .map(({ request, expiresAt }) => ({
                ...{ id: request.id, accountId: request.accountId, role: request.role },
                expiresAt,
              }))
          : [],
      managerDetachedBy: home.managerDetachedBy,
      handover: [managerId, home.handover?.accountId].includes(accountId) ? home.handover : null,
      handoverMessages: home.handoverMessages
        .filter((it) => it.accountId === accountId)
        .map(({ term, managerId, keyVersion, content, takeover }) => ({
          ...{ term, managerId, keyVersion, content, takeover },
        })),
      ...{ successor: home.successor, takeover: home.takeover },
      ...{ agentAccess: home.agentAccess, agentPeople: home.agentPeople },
      members: home.members.map((member) => ({
        ...{ accountId: member.accountId, name: member.name },
        ...{ role: member.role, joinedAt: member.joinedAt, agentAllowed: member.agentAllowed },
      })),
      invites:
        managerId === accountId
          ? home.invites.map(({ request, expiresAt, asked }) => ({
              ...{ id: request.id, keyVersion: request.keyVersion, secret: request.secret },
              ...{ role: request.role, expiresAt },
              request: asked && {
                ...{ accountId: asked.accountId, content: asked.content },
                ...{ requestedAt: asked.requestedAt, nameVersion: home.versionFloor },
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

/** 名簿が、いまのオーナーの、いまの版の鍵のもので、サーバーの覚えている人と合う */
const isCurrent = ({ roster, term, keyVersion, successor, needsCheck }: Home): boolean =>
  !needsCheck &&
  roster?.term === term &&
  roster.keyVersion === keyVersion &&
  roster.successor === successor;

/** 次に書く版は、いまの版と下限の、大きいほうの次 */
function requireNext({ versionFloor }: Home, before: number, next: number): void {
  if (next !== Math.max(before, versionFloor) + 1) throw refused('household-changed');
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
  subscribe: () => () => undefined,
} as unknown as Households;
