import {
  type AccountKey,
  type AuthKey,
  deriveAuthKey,
  deriveInviteLookup,
  formatInviteSecret,
  type HouseholdInvite,
  type NotedManager,
  type InviteSecret,
  parseInviteSecret,
} from '@torisetsu/crypto';
import {
  type HouseholdEventKind,
  type MemberRole,
  shownHouseholdName,
} from '@torisetsu/domain/household';
import type { HouseholdChange } from '../../identity/index.ts';
import {
  holdsVersion,
  type HouseholdKeys,
  mergeKeys,
  newerSeen,
  type OpenedVault,
} from '../../vault/index.ts';
import { agentEvent, type AgentTarget, lendKeys, type LentKey } from './agent-settings.ts';
import {
  confirmedOf,
  type ContactBook,
  openBook,
  peopleIn,
  remember,
  withPeople,
} from './contacts.ts';
import {
  newAcceptance,
  newDirectInvite,
  type OpenedInvite,
  openReceivedInvite,
} from './direct-invites.ts';
import { newHandover } from './handover.ts';
import {
  isSameManager,
  needsRewrap,
  NOTES_TERM,
  newRewrap,
  nextVersion,
  openOnDevice,
  openOwnKeys,
  openWithOwnKeys,
  type OwnKeys,
  vaultAt,
} from './keys.ts';
import { chainOf, isMovedBack, returnedOwner, withReturned } from './owners.ts';
import { newEvent, openEvent, openName, sealName, UNKNOWN_EVENT } from './names.ts';
import {
  type Approval,
  type EndedHousehold,
  type FoundInvite,
  HouseholdError,
  type HouseholdErrorCode,
  type HouseholdPorts,
  type Listed,
  type StoredEvent,
  type StoredHousehold,
  type StoredName,
  UnverifiedMembers,
} from './ports.ts';
import {
  newApproval,
  newHousehold,
  newInvite,
  newRemoval,
  newRequest,
  openFoundInvite,
} from './requests.ts';
import {
  authorOf,
  newRoster,
  nextRosterVersion,
  openCurrentRoster,
  type OpenedRoster,
  withRoster,
} from './roster.ts';
import { isSameKey, presentMembers } from './noted.ts';
import {
  CLOSED,
  type Departure,
  type Household,
  type HouseholdState,
  type Invited,
  type JobKind,
  type KeyState,
  type Notice,
} from './state.ts';
import {
  newChoice,
  newTakeover,
  offerIn,
  ownName,
  requireChosen,
  successorIn,
} from './takeover.ts';

/** 送った分がどうなったか分からない答え。ほかの答えなら、何も書かれていない */
const UNCERTAIN: readonly HouseholdErrorCode[] = ['unreachable', 'trouble'];
/** 送り直したときは、前の分がどうなったかまでは分からない答え */
const UNCERTAIN_AGAIN: readonly HouseholdErrorCode[] = [
  ...UNCERTAIN,
  'too-many-requests',
  'unauthenticated',
  'daily-limit',
];

/** `asOpened` が投げる例外は identity のもの。同じ名前の理由だけを受け取る */
const CODES: readonly HouseholdErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'unauthenticated',
];

/** 鍵を使わない理由のうち、画面で言い分けるもの */
const KEY_STATES: Partial<Record<HouseholdErrorCode, KeyState>> = {
  'key-missing': 'missing',
  'key-went-back': 'went-back',
  'owner-changed': 'owner-changed',
  'owner-returned': 'owner-returned',
};

/** エージェントが書いた知らせ */
const AGENT_WRITES: readonly HouseholdEventKind[] = [
  ...['agent-added', 'agent-edited', 'agent-deleted'],
] as const;

/** 送った要求。結果が分かるまで捨てず、同じものを送り直す */
interface Job {
  readonly kind: JobKind;
  /** どの保管庫のことか */
  readonly household: string;
  readonly send: () => Promise<void>;
  readonly authKey: AuthKey;
  /** できたら、端末に置く鍵。聞き直せば分かるものは null */
  readonly keys: HouseholdKeys | null;
  /** 外す人か、名前で招く人か、新しいオーナーか、あとを頼む人の名前 */
  readonly people?: readonly (string | null)[];
  readonly finished: () => void;
}

/** 申し込みを開いて、認める用意ができたもの */
interface Prepared {
  readonly household: string;
  readonly inviteId: string;
  readonly approval: Approval;
  readonly authKey: AuthKey;
  /** 認めたら、端末に置く鍵 */
  readonly keys: HouseholdKeys;
}

/** 開いた名前の招待と、受けるときに付ける証し */
interface Receivable extends OpenedInvite {
  readonly authKey: AuthKey;
}

/** 受け取った招待のリンク。秘密はメモリだけに置く */
interface Link {
  readonly secret: InviteSecret;
  opened: { readonly invite: FoundInvite; readonly contents: HouseholdInvite } | null;
}

interface Opened {
  readonly accountId: string;
  /** 自分だけの保管庫の ID */
  personal: readonly string[];
  /** 共有の保管庫の鍵。参加を待っているものも入る */
  keys: readonly HouseholdKeys[];
  /** 保管庫の ID ごとの、受け取った知らせ。続きだけを聞けるように取っておく */
  readonly events: Map<string, ReadonlyMap<string, StoredEvent>>;
}

/** いまの版の鍵で書ける、入っている保管庫 */
interface Writable {
  readonly found: StoredHousehold;
  readonly vault: OpenedVault;
}

/** 入力の途中のもの。鍵を開く画面から戻ったときに、入れ直させない */
export interface Draft {
  readonly name: string;
  readonly memberName: string;
  /** 鍵を入れ替えるときに選んだこと。アカウントの ID ごとに、残すか外すか */
  readonly choices: Readonly<Partial<Record<string, 'keep' | 'remove'>>>;
}

const EMPTY_DRAFT: Draft = { name: '', memberName: '', choices: {} };

export type Households = ReturnType<typeof createHouseholds>;

/** 招待のうち、参加してよいかを確かめるもの。`notesVersion` は、その保管庫の版の下限か、前の控えの版 */
type InvitedTo = Pick<FoundInvite, 'householdId' | 'keyVersion' | 'notesVersion'>;

/**
 * 前のオーナーの名前を覚える。サーバーを前の時点に戻してその人に戻ると、名札は、確かめるまで受け取らない
 * 鍵で書き直されていて、だれに確かめればよいかを出せないため
 */
function withOwnerNames(
  keys: HouseholdKeys,
  members: readonly { readonly accountId: string; readonly name: string | null }[],
): HouseholdKeys {
  const { former = [], ownerNames: before = {} } = keys;
  const found = members.flatMap(({ accountId, name }) =>
    name !== null && name !== before[accountId] && former.some((it) => it.account === accountId)
      ? [[accountId, name] as const]
      : [],
  );
  if (found.length === 0) return keys;
  return { ...keys, ownerNames: { ...before, ...Object.fromEntries(found) } };
}

/**
 * 入っている共有の保管庫と、作る・招く・参加する・認める流れ。
 *
 * AK が要る操作は、鍵を開く画面から `change` で始まる。招待の秘密と、送り直すための証しは、
 * この中のメモリだけに置き、アカウントの鍵が閉じたら消す。
 */
export function createHouseholds({ api, asOpened, keep, sessionLost, now }: HouseholdPorts) {
  const listeners = new Set<() => void>();
  let state = CLOSED;
  let opened: Opened | null = null;
  let job: Job | null = null;
  let prepared: Prepared | null = null;
  let receivable: Receivable | null = null;
  let link: Link | null = null;
  /** 開いたリンクの画面へ、まだ案内していない */
  let arrived = false;
  let draft = EMPTY_DRAFT;
  let refreshes = 0;
  /** 画面で見ている保管庫 */
  let watched: string | null = null;

  const update = (change: Partial<HouseholdState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  function dropJob(): void {
    job?.authKey.fill(0);
    job = null;
  }

  function dropPrepared(): void {
    prepared?.authKey.fill(0);
    prepared = null;
    receivable?.authKey.fill(0);
    receivable = null;
  }

  function dropLink(): void {
    link?.secret.fill(0);
    link = null;
    arrived = false;
  }

  /** ログインする前に開いたリンクは、開いていたアカウントがなければ残す */
  function close(): void {
    dropJob();
    dropPrepared();
    if (!opened) return;
    dropLink();
    draft = EMPTY_DRAFT;
    opened = null;
    update(CLOSED);
  }

  function noteSession(error: unknown): void {
    if (codeOf(error) === 'unauthenticated') sessionLost();
  }

  /** リンクかその秘密を受け取る。形が違えば false */
  function receive(text: string): boolean {
    const secret = parseInviteSecret(text.trim().split('#').at(-1) ?? '');
    if (!secret) return false;
    dropLink();
    link = { secret, opened: null };
    update({ joining: { step: 'ready' }, problem: null, done: null });
    return true;
  }

  async function openLink(): Promise<void> {
    const current = link;
    const mine = opened;
    if (!current || !mine || state.joining?.step === 'opening') return;
    update({ joining: { step: 'opening' } });
    try {
      const lookup = await deriveInviteLookup(current.secret);
      const invite = await asOpened(() => api.openInvite(lookup));
      const contents = await openFoundInvite(current.secret, invite).catch(() => {
        // すり替えられたか、壊れている
        throw new HouseholdError('unverified');
      });
      if (link !== current) return;
      requireJoinable(mine, invite, contents);
      current.opened = { invite, contents };
      const { members, expiresAt, requested, role, agentAccess } = invite;
      update({
        joining: {
          step: 'opened',
          household: shownHouseholdName(contents.household) ?? null,
          manager: shownHouseholdName(contents.manager.name) ?? null,
          ...{ role, members, expiresAt, requested, agentAccess },
        },
      });
    } catch (error) {
      noteSession(error);
      if (link === current) update({ joining: { step: 'failed', problem: codeOf(error) } });
    }
  }

  /** 端末に覚えた人と違うオーナーに招かれた。覚えた人より新しいと分かるようにする */
  function withInviter(
    mine: Opened,
    { householdId, notesVersion }: InvitedTo,
    keys: HouseholdKeys,
  ) {
    const held = keysOf(mine, householdId);
    const isSame = !held?.vault || isSameManager(held.manager, keys.manager);
    return isSame ? keys : { ...keys, ownerFloor: notesVersion };
  }

  /** 招待の中身は、招いた人が好きに書ける。自分のものと取り違えるものは、申し込むか受ける前に止める */
  function requireJoinable(
    mine: Opened,
    { householdId, keyVersion, notesVersion }: InvitedTo,
    { manager }: { readonly manager: NotedManager },
  ): void {
    const { list } = state;
    const held = keysOf(mine, householdId);
    // 前の鍵で開く変更が残っている間に、鍵を置き換えない
    if (held?.ended) throw new HouseholdError('unsettled');
    // サーバーを前の時点に戻すと、後から入った人は、鍵が端末にあっても、入っていないことになる
    const isJoined =
      typeof list === 'object'
        ? list.households.some(({ id }) => id === householdId)
        : held?.vault != null;
    if (isJoined) throw new HouseholdError('already-in-household');
    // 端末に残る鍵は、確かめたオーナーのもの。招待で、別の人に替えさせない。サーバーを前の時点に
    // 戻したのなら、招いた人を、いま確かめたことになる
    const isMoved = isMovedBack({ versionFloor: notesVersion }, held);
    if (held?.vault && !isMoved && !isSameManager(held.manager, manager)) {
      throw new HouseholdError('owner-changed');
    }
    if (held?.vault && keyVersion < held.vault.keyVersion) {
      throw new HouseholdError('key-went-back');
    }
    if (mine.personal.includes(householdId) || manager.account === mine.accountId) {
      throw new HouseholdError('unverified');
    }
  }

  /**
   * 入っている保管庫の様子を聞き、届いた鍵を、聞かずに開けるなら開く
   * @returns 保管庫の ID ごとの、いちばん新しい変更の番号。聞けなければ null
   */
  async function refresh(): Promise<ReadonlyMap<string, number> | null> {
    const mine = opened;
    if (!mine) return null;
    refreshes += 1;
    const turn = refreshes;
    const isCurrent = () => mine === opened && turn === refreshes;
    try {
      const listed = await asOpened(() => api.list());
      const { enabled, households: found, ended } = listed;
      const latest = new Map(found.map(({ id, latestChange }) => [id, latestChange]));
      if (!isCurrent()) return mine === opened ? latest : null;
      // 1 つを開けなくても、ほかの保管庫は出す
      const settled = await Promise.all(found.map((household) => settle(mine, household)));
      if (!isCurrent()) return mine === opened ? latest : null;
      const over = endedNow(mine, ended, latest);
      const departed = departures(over);
      const changed = [...settled.flatMap(({ changed: keys }) => keys ?? []), ...over];
      if (changed.length > 0) await hold(mine, changed);
      if (mine !== opened) return null;
      // 端末に書いた後の読み直しでは、もう見つからない。次の読み直しに追い越されても、ここで伝える
      if (departed.length > 0) update({ departed: [...state.departed, ...departed] });
      if (!isCurrent()) return latest;
      const households = settled.map(({ household }) => household);
      update({
        list: {
          ...{ enabled, households, waiting: waitingIn(mine, households) },
          ...peopleToInvite(mine, listed),
          received: listed.received.map(({ householdId, expiresAt }) => ({
            ...{ household: householdId, expiresAt },
          })),
        },
        departed: state.departed.filter(({ id }) => !latest.has(id)),
      });
      void askEvents();
      return latest;
    } catch (error) {
      noteSession(error);
      if (isCurrent() && typeof state.list === 'string') update({ list: 'failed' });
      return null;
    }
  }

  /**
   * もう入っていないと、サーバーがはっきり答えた保管庫。一覧にないだけでは、消さない。
   * 申し込んで待っているものは、前に入っていたときの答えなので、数えない
   */
  const endedNow = (
    mine: Opened,
    ended: readonly EndedHousehold[],
    joined: ReadonlyMap<string, number>,
  ): readonly HouseholdKeys[] =>
    ended.flatMap(({ id, endedAt, reason }) => {
      const held = keysOf(mine, id);
      if (!held?.vault || held.ended || joined.has(id)) return [];
      return [{ ...held, ended: { at: endedAt, reason } }];
    });

  /** 人に伝えるもの。名前は、前に見ていたときのもの */
  function departures(over: readonly HouseholdKeys[]): readonly Departure[] {
    const { list } = state;
    const known = typeof list === 'object' ? list.households : [];
    return over.map(({ id, ended }) => ({
      id,
      name: known.find((household) => household.id === id)?.name ?? null,
      reason: ended?.reason ?? null,
    }));
  }

  const peopleToInvite = ({ keys }: Opened, { contacts }: Listed) => {
    const known = peopleIn(keys);
    return {
      people: [...(known?.people ?? [])]
        .sort((a, b) => b.confirmedAt - a.confirmedAt)
        .map(({ account, name, confirmedAt }) => ({ accountId: account, name, confirmedAt })),
      hasNewPeople: (contacts?.version ?? 0) !== (known?.version ?? 0),
    };
  };

  /** 認められるのを待っている数 */
  const waitingIn = ({ keys }: Opened, households: readonly Household[]): number =>
    keys.filter(
      ({ id, waitingUntil = 0 }) =>
        now() < waitingUntil && !households.some((joined) => joined.id === id),
    ).length;

  /** 見ている保管庫の知らせの、続きだけを聞く。聞けなければ、いま出しているもののままにする */
  async function askEvents(): Promise<void> {
    const mine = opened;
    const id = watched;
    const { list } = state;
    if (!mine || id === null || typeof list !== 'object') return;
    if (!list.households.some((household) => household.id === id)) return;
    const before = mine.events.get(id) ?? new Map<string, StoredEvent>();
    const since = Math.max(0, ...[...before.values()].map(({ createdAt }) => createdAt));
    try {
      const events = await asOpened(() => api.events(id, since));
      if (mine !== opened) return;
      // `since` の日時の分は、もう一度届く
      const found = new Map([...before, ...events.map((event) => [event.id, event] as const)]);
      mine.events.set(id, found);
      const notices = await toNotices(mine, id, [...found.values()]);
      if (mine === opened && watched === id) update({ notices: { household: id, found: notices } });
    } catch (error) {
      noteSession(error);
    }
  }

  function toNotices(
    mine: Opened,
    id: string,
    events: readonly StoredEvent[],
  ): Promise<readonly Notice[]> {
    const keys = keysOf(mine, id);
    const seenAt = keys?.seenAt ?? 0;
    const { list } = state;
    const known = typeof list === 'object' ? list.households : [];
    const members = known.find((household) => household.id === id)?.members ?? [];
    return Promise.all(
      [...events]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(async (event) => {
          const { kind, accountId, createdAt } = event;
          const opened = keys?.vault ? await openEvent(keys.vault, event) : UNKNOWN_EVENT;
          const { name, role, title, setting, allowed, agent } = opened;
          const isAgent = AGENT_WRITES.includes(kind);
          return {
            ...{ id: event.id, kind, role, title, setting, allowed },
            // エージェントが書いた知らせの `name` は、記録の名前
            name: isAgent
              ? (members.find((member) => member.accountId === accountId)?.name ?? null)
              : kind === 'taken-over'
                ? ownerName(keys, accountId)
                : name,
            agent: isAgent ? { name: agent, record: name } : null,
            isSelf: accountId === mine.accountId,
            createdAt,
            isNew: accountId !== mine.accountId && createdAt > seenAt,
          };
        }),
    );
  }

  /** 届いた鍵を開き、画面に出す形にする。`changed` は、端末に置き直す鍵 */
  async function settle(
    mine: Opened,
    found: StoredHousehold,
  ): Promise<{ readonly household: Household; readonly changed: HouseholdKeys | null }> {
    const before = keysOf(mine, found.id);
    let keys = before && withoutEnd(before);
    let status: KeyState = 'open';
    if (found.needsCheck) {
      status = checkState(mine, found, before);
    } else {
      try {
        const held = await openOnDevice(mine.accountId, found, keys);
        if (held) keys = held;
        else status = 'locked';
      } catch (error) {
        status = KEY_STATES[codeOf(error)] ?? 'unverified';
      }
    }
    const { household, seen } = await toHousehold(mine, found, keys, status);
    const seenKeys = withJoinedGuests(
      keys && seen !== keys.seen ? { ...keys, ...(seen && { seen }) } : keys,
      found,
    );
    const marked = seenKeys && withOwnerNames(seenKeys, household.members);
    return { household, changed: marked && marked !== before ? marked : null };
  }

  /** サーバーを前の時点に戻した後の様子。確かめ直しが済むまで、控えも鍵も送信待ちも、そのまま残す */
  function checkState(
    { accountId }: Opened,
    found: StoredHousehold,
    before: HouseholdKeys | undefined,
  ): KeyState {
    if (found.managerId !== accountId) return 'checking';
    if (!isMovedBack(found, before)) return 'went-back';
    return before?.vault && holdsVersion(before.vault, found.keyVersion) ? 'check' : 'locked';
  }

  /** 端末に置く。画面の状態にも、identity から戻ってくる */
  async function hold(mine: Opened, keys: readonly HouseholdKeys[]): Promise<void> {
    mine.keys = mergeKeys(mine.keys, keys);
    await keep(mine.accountId, keys);
  }

  /**
   * オーナーが確かめた人のアカウントの ID。オーナーの端末では、自分の控えと比べる。
   * @param roster 開けなければ null。だれも確かめていないのと同じに扱う
   * @returns 比べるものがなければ null
   */
  function confirmedIn(
    accountId: string,
    found: StoredHousehold,
    keys: HouseholdKeys,
    roster: OpenedRoster | null,
  ): ReadonlySet<string> | null {
    // 替わった後、新しいオーナーが作り直すまでは、自分の作った名簿
    if (found.managerId === accountId || authorOf(found, keys)?.account === accountId) {
      return keys.members ? new Set(keys.members) : null;
    }
    return new Set(roster?.members.map(({ account }) => account));
  }

  /** @returns `seen` は、開けた名前と名簿の版を足したもの */
  async function toHousehold(
    mine: Opened,
    found: StoredHousehold,
    keys: HouseholdKeys | undefined,
    status: KeyState,
  ): Promise<{ readonly household: Household; readonly seen: HouseholdKeys['seen'] }> {
    const { accountId } = mine;
    const opening: Record<string, number> = {};
    // 確かめ直しを待つ間は、名簿も控えも戻っている
    const current = status === 'open' && keys?.vault ? keys : null;
    const roster = current && (await openCurrentRoster(accountId, found, current));
    const confirmed = current && confirmedIn(accountId, found, current, roster);
    const successor = current && successorIn(accountId, found, roster);
    // ほかの端末が控えを書き直していたら、いないのは、新しく認めた人かもしれない
    const isBehind = found.managerId === accountId && keys?.seen?.notes !== found.notes.version;
    const people = peopleIn(mine.keys);
    const known = people?.people ?? [];
    const open = async (
      item: string,
      type: 'household' | 'household-member',
      id: string,
      stored: StoredName,
    ) => {
      // 前に見たものより古い名前を、いまのものとして出さない
      const seen = keys?.seen?.[item] ?? 0;
      const isOld = stored.version < seen && !(found.needsCheck && found.versionFloor > seen);
      if (!keys?.vault || isOld) return null;
      const name = await openName(keys.vault, type, id, stored);
      if (name !== null) opening[item] = stored.version;
      return name;
    };
    const name = await open('name', 'household', found.id, found.name);
    const members = await Promise.all(
      found.members.map(async (member) => ({
        accountId: member.accountId,
        name: await open(
          `member:${member.accountId}`,
          'household-member',
          member.accountId,
          member.name,
        ),
        role: member.accountId === found.managerId ? ('manager' as const) : member.role,
        isSelf: member.accountId === accountId,
        joinedAt: member.joinedAt,
        ...confirmedOf(member.accountId, people, keys),
        agentAllowed: member.agentAllowed,
        wasRemoved:
          found.needsCheck &&
          member.accountId !== accountId &&
          keys?.members?.includes(member.accountId) === false,
        confirmed:
          confirmed === null ||
          [accountId, found.managerId].includes(member.accountId) ||
          confirmed.has(member.accountId)
            ? ('yes' as const)
            : isBehind
              ? ('unknown' as const)
              : ('no' as const),
      })),
    );
    const nameOf = (id: string) => members.find((it) => it.accountId === id)?.name ?? null;
    const { handover } = found;
    const returned = status === 'owner-returned' ? returnedOwner(found, keys) : null;
    const left = await Promise.all(
      found.left.map(async ({ accountId: id, name }) => ({
        accountId: id,
        name: await open(`member:${id}`, 'household-member', id, name),
        confirmedName: confirmedOf(id, people, keys).confirmedName,
      })),
    );
    const isChecking = status === 'open' || status === 'check';
    const missing = isChecking ? missingFrom(accountId, found, keys) : [];
    return {
      household: {
        ...{ id: found.id, name, members, keys: status },
        role: members.find(({ isSelf }) => isSelf)?.role ?? 'view',
        invites: found.invites.map(({ id, role, expiresAt, request }) => ({
          ...{ id, role, expiresAt },
          requestedAt: request?.requestedAt ?? null,
        })),
        invited: found.directInvites.map(({ id, accountId: guest, role, expiresAt }) => ({
          ...{ id, accountId: guest, role, expiresAt },
          name: known.find(({ account }) => account === guest)?.name ?? null,
        })),
        left,
        missing: missing.map((id) => {
          const { confirmedName } = confirmedOf(id, people, keys);
          return { accountId: id, name: confirmedName, confirmedName };
        }),
        needsNewKey: found.needsNewKey,
        managerDetachedBy: found.managerDetachedBy,
        handover: handover && {
          ...{ id: handover.id, accountId: handover.accountId, expiresAt: handover.expiresAt },
          ...{ name: nameOf(handover.accountId), isAccepted: handover.acceptedAt !== null },
        },
        successor,
        offer: successor && offerIn(found, keys?.seenAt ?? 0, now()),
        takenOverBy: current && takenOverFrom(accountId, found, current),
        returned: returned && {
          accountId: returned.account,
          confirmedName: confirmedOf(returned.account, people, keys).confirmedName,
          // 名札は、まだ受け取っていない鍵で書き直してある
          name:
            nameOf(returned.account) ??
            keys?.ownerNames?.[returned.account] ??
            known.find(({ account }) => account === returned.account)?.name ??
            null,
        },
        paused: found.needsCheck || status === 'went-back' || status === 'owner-returned',
        ...{ agentAccess: found.agentAccess, agentPeople: found.agentPeople },
      },
      seen: newerSeen(keys?.seen, { ...opening, ...roster?.seen }),
    };
  }

  /** 送って、できたかどうかを決める。できたら true */
  async function send(current: Job, resending: boolean): Promise<boolean> {
    const { kind, household } = current;
    let problem: HouseholdErrorCode | null = null;
    try {
      await current.send();
    } catch (error) {
      noteSession(error);
      problem = codeOf(error);
    }
    // 待つ間に閉じた。できていたら、次に開いたときに出る
    if (job !== current) return false;
    if (problem === null) {
      if (opened && current.keys) opened.keys = mergeKeys(opened.keys, [current.keys]);
      dropJob();
      update({
        sending: null,
        problem: null,
        done: kind === 'invite' ? null : { kind, household, people: current.people ?? [] },
      });
      current.finished();
      return true;
    }
    if ((resending ? UNCERTAIN_AGAIN : UNCERTAIN).includes(problem)) {
      update({ sending: { kind, household, step: 'unknown', problem } });
    } else {
      dropJob();
      update({ sending: null, problem });
      // 断られた理由が、ほかの端末でしたことなら、いまの様子を見せる
      void refresh();
    }
    return false;
  }

  /** @returns できたら、端末に置く鍵。聞き直すのは、呼び出し側がほかのタブに順番を譲ってから */
  async function start(mine: Opened, next: Job): Promise<readonly HouseholdKeys[]> {
    // 用意する間に、ほかのタブがログアウトした。次に開いた人に、前の人の要求を見せない
    if (mine !== opened) {
      next.authKey.fill(0);
      return [];
    }
    dropJob();
    job = next;
    const { kind, household } = next;
    update({ sending: { kind, household, step: 'sending', problem: null } });
    return (await send(next, false)) && next.keys ? [next.keys] : [];
  }

  /** 招くか認めるときに使う、いまの保管庫の鍵。使い終わったら `vaultKey` を消す */
  async function openManaged(
    mine: Opened,
    own: OwnKeys,
    accountKey: AccountKey,
    household: string,
  ) {
    const find = async () => {
      const listed = await api.list();
      const found = listed.households.find(({ id }) => id === household);
      if (!found) throw new HouseholdError('not-found');
      if (found.managerId !== mine.accountId) throw new HouseholdError('not-allowed');
      return { listed, found };
    };
    let { listed, found } = await find();
    // 譲り受けてから、はじめて鍵を開いた。先に、控えと名簿を自分のものにする
    if (needsRewrap(found) && !found.needsCheck) {
      const { keys } = await openAll(mine.accountId, accountKey, mine.keys, mine.personal[0]);
      mine.keys = mergeKeys(mine.keys, keys);
      ({ listed, found } = await find());
    }
    const book = await openBook(own, mine.personal[0], listed.contacts);
    const made = await openWithOwnKeys(own, found, keysOf(mine, household));
    return { found, book, keys: { ...made, keys: withPeople(made.keys, book, now()) } };
  }

  /**
   * 鍵を開いて、確かめたときの名前か、一覧から消えた人がはじめて分かった。画面で見せたものと違うので、
   * 送らずに見てもらう。控えを持たない端末でも、名札の入れ替えに気づけるようにする
   * @param members 名前を見て選んだ人
   */
  function hasUnseen(
    mine: Opened,
    found: StoredHousehold,
    keys: HouseholdKeys,
    members: readonly string[],
  ): boolean {
    const { list } = state;
    const shown =
      typeof list === 'object' ? list.households.find(({ id }) => id === found.id) : undefined;
    const people = peopleIn(mergeKeys(mine.keys, [keys]));
    const present = found.members.flatMap(({ accountId }) =>
      members.includes(accountId) ? [accountId] : [],
    );
    return present.some((id) => {
      const { confirmedName } = confirmedOf(id, people, keys);
      const member = shown?.members.find(({ accountId }) => accountId === id);
      return (
        confirmedName !== null && ![member?.confirmedName, member?.name].includes(confirmedName)
      );
    });
  }

  /** 画面に出してある、もういない人。抜けた知らせのある人も入る */
  const shownGone = (household: string): readonly string[] => {
    const { list } = state;
    const shown =
      typeof list === 'object' ? list.households.find(({ id }) => id === household) : undefined;
    return shown ? [...shown.missing, ...shown.left].map(({ accountId }) => accountId) : [];
  };

  /** 画面に、いまの様子を出し直してもらう。受け取った側が鍵を置くと、聞き直す */
  function showAgain(keys: HouseholdKeys): readonly HouseholdKeys[] {
    update({ problem: 'household-changed' });
    return [keys];
  }

  /** 申し込めたか、もう認められていれば済み。認めた後の送り直しは、もう入っていると断られる */
  async function sendRequest(send: () => Promise<void>, householdId: string): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (codeOf(error) !== 'already-in-household') throw error;
      const { households } = await api.list();
      if (!households.some(({ id }) => id === householdId)) throw error;
    }
  }

  async function create(
    mine: Opened,
    accountKey: AccountKey,
    input: Extract<HouseholdChange, { kind: 'create' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { request, keys } = await newHousehold(own, input);
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'create', household: keys.id, authKey, keys },
      send: () => api.create(request, authKey),
      finished: () => {
        draft = EMPTY_DRAFT;
        void refresh();
      },
    });
  }

  async function invite(
    mine: Opened,
    accountKey: AccountKey,
    { household, role }: Extract<HouseholdChange, { kind: 'invite' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, keys: managed } = await openManaged(mine, own, accountKey, household);
    managed.vaultKey.fill(0);
    const { request, secret } = await newInvite(own, found, managed, role);
    const text = formatInviteSecret(secret);
    secret.fill(0);
    const authKey = await deriveAuthKey(accountKey);
    const { keys } = managed;
    await start(mine, {
      ...{ kind: 'invite', household, authKey, keys },
      send: () => api.invite(household, request, authKey),
      finished: () => {
        update({ invite: { household, secret: text } });
        void refresh();
      },
    });
    return [keys];
  }

  async function join(mine: Opened, accountKey: AccountKey, memberName: string) {
    const current = link;
    if (!current?.opened) throw new HouseholdError('not-found');
    const { invite, contents } = current.opened;
    // 開いた後に、ほかの端末で参加していることがある
    requireJoinable(mine, invite, contents);
    // 待つ間に閉じると、元の秘密は 0 で埋まる。それで暗号化したものを送らない
    const secret = current.secret.slice() as InviteSecret;
    const { request, keys } = await openOwnKeys(api, mine.accountId, accountKey)
      .then((own) => newRequest(own, { secret, invite, contents, memberName }))
      .finally(() => secret.fill(0));
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'join', household: keys.id, authKey, keys: withInviter(mine, invite, keys) },
      send: () => sendRequest(() => api.request(invite.id, request, authKey), invite.householdId),
      finished: () => {
        dropLink();
        draft = EMPTY_DRAFT;
        const { list } = state;
        update({
          joining: null,
          ...(typeof list === 'object' && {
            list: { ...list, waiting: waitingIn(mine, list.households) },
          }),
        });
        void refresh();
      },
    });
  }

  async function review(
    mine: Opened,
    accountKey: AccountKey,
    { household, inviteId }: Extract<HouseholdChange, { kind: 'review' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, book, keys: managed } = await openManaged(mine, own, accountKey, household);
    try {
      const asked = found.invites.find(({ id }) => id === inviteId);
      if (!asked?.request) throw new HouseholdError('not-found');
      const { requestedAt } = asked.request;
      const made = await newApproval(own, found, asked, asked.request, managed, {
        book,
        now: now(),
      });
      const authKey = await deriveAuthKey(accountKey);
      dropPrepared();
      if (made && mine === opened) {
        const { approval, noted: members } = made;
        const written = { ...withNotes(managed.keys, approval.notes.version), ...members };
        const noted = withRoster(found.term, approval.roster, written);
        const keys = withPeople(noted, made.book, now());
        prepared = { household, inviteId, approval, authKey, keys };
      } else {
        authKey.fill(0);
      }
      if (mine !== opened) return [];
      const { role } = asked;
      update({ review: { household, inviteId, role, requestedAt, name: made?.name ?? null } });
      return [managed.keys];
    } finally {
      managed.vaultKey.fill(0);
    }
  }

  /** 前に確かめた人を、名前で招く */
  async function inviteByName(
    mine: Opened,
    accountKey: AccountKey,
    { household, member, role }: Extract<HouseholdChange, { kind: 'invite-by-name' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, book, keys: managed } = await openManaged(mine, own, accountKey, household);
    try {
      if (!book) throw new HouseholdError('contact-missing');
      const chosen = { member, role, now: now() };
      const { request, name, noted } = await newDirectInvite(own, found, managed, book, chosen);
      const authKey = await deriveAuthKey(accountKey);
      const written = { ...withNotes(managed.keys, request.notes.version), ...noted };
      const keys = withRoster(found.term, request.roster, written);
      return await start(mine, {
        ...{ kind: 'invite-by-name', household, authKey, keys, people: [name] },
        send: () => api.inviteDirectly(household, request, authKey),
        finished: () => void refresh(),
      });
    } finally {
      managed.vaultKey.fill(0);
    }
  }

  /** 届いた名前の招待を開き、だれから何に招かれたかを見せる。まだ受けない */
  async function openReceived(mine: Opened, accountKey: AccountKey, household: string) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    // 参加した後にはじめて鍵を開いたのなら、招いた人は、ここで控えに入る
    const { keys } = await openAll(mine.accountId, accountKey, mine.keys, mine.personal[0]);
    const { received, contacts } = await api.list();
    const invite = received.find(({ householdId }) => householdId === household);
    if (!invite) throw new HouseholdError('not-found');
    const book = await openBook(own, mine.personal[0], contacts);
    if (!book) throw new HouseholdError('sender-unknown');
    const made = await openReceivedInvite(own, invite, book, now(), (manager) => {
      requireJoinable(mine, invite, { manager });
    });
    const authKey = await deriveAuthKey(accountKey);
    if (mine !== opened) {
      authKey.fill(0);
      return [];
    }
    dropPrepared();
    const joining = withInviter(mine, invite, made.keys);
    receivable = { ...made, keys: withPeople(joining, book, now()), authKey };
    const { contents } = made;
    const { role, members, expiresAt, agentAccess } = invite;
    update({
      received: {
        ...{ household, role, members, expiresAt, agentAccess },
        name: shownHouseholdName(contents.household) ?? null,
        manager: shownHouseholdName(contents.manager.name) ?? null,
      },
    });
    return keys;
  }

  /**
   * 参加したときに確かめたオーナーを、相手の控えに足す。前の代があれば、いまのオーナーは、譲る伝言で
   * 知った人なので足さない
   */
  async function rememberOwner(
    own: OwnKeys,
    book: ContactBook,
    found: StoredHousehold,
    { keys, notes }: Awaited<ReturnType<typeof openWithOwnKeys>>,
  ) {
    const [manager, ...later] = notes.managers;
    if (!manager || later.length > 0 || manager.account === own.accountId) return null;
    if (book.list.some(({ account }) => account === manager.account)) return null;
    const tag = found.members.find(({ accountId }) => accountId === manager.account);
    // 名札は、サーバーがほかの人のものと入れ替えているかもしれない。招待で見た名前があれば、そちらを使う。
    // 控えに名前を残さない前の版で参加した人だけは、名札に頼る
    const name =
      manager.name ??
      (tag && (await openName(keys.vault, 'household-member', manager.account, tag.name)));
    if (!name) return null;
    const { account, publicKey } = manager;
    return remember(own, book, { account, publicKey, name, confirmedAt: now() });
  }

  /**
   * 入っている保管庫のすべての鍵を開く。オーナーから届いたままの包みは、自分の鍵で包み直す。
   * 1 つを開けなくても、ほかは開く
   */
  async function openAll(
    accountId: string,
    accountKey: AccountKey,
    before: readonly HouseholdKeys[],
    /** 自分だけの保管庫の ID。分からなければ、相手の控えは開かない */
    personal: string | undefined,
  ): Promise<{
    readonly keys: readonly HouseholdKeys[];
    readonly problem: HouseholdErrorCode | null;
  }> {
    const { households, contacts } = await api.list();
    if (households.length === 0) return { keys: [], problem: null };
    const own = await openOwnKeys(api, accountId, accountKey);
    let book = await openBook(own, personal, contacts);
    const authKey = await deriveAuthKey(accountKey);
    const keys: HouseholdKeys[] = [];
    let problem: HouseholdErrorCode | null = null;
    try {
      for (const found of households) {
        // オーナーが人を確かめ直すまで、開けない
        if (found.needsCheck && found.managerId !== accountId) continue;
        try {
          const held = before.find(({ id }) => id === found.id);
          const made = await openWithOwnKeys(own, found, held);
          try {
            // 確かめ直すときは、鍵ごと替わる
            const isStale =
              !found.needsCheck && needsRewrap(found) && !isDisowned(found, made.keys);
            const added = isStale && book ? await rememberOwner(own, book, found, made) : null;
            const roster = isStale ? await firstRosterOf(own, found, made) : null;
            const request = isStale
              ? {
                  ...(await newRewrap(own, found, made)),
                  ...(added && { contacts: added.sealed }),
                  ...(roster && { roster }),
                }
              : null;
            // できなくても、届いた包みで開ける。次の機会に、また包み直す
            const isDone =
              request !== null &&
              (await api.rewrap(found.id, request, authKey).then(
                () => true,
                () => false,
              ));
            if (isDone && added) ({ book } = added);
            const written = isDone ? withNotes(made.keys, request.notes.version) : made.keys;
            keys.push(isDone && roster ? withRoster(found.term, roster, written) : written);
          } finally {
            made.vaultKey.fill(0);
          }
        } catch (error) {
          problem ??= codeOf(error);
        }
      }
    } finally {
      authKey.fill(0);
    }
    return { keys: keys.map((opened) => withPeople(opened, book, now())), problem };
  }

  /** 譲り受けたオーナーが、前のオーナーの名簿の代わりに作るもの。もう自分のものがあれば null */
  async function firstRosterOf(
    own: OwnKeys,
    found: StoredHousehold,
    { keys, notes }: Awaited<ReturnType<typeof openWithOwnKeys>>,
  ) {
    const { term } = found;
    if (found.managerId !== own.accountId || found.roster?.term === term) return null;
    const version = nextRosterVersion(found, keys, term);
    const others = presentMembers(found, notes.members ?? []);
    return newRoster(own, keys.vault, { term, version }, others);
  }

  /** 人を外すか、抜けた人か戻した時点があったので、鍵を入れ替える */
  async function rotate(
    mine: Opened,
    accountKey: AccountKey,
    { household, keep, remove }: Extract<HouseholdChange, { kind: 'rotate' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, book, keys: managed } = await openManaged(mine, own, accountKey, household);
    try {
      const gone = [
        ...missingFrom(mine.accountId, found, managed.keys),
        ...found.left.map(({ accountId }) => accountId),
      ];
      const isHidden = gone.some((id) => !shownGone(household).includes(id));
      if (isHidden || hasUnseen(mine, found, managed.keys, [...keep, ...remove])) {
        return showAgain(managed.keys);
      }
      const { request, keys } = await newRemoval(own, found, managed, book, { keep, remove });
      const authKey = await deriveAuthKey(accountKey);
      const names = await Promise.all(
        found.members
          .filter(({ accountId }) => remove.includes(accountId))
          .map(({ accountId, name }) =>
            openName(managed.keys.vault, 'household-member', accountId, name),
          ),
      );
      return await start(mine, {
        ...{ kind: 'rotate', household, authKey, keys, people: names },
        send: () => api.remove(household, request, authKey),
        finished: () => void refresh(),
      });
    } finally {
      managed.vaultKey.fill(0);
    }
  }

  /** 人を選んで、許す範囲を広げるときの、いまの保管庫。先に見てもらうことがあれば null */
  async function openChosen(
    mine: Opened,
    accountKey: AccountKey,
    household: string,
    member: string,
  ): Promise<
    | { readonly keys: HouseholdKeys; readonly writable: null }
    | { readonly keys: HouseholdKeys; readonly writable: Writable }
  > {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, keys: managed } = await openManaged(mine, own, accountKey, household);
    managed.vaultKey.fill(0);
    if (found.needsCheck) throw new HouseholdError('vault-key-changed');
    const { keys } = managed;
    if (hasUnseen(mine, found, keys, [member])) return { keys, writable: null };
    return { keys, writable: { found, vault: keys.vault } };
  }

  async function raise(
    mine: Opened,
    accountKey: AccountKey,
    { household, member }: Extract<HouseholdChange, { kind: 'raise' }>,
  ) {
    const { keys, writable } = await openChosen(mine, accountKey, household, member);
    if (!writable) return showAgain(keys);
    const event = await roleEvent(writable, member, 'edit');
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'raise', household, authKey, keys: null },
      send: () => api.changeRole(household, member, event, authKey),
      finished: () => void refresh(),
    });
  }

  async function allowAgents(
    mine: Opened,
    accountKey: AccountKey,
    { household, target }: Extract<HouseholdChange, { kind: 'allow-agents' }>,
  ) {
    const { keys, writable } =
      'member' in target
        ? await openChosen(mine, accountKey, household, target.member)
        : { keys: null, writable: await openWritable(mine, household) };
    if (!writable) return showAgain(keys);
    const event = await agentEvent(writable, target, true);
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'allow-agents', household, authKey, keys: null },
      send: () => api.setAgents(household, target, event, authKey),
      finished: () => void refresh(),
    });
  }

  async function disband(mine: Opened, accountKey: AccountKey, household: string) {
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'disband', household, authKey, keys: null },
      send: () => api.disband(household, authKey),
      finished: () => void refresh(),
    });
  }

  /** オーナーを譲り受ける頼みを、引き受ける。まだ替わらない */
  async function takeOver(
    mine: Opened,
    accountKey: AccountKey,
    { household, request }: Extract<HouseholdChange, { kind: 'take-over' }>,
  ) {
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'take-over', household, authKey, keys: null },
      send: () => api.acceptHandover(household, request, authKey),
      finished: () => void refresh(),
    });
  }

  /** 引き受けた人に、オーナーを替える。替わったことは、ほかの人と同じに、自分への伝言で受け取る */
  async function handOver(
    mine: Opened,
    accountKey: AccountKey,
    { household, member, request }: Extract<HouseholdChange, { kind: 'hand-over' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, book, keys: managed } = await openManaged(mine, own, accountKey, household);
    managed.vaultKey.fill(0);
    if (hasUnseen(mine, found, managed.keys, [member])) return showAgain(managed.keys);
    const { handover, name } = await newHandover(own, found, managed, book, { member, request });
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'hand-over', household, authKey, keys: managed.keys, people: [name] },
      send: () => api.completeHandover(household, handover, authKey),
      finished: () => void refresh(),
    });
  }

  /** オーナーが、あとを頼む人を選ぶか取り消す。まだ何も替わらない */
  async function choose(
    mine: Opened,
    accountKey: AccountKey,
    { household, member }: Extract<HouseholdChange, { kind: 'choose-successor' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, book, keys: managed } = await openManaged(mine, own, accountKey, household);
    managed.vaultKey.fill(0);
    if (found.needsCheck) throw new HouseholdError('vault-key-changed');
    if (member !== null && hasUnseen(mine, found, managed.keys, [member])) {
      return showAgain(managed.keys);
    }
    const { choice, name } = await newChoice(own, found, managed, book, member);
    const authKey = await deriveAuthKey(accountKey);
    const keys = withRoster(found.term, choice.roster, managed.keys);
    return start(mine, {
      ...{ kind: 'choose-successor', household, authKey, keys },
      people: member === null ? [] : [name],
      send: () => api.chooseSuccessor(household, choice, authKey),
      finished: () => void refresh(),
    });
  }

  /** あとを頼まれた人が、引き継ぎを申し出る。まだ何も替わらない */
  async function offerTakeover(mine: Opened, accountKey: AccountKey, household: string) {
    const { found, vault } = await openWritable(mine, household);
    const held = keysOf(mine, household);
    if (!held) throw new HouseholdError('vault-key-changed');
    await requireChosen({ accountId: mine.accountId, exchange: held.exchange }, found, held);
    const name = await ownName(mine.accountId, found, vault);
    const event = await newEvent(vault, { name: name ?? '' });
    const id = crypto.randomUUID();
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'offer-takeover', household, authKey, keys: null },
      send: () => api.requestTakeover(household, id, event, authKey),
      finished: () => void refresh(),
    });
  }

  /** あとを頼まれた人が、オーナーになる。続けて、控えと名簿も自分のものにする */
  async function completeTakeover(
    mine: Opened,
    accountKey: AccountKey,
    { household, request, people }: Extract<HouseholdChange, { kind: 'complete-takeover' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const found = (await api.list()).households.find(({ id }) => id === household);
    if (!found) throw new HouseholdError('not-found');
    if (found.needsCheck) throw new HouseholdError('vault-key-changed');
    const made = await openWithOwnKeys(own, found, keysOf(mine, household));
    made.vaultKey.fill(0);
    const takeover = await newTakeover(own, found, made.keys, { request, people });
    const authKey = await deriveAuthKey(accountKey);
    const done = await start(mine, {
      ...{ kind: 'complete-takeover', household, authKey, keys: made.keys },
      send: () => api.completeTakeover(household, takeover, authKey),
      finished: () => void refresh(),
    });
    if (done.length === 0 || mine !== opened) return done;
    // 替わったことは、もう確か。ここでできなければ、次に鍵を開いたときに続ける
    const after = await openAll(mine.accountId, accountKey, mine.keys, mine.personal[0]).catch(
      () => null,
    );
    return [...done, ...(after?.keys ?? [])];
  }

  /** いまの様子を聞き、その版の鍵を、端末にあるものから出す */
  async function openWritable(mine: Opened, household: string): Promise<Writable> {
    const found = (await api.list()).households.find(({ id }) => id === household);
    if (!found) throw new HouseholdError('not-found');
    const held = keysOf(mine, household)?.vault;
    const vault = held && !found.needsCheck ? vaultAt(held, found.keyVersion) : null;
    if (!held || !vault || held.keyVersion !== found.keyVersion) {
      throw new HouseholdError('vault-key-changed');
    }
    return { found, vault };
  }

  async function roleEvent({ found, vault }: Writable, member: string, role: MemberRole) {
    const target = found.members.find(({ accountId }) => accountId === member);
    if (!target) throw new HouseholdError('household-changed');
    const name = await openName(vault, 'household-member', member, target.name);
    return newEvent(vault, { name: name ?? '', role });
  }

  /** 名前の招待を終わらせる。もう消えていれば、することはない */
  async function endInvite(household: string, id: string, replaceKey: boolean): Promise<void> {
    try {
      await api.endDirectInvite(household, id, replaceKey);
    } catch (error) {
      if (codeOf(error) !== 'not-found') throw error;
      if (!replaceKey) return;
      // 応答だけが届かなかったのなら、印が付いている
      const found = (await api.list()).households.find((home) => home.id === household);
      if (!found?.needsNewKey) throw error;
    }
  }

  /** 鍵を開かずにできる操作。できたら null */
  async function act(work: (mine: Opened) => Promise<void>): Promise<HouseholdErrorCode | null> {
    const mine = opened;
    if (!mine) return 'trouble';
    let problem: HouseholdErrorCode | null = null;
    try {
      await asOpened(() => work(mine));
    } catch (error) {
      noteSession(error);
      problem = codeOf(error);
    }
    // 断られたか、応答だけが届かなかったかもしれない。いまの様子を見せる
    if (mine === opened) await refresh();
    return problem;
  }

  async function openShown(mine: Opened, accountKey: AccountKey) {
    const { keys, problem } = await openAll(
      mine.accountId,
      accountKey,
      mine.keys,
      mine.personal[0],
    );
    if (problem && mine === opened) update({ problem });
    return keys;
  }

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): HouseholdState => state,

    /** アカウントが開いたか、端末の鍵が変わった */
    open(
      accountId: string,
      keys: readonly HouseholdKeys[],
      /** 自分だけの保管庫の ID */
      personal: readonly string[],
    ): void {
      if (opened?.accountId === accountId) {
        const isChanged = markOf(opened.keys) !== markOf(keys);
        opened.keys = keys;
        opened.personal = personal;
        // ほかのタブか、鍵を開く操作で、新しい鍵が届いた
        if (isChanged && typeof state.list === 'object') void refresh();
        return;
      }
      close();
      opened = { accountId, keys, personal, events: new Map() };
    },

    /** アカウントが閉じた */
    close,

    /** 鍵が閉じ、開き直してもらっている。同じ人なら、結果の分からないものと、開いたリンクは失わない */
    suspend(accountId: string): void {
      if (!opened) return;
      if (opened.accountId !== accountId) {
        close();
        return;
      }
      dropPrepared();
      update({ review: null, received: null, invite: null });
    },

    refresh,
    receive,

    /** 保管庫の画面を出しているか。出している間だけ、その保管庫の知らせを聞く */
    watch(id: string | null): void {
      watched = id;
      if (state.notices && state.notices.household !== id) update({ notices: null });
      void askEvents();
    },

    /** アプリを開いたリンクの、`#` の後ろを受け取る。画面ができたら `arrive` で案内する */
    receiveFromUrl(text: string): void {
      if (!receive(text)) update({ joining: { step: 'failed', problem: 'not-an-invite' } });
      arrived = true;
    },
    /** ログインした後に、開いたリンクの画面へ案内するなら true。申し込むか、離れるまでは、ログインし直しても戻す */
    arrive(): boolean {
      const isNew = arrived || link !== null;
      arrived = false;
      return isNew;
    },
    /** 参加の画面から離れた */
    dropLink(): void {
      dropLink();
      if (state.joining) update({ joining: null });
    },
    openLink,

    draft: (): Draft => draft,
    /** 鍵を開いてもらう前に、入れたものを取っておく */
    prepare(input: Partial<Draft>): void {
      draft = { ...draft, ...input };
      update({ problem: null, done: null });
    },

    /** 鍵を開いてからする操作。結果は `state` に出し、例外にしない (identity の IdentityPorts) */
    async change(
      accountId: string,
      accountKey: AccountKey,
      change: HouseholdChange,
    ): Promise<readonly HouseholdKeys[]> {
      const mine = opened;
      if (mine?.accountId !== accountId || job) return [];
      update({ problem: null, done: null, invite: null, unverified: null });
      const work = () => {
        switch (change.kind) {
          case 'create':
            return create(mine, accountKey, change);
          case 'invite':
            return invite(mine, accountKey, change);
          case 'invite-by-name':
            return inviteByName(mine, accountKey, change);
          case 'open-invite':
            return openReceived(mine, accountKey, change.household);
          case 'join':
            return join(mine, accountKey, change.memberName);
          case 'review':
            return review(mine, accountKey, change);
          case 'rotate':
            return rotate(mine, accountKey, change);
          case 'raise':
            return raise(mine, accountKey, change);
          case 'allow-agents':
            return allowAgents(mine, accountKey, change);
          case 'disband':
            return disband(mine, accountKey, change.household);
          case 'take-over':
            return takeOver(mine, accountKey, change);
          case 'hand-over':
            return handOver(mine, accountKey, change);
          case 'choose-successor':
            return choose(mine, accountKey, change);
          case 'offer-takeover':
            return offerTakeover(mine, accountKey, change.household);
          case 'complete-takeover':
            return completeTakeover(mine, accountKey, change);
          case 'open':
            return openShown(mine, accountKey);
        }
      };
      try {
        const keys = await work();
        return mine === opened ? keys : [];
      } catch (error) {
        noteSession(error);
        // まだ何も送っていない
        if (mine === opened) {
          const members = error instanceof UnverifiedMembers ? error.members : null;
          update({
            problem: codeOf(error),
            unverified:
              members && 'household' in change ? { household: change.household, members } : null,
          });
          // ほかの端末で変わっていた。いまの様子を見せる
          void refresh();
        }
        return [];
      }
    },

    /** ほかの操作で鍵を開いたついでに、入っている保管庫の鍵も開く (identity の IdentityPorts) */
    async openAlong(
      accountId: string,
      accountKey: AccountKey,
      /** 自分だけの保管庫の ID。アカウントを開いている途中では、まだ `open` が届いていない */
      personal?: string,
    ): Promise<readonly HouseholdKeys[]> {
      const mine = opened?.accountId === accountId ? opened : null;
      const { list } = state;
      // 入っていないと分かっているなら、聞かない
      if (mine && typeof list === 'object' && list.households.length === 0) return [];
      try {
        const own = mine?.personal[0] ?? personal;
        return (await openAll(accountId, accountKey, mine?.keys ?? [], own)).keys;
      } catch {
        return [];
      }
    },

    /** エージェントに渡す、共有の保管庫の鍵。使い終わったら、受け取った側が消す */
    lendKeys: (
      accountId: string,
      accountKey: AccountKey,
      ids: readonly string[],
    ): Promise<readonly LentKey[]> =>
      lendKeys(api, accountId, accountKey, opened?.accountId === accountId ? opened.keys : [], ids),

    /** 結果が分からないものを、同じ内容で送り直す */
    async retry(): Promise<void> {
      const current = job;
      const mine = opened;
      const { sending } = state;
      if (!current || !mine || sending?.step !== 'unknown') return;
      update({ sending: { ...sending, step: 'sending' } });
      try {
        if (!(await asOpened(() => send(current, true)))) return;
      } catch (error) {
        noteSession(error);
        if (job === current) update({ sending: { ...sending, problem: codeOf(error) } });
        return;
      }
      if (current.keys) await keep(mine.accountId, [current.keys]);
    },
    /** 確かめないままやめる。できていたら、聞き直したときに出る */
    giveUp: (): void => {
      if (state.sending?.step !== 'unknown') return;
      dropJob();
      update({ sending: null, problem: null });
      void refresh();
    },

    /** 名前を見て、本人だと確かめた。用意した要求を送る */
    async approve(): Promise<void> {
      const ready = prepared;
      const mine = opened;
      if (!ready || !mine || job) return;
      prepared = null;
      const { household, inviteId, approval, authKey, keys } = ready;
      const next: Job = {
        ...{ kind: 'approve', household, authKey, keys },
        send: () => api.approve(household, inviteId, approval, authKey),
        finished: () => void refresh(),
      };
      update({ review: null, problem: null });
      try {
        const made = await asOpened(() => start(mine, next));
        if (made.length > 0) await keep(mine.accountId, made);
      } catch (error) {
        noteSession(error);
        // 送る前に断られた
        authKey.fill(0);
        if (mine === opened) update({ problem: codeOf(error) });
      }
    },

    /** 開いた名前の招待を受ける。オーナーがもう一度認めなくても入る */
    async accept(memberName: string): Promise<void> {
      const ready = receivable;
      const mine = opened;
      if (!ready || !mine || job) return;
      const { invite, authKey, keys } = ready;
      update({ problem: null });
      try {
        requireJoinable(mine, invite, ready);
        const acceptance = await newAcceptance(mine.accountId, ready, memberName);
        if (receivable !== ready) return;
        receivable = null;
        const { householdId: household } = invite;
        const next: Job = {
          ...{ kind: 'accept', household, authKey, keys },
          send: () => api.acceptInvite(household, invite.id, acceptance, authKey),
          finished: () => {
            draft = EMPTY_DRAFT;
            void refresh();
          },
        };
        update({ received: null });
        const made = await asOpened(() => start(mine, next));
        if (made.length > 0) await keep(mine.accountId, made);
      } catch (error) {
        noteSession(error);
        // 送る前に断られた
        authKey.fill(0);
        if (receivable === ready) receivable = null;
        if (mine === opened) update({ received: null, problem: codeOf(error) });
      }
    },

    /** 届いた名前の招待を断る。できたら null */
    decline: (household: string): Promise<HouseholdErrorCode | null> =>
      act(async () => {
        const invite = (await api.list()).received.find((it) => it.householdId === household);
        if (invite) await endInvite(household, invite.id, false);
        dropPrepared();
        update({ received: null });
      }),

    /**
     * 名前の招待を取り消す。できたら null
     * @param replaceKey 相手をまちがえたので、鍵も入れ替える
     */
    async uninvite(
      household: string,
      { id, accountId }: Pick<Invited, 'id' | 'accountId'>,
      replaceKey: boolean,
    ): Promise<HouseholdErrorCode | null> {
      const before = opened;
      const problem = await act(async () => {
        const refusal = await endInvite(household, id, replaceKey).then(
          () => null,
          (error: unknown) => ({ error }),
        );
        const found = (await api.list()).households.find((home) => home.id === household);
        // 名前の招待は、認めなくても入れる。取り消せたように見せない
        if (found?.members.some((member) => member.accountId === accountId)) {
          throw new HouseholdError('accepted-first');
        }
        if (refusal) throw refusal.error;
      });
      // 招待の画面は、もう出ない
      if (before === null || before !== opened) return problem;
      if (problem === 'accepted-first' || problem === 'not-found') update({ problem });
      const keys = keysOf(before, household);
      if (problem === null && keys?.members?.includes(accountId)) {
        // この人を混ぜられても、確かめた人として出さない
        const without = (ids: readonly string[]) => ids.filter((member) => member !== accountId);
        const { members, guests = [] } = keys;
        await hold(before, [{ ...keys, members: without(members), guests: without(guests) }]);
      }
      return problem;
    },

    /** 招待を取り消すか、申し込みを断る。できたら null */
    async cancel(household: string, inviteId: string): Promise<HouseholdErrorCode | null> {
      try {
        await asOpened(() => api.cancelInvite(household, inviteId));
      } catch (error) {
        noteSession(error);
        const problem = codeOf(error);
        // もう消えている
        if (problem !== 'not-found') return problem;
      }
      if (state.review?.inviteId === inviteId) {
        dropPrepared();
        update({ review: null });
      }
      await refresh();
      return null;
    },

    /** 抜ける。いまの鍵を開けなければ、知らせを残さずに抜ける。できたら null */
    quit: (household: string): Promise<HouseholdErrorCode | null> =>
      act(async (mine) => {
        const event = await openWritable(mine, household)
          .then(async ({ found, vault }) => {
            const self = found.members.find(({ accountId }) => accountId === mine.accountId);
            const name =
              self && (await openName(vault, 'household-member', mine.accountId, self.name));
            return newEvent(vault, { name: name ?? '' });
          })
          .catch((error: unknown) => {
            if (codeOf(error) === 'vault-key-changed') return null;
            throw error;
          });
        await api.leave(household, event);
      }),

    /** 「見るだけ」に下げる。できたら null */
    lower: (household: string, member: string): Promise<HouseholdErrorCode | null> =>
      act(async (mine) => {
        const event = await roleEvent(await openWritable(mine, household), member, 'view');
        await api.changeRole(household, member, event, null);
        update({ done: { kind: 'raise', household, people: [] } });
      }),

    /** エージェントに使わせるのを止める。すぐに使えなくなる。できたら null */
    stopAgents: (household: string, target: AgentTarget): Promise<HouseholdErrorCode | null> =>
      act(async (mine) => {
        const event = await agentEvent(await openWritable(mine, household), target, false);
        await api.setAgents(household, target, event, null);
      }),

    /** 保管庫の名前か、自分の名札を変える。できたら null */
    rename: (
      household: string,
      of: 'household' | 'household-member',
      name: string,
    ): Promise<HouseholdErrorCode | null> =>
      act(async (mine) => {
        const { found, vault } = await openWritable(mine, household);
        const { accountId } = mine;
        const self = found.members.find((member) => member.accountId === accountId);
        const before = of === 'household' ? found.name : self?.name;
        const version = nextVersion(found, before?.version ?? 0);
        const target = of === 'household' ? household : accountId;
        const content = await sealName(vault, of, target, version, name);
        const sealed = { keyVersion: found.keyVersion, version, content };
        await (of === 'household'
          ? api.rename(household, sealed)
          : api.renameSelf(household, sealed));
      }),

    /** オーナーを譲り受けてほしいと頼む。まだ何も替わらない。できたら null */
    askHandover: (household: string, member: string): Promise<HouseholdErrorCode | null> =>
      act(async () => {
        const id = crypto.randomUUID();
        try {
          await api.askHandover(household, id, member);
        } catch (error) {
          // 応答だけが届かなかったのなら、もう頼めている
          if (!UNCERTAIN.includes(codeOf(error))) throw error;
          const found = (await api.list()).households.find((home) => home.id === household);
          if (found?.handover?.id !== id) throw error;
        }
      }),

    /** 頼みを、オーナーが取り消すか、頼まれた人が断る。できたら null */
    async cancelHandover(household: string, request: string): Promise<HouseholdErrorCode | null> {
      const before = opened;
      const problem = await act(async () => {
        const { list } = state;
        const shown = typeof list === 'object' ? list.households : [];
        const owner = shown
          .find(({ id }) => id === household)
          ?.members.find(({ role }) => role === 'manager');
        try {
          await api.cancelHandover(household, request);
        } catch (error) {
          if (codeOf(error) !== 'not-found') throw error;
          // もう消えている。替わったために消えたのなら、取り消せたように見せない
          const found = (await api.list()).households.find((home) => home.id === household);
          if (found && found.managerId !== owner?.accountId)
            throw new HouseholdError('handed-over');
        }
      });
      // 頼みの画面は、もう出ない
      if (before === opened && problem === 'handed-over') update({ problem });
      return problem;
    },

    /**
     * サーバーを前の時点に戻したので、オーナーに戻った人を、本人に確かめた。その人の鍵を使い始める。できたら null
     * @param owner 画面で見せた人
     */
    async trustReturned(household: string, owner: string): Promise<HouseholdErrorCode | null> {
      const mine = opened;
      const trusted: HouseholdKeys[] = [];
      const problem = await act(async (current) => {
        const found = (await api.list()).households.find((home) => home.id === household);
        const held = keysOf(current, household);
        const returned = found && !found.needsCheck ? returnedOwner(found, held) : null;
        // 見せた後に、また替わっている
        if (!found || !held || !returned || returned.account !== owner) {
          throw new HouseholdError('household-changed');
        }
        trusted.push(withReturned(held, returned, found.versionFloor));
      });
      if (problem || !mine || mine !== opened) return problem;
      await hold(mine, trusted);
      await refresh();
      return null;
    },

    /** 外れたか、なくなったことの知らせを閉じる */
    dismissDeparted: (): void => {
      update({ departed: [] });
    },

    /** 見ている保管庫の知らせを見た */
    async markSeen(): Promise<void> {
      const mine = opened;
      const { notices } = state;
      const keys = mine && notices ? keysOf(mine, notices.household) : undefined;
      const latest = notices?.found[0]?.createdAt ?? 0;
      if (!mine || !keys?.vault || latest <= (keys.seenAt ?? 0)) return;
      await hold(mine, [{ ...keys, seenAt: latest }]);
    },

    /** 開いた申し込みと、作ったリンクの画面を閉じる。リンクは、もう出せない */
    dismiss(): void {
      dropPrepared();
      update({
        ...{ review: null, received: null, invite: null },
        ...{ problem: null, done: null, unverified: null },
      });
    },

    /** 保管庫の画面から離れた。開いたリンクと入力も捨てる。結果の分からないものだけは残す */
    leave(): void {
      dropPrepared();
      dropLink();
      draft = EMPTY_DRAFT;
      const { sending, list, notices, departed } = state;
      if (
        state.joining ??
        state.review ??
        state.received ??
        state.invite ??
        state.problem ??
        state.done
      ) {
        update({ ...CLOSED, list, sending, notices, departed });
      }
    },
  };
}

/** 端末の鍵が変わったかを見分ける印。見た日時と版だけの違いは数えない */
const markOf = (keys: readonly HouseholdKeys[]): string =>
  JSON.stringify(
    keys.map(({ id, vault, manager, ownerFloor, waitingUntil, ended, contacts, ...noted }) => [
      ...[id, vault?.keyVersion, waitingUntil, contacts?.version, contacts?.openedAt],
      ...[manager.term, ownerFloor],
      ...[ended !== undefined, noted.members, noted.memberNames, noted.guests],
    ]),
  );

/** また入っている。残っていた変更は、続きから送る */
function withoutEnd(keys: HouseholdKeys): HouseholdKeys {
  if (!keys.ended) return keys;
  const joined = { ...keys };
  delete joined.ended;
  return joined;
}

/** 名前で招いた人が入ったのを見た */
function withJoinedGuests(
  keys: HouseholdKeys | undefined,
  { members }: StoredHousehold,
): HouseholdKeys | undefined {
  const guests = keys?.guests?.filter((id) => !members.some(({ accountId }) => accountId === id));
  return keys && guests && guests.length !== keys.guests?.length ? { ...keys, guests } : keys;
}

/**
 * オーナーの控えにいるのに、抜けた知らせもなく、サーバーの見せる一覧にいない人。入ったはずの人が
 * 「招待中」に戻っていても数える。ほかの端末で招き直したのかもしれないので、控えが同じ版のときだけ。
 * `guests` のない、前の版の画面が置いた鍵では、招待中の人を見分けられないので数えない
 */
const missingFrom = (
  accountId: string,
  { managerId, members, directInvites, left, notes }: StoredHousehold,
  keys: HouseholdKeys | undefined,
): readonly string[] =>
  managerId === accountId
    ? (keys?.members ?? []).filter(
        (id) =>
          !keys?.guests?.includes(id) &&
          ![
            ...members,
            ...left,
            ...(keys?.guests && keys.seen?.notes === notes.version ? [] : directInvites),
          ].some((it) => it.accountId === id),
      )
    : [];

/**
 * オーナーだった自分が、オーナーのいない保管庫を開いた。サーバーを前の時点に戻したのなら、控えは古い。
 * 新しい版で書き直すと、オーナーに戻ったときに、外した人のいる控えを、いまのものとして使ってしまう
 */
const isDisowned = (
  { managerId, notes }: StoredHousehold,
  { manager, seen, exchange }: HouseholdKeys,
): boolean =>
  managerId === null && isSameKey(manager, exchange) && notes.version < (seen?.notes ?? 0);

/** 確かめたときの、オーナーか、オーナーだった人の名前。知らせの中身は、鍵を持つ人ならだれでも作れる */
const ownerName = (keys: HouseholdKeys | undefined, accountId: string): string | null =>
  keys ? (chainOf(keys).findLast(({ account }) => account === accountId)?.name ?? null) : null;

/** 自分のすぐ後に、譲ったのではなく、オーナーを引き継いだ人の名前 */
function takenOverFrom(
  accountId: string,
  { handoverMessages }: StoredHousehold,
  { manager, former = [] }: HouseholdKeys,
): string | null {
  const isTakeover = handoverMessages.some(
    ({ term, takeover }) => term === manager.term && takeover !== null,
  );
  return isTakeover && former.at(-1)?.account === accountId ? (manager.name ?? null) : null;
}

/** 控えを書き直した。前の控えを出し直されても、戻らない */
const withNotes = (keys: HouseholdKeys, notes: number): HouseholdKeys => ({
  ...keys,
  seen: { ...keys.seen, notes, [NOTES_TERM]: keys.manager.term },
});

const keysOf = ({ keys }: Opened, id: string): HouseholdKeys | undefined =>
  keys.find((held) => held.id === id);

function codeOf(error: unknown): HouseholdErrorCode {
  if (error instanceof HouseholdError) return error.code;
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return CODES.find((known) => known === code) ?? 'trouble';
}
