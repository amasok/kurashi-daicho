import {
  type AccountKey,
  type AuthKey,
  deriveAuthKey,
  deriveInviteLookup,
  formatInviteSecret,
  type HouseholdInvite,
  type InviteSecret,
  parseInviteSecret,
} from '@torisetsu/crypto';
import { type MemberRole, shownHouseholdName } from '@torisetsu/domain/household';
import type { HouseholdChange } from '../../identity/index.ts';
import {
  holdsVersion,
  type HouseholdKeys,
  mergeKeys,
  newerSeen,
  type OpenedVault,
} from '../../vault/index.ts';
import {
  isMovedBack,
  isSameManager,
  needsRewrap,
  newRewrap,
  nextVersion,
  openOnDevice,
  openOwnKeys,
  openWithOwnKeys,
  type OwnKeys,
  vaultAt,
} from './keys.ts';
import { newEvent, openEvent, openName, sealName } from './names.ts';
import {
  type Approval,
  type EndedHousehold,
  type FoundInvite,
  HouseholdError,
  type HouseholdErrorCode,
  type HouseholdPorts,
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
  CLOSED,
  type Departure,
  type Household,
  type HouseholdState,
  type JobKind,
  type KeyState,
  type Notice,
} from './state.ts';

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
};

/** 送った要求。結果が分かるまで捨てず、同じものを送り直す */
interface Job {
  readonly kind: JobKind;
  /** どの保管庫のことか */
  readonly household: string;
  readonly send: () => Promise<void>;
  readonly authKey: AuthKey;
  /** できたら、端末に置く鍵 */
  readonly keys: HouseholdKeys | null;
  /** 外す人の名前 */
  readonly removed?: readonly (string | null)[];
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
      const { members, expiresAt, requested, role } = invite;
      update({
        joining: {
          step: 'opened',
          household: shownHouseholdName(contents.household) ?? null,
          manager: shownHouseholdName(contents.manager.name) ?? null,
          ...{ role, members, expiresAt, requested },
        },
      });
    } catch (error) {
      noteSession(error);
      if (link === current) update({ joining: { step: 'failed', problem: codeOf(error) } });
    }
  }

  /** 招待の中身は、招いた人が好きに書ける。自分のものと取り違えるものは、申し込む前に止める */
  function requireJoinable(
    mine: Opened,
    { householdId }: FoundInvite,
    { manager }: HouseholdInvite,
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
    // 端末に残る鍵は、確かめたオーナーのもの。招待で、別の人に替えさせない
    if (held?.vault && !isSameManager(held.manager, manager)) {
      throw new HouseholdError('owner-changed');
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
      const { enabled, households: found, ended } = await asOpened(() => api.list());
      const latest = new Map(found.map(({ id, latestChange }) => [id, latestChange]));
      if (!isCurrent()) return mine === opened ? latest : null;
      // 1 つを開けなくても、ほかの保管庫は出す
      const settled = await Promise.all(found.map((household) => settle(mine, household)));
      if (!isCurrent()) return mine === opened ? latest : null;
      const over = endedNow(mine, ended, latest);
      const departed = departures(over);
      const changed = [...settled.flatMap(({ changed: keys }) => keys ?? []), ...over];
      if (changed.length > 0) await hold(mine, changed);
      if (!isCurrent()) return mine === opened ? latest : null;
      const households = settled.map(({ household }) => household);
      update({
        list: { enabled, households, waiting: waitingIn(mine, households) },
        departed: [...state.departed.filter(({ id }) => !latest.has(id)), ...departed],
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
    return Promise.all(
      [...events]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(async (event) => ({
          id: event.id,
          kind: event.kind,
          ...(keys?.vault
            ? await openEvent(keys.vault, event)
            : { name: null, role: null, title: null }),
          isSelf: event.accountId === mine.accountId,
          createdAt: event.createdAt,
          isNew: event.accountId !== mine.accountId && event.createdAt > seenAt,
        })),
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
    const marked = keys && seen !== keys.seen ? { ...keys, ...(seen && { seen }) } : keys;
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

  /** @returns `seen` は、開けた名前の版を足したもの */
  async function toHousehold(
    { accountId }: Opened,
    found: StoredHousehold,
    keys: HouseholdKeys | undefined,
    status: KeyState,
  ): Promise<{ readonly household: Household; readonly seen: HouseholdKeys['seen'] }> {
    const opening: Record<string, number> = {};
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
        wasRemoved:
          found.needsCheck &&
          member.accountId !== accountId &&
          keys?.members?.includes(member.accountId) === false,
      })),
    );
    const left = await Promise.all(
      found.left.map((member) =>
        open(`member:${member.accountId}`, 'household-member', member.accountId, member.name),
      ),
    );
    return {
      household: {
        ...{ id: found.id, name, members, keys: status },
        role: members.find(({ isSelf }) => isSelf)?.role ?? 'view',
        invites: found.invites.map(({ id, role, expiresAt, request }) => ({
          ...{ id, role, expiresAt },
          requestedAt: request?.requestedAt ?? null,
        })),
        left,
        needsNewKey: found.needsNewKey,
        managerDetachedBy: found.managerDetachedBy,
        paused: found.needsCheck || status === 'went-back',
      },
      seen: newerSeen(keys?.seen, opening),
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
        done: kind === 'invite' ? null : { kind, household, removed: current.removed ?? [] },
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
  async function openManaged(mine: Opened, own: OwnKeys, household: string) {
    const found = (await api.list()).households.find(({ id }) => id === household);
    if (!found) throw new HouseholdError('not-found');
    if (found.managerId !== mine.accountId) throw new HouseholdError('not-allowed');
    return { found, keys: await openWithOwnKeys(own, found, keysOf(mine, household)) };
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
    const { found, keys: managed } = await openManaged(mine, own, household);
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
      ...{ kind: 'join', household: keys.id, authKey, keys },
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
    const { found, keys: managed } = await openManaged(mine, own, household);
    try {
      const asked = found.invites.find(({ id }) => id === inviteId);
      if (!asked?.request) throw new HouseholdError('not-found');
      const { requestedAt } = asked.request;
      const made = await newApproval(own, found, asked, asked.request, managed);
      const authKey = await deriveAuthKey(accountKey);
      dropPrepared();
      if (made && mine === opened) {
        const { approval, members } = made;
        const keys = { ...withNotes(managed.keys, approval.notes.version), members };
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

  /**
   * 入っている保管庫のすべての鍵を開く。オーナーから届いたままの包みは、自分の鍵で包み直す。
   * 1 つを開けなくても、ほかは開く
   */
  async function openAll(
    accountId: string,
    accountKey: AccountKey,
    before: readonly HouseholdKeys[],
  ): Promise<{
    readonly keys: readonly HouseholdKeys[];
    readonly problem: HouseholdErrorCode | null;
  }> {
    const { households } = await api.list();
    if (households.length === 0) return { keys: [], problem: null };
    const own = await openOwnKeys(api, accountId, accountKey);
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
            const isStale = !found.needsCheck && needsRewrap(found);
            const request = isStale ? await newRewrap(own, found, made) : null;
            // できなくても、届いた包みで開ける。次の機会に、また包み直す
            const isDone =
              request !== null &&
              (await api.rewrap(found.id, request, authKey).then(
                () => true,
                () => false,
              ));
            keys.push(isDone ? withNotes(made.keys, request.notes.version) : made.keys);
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
    return { keys, problem };
  }

  /** 人を外すか、抜けた人か戻した時点があったので、鍵を入れ替える */
  async function rotate(
    mine: Opened,
    accountKey: AccountKey,
    { household, keep, remove }: Extract<HouseholdChange, { kind: 'rotate' }>,
  ) {
    const own = await openOwnKeys(api, mine.accountId, accountKey);
    const { found, keys: managed } = await openManaged(mine, own, household);
    try {
      const { request, keys } = await newRemoval(own, found, managed, { keep, remove });
      const authKey = await deriveAuthKey(accountKey);
      const names = await Promise.all(
        found.members
          .filter(({ accountId }) => remove.includes(accountId))
          .map(({ accountId, name }) =>
            openName(managed.keys.vault, 'household-member', accountId, name),
          ),
      );
      return await start(mine, {
        ...{ kind: 'rotate', household, authKey, keys, removed: names },
        send: () => api.remove(household, request, authKey),
        finished: () => void refresh(),
      });
    } finally {
      managed.vaultKey.fill(0);
    }
  }

  async function raise(
    mine: Opened,
    accountKey: AccountKey,
    { household, member }: Extract<HouseholdChange, { kind: 'raise' }>,
  ) {
    const writable = await openWritable(mine, household);
    const event = await roleEvent(writable, member, 'edit');
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'raise', household, authKey, keys: null },
      send: () => api.changeRole(household, member, event, authKey),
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
    const { keys, problem } = await openAll(mine.accountId, accountKey, mine.keys);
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
      update({ review: null, invite: null });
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
          case 'join':
            return join(mine, accountKey, change.memberName);
          case 'review':
            return review(mine, accountKey, change);
          case 'rotate':
            return rotate(mine, accountKey, change);
          case 'raise':
            return raise(mine, accountKey, change);
          case 'disband':
            return disband(mine, accountKey, change.household);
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
    async openAlong(accountId: string, accountKey: AccountKey): Promise<readonly HouseholdKeys[]> {
      const mine = opened?.accountId === accountId ? opened : null;
      const { list } = state;
      // 入っていないと分かっているなら、聞かない
      if (mine && typeof list === 'object' && list.households.length === 0) return [];
      try {
        return (await openAll(accountId, accountKey, mine?.keys ?? [])).keys;
      } catch {
        return [];
      }
    },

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
        update({ done: { kind: 'raise', household, removed: [] } });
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
      update({ review: null, invite: null, problem: null, done: null, unverified: null });
    },

    /** 保管庫の画面から離れた。開いたリンクと入力も捨てる。結果の分からないものだけは残す */
    leave(): void {
      dropPrepared();
      dropLink();
      draft = EMPTY_DRAFT;
      const { sending, list, notices, departed } = state;
      if (state.joining ?? state.review ?? state.invite ?? state.problem ?? state.done) {
        update({ ...CLOSED, list, sending, notices, departed });
      }
    },
  };
}

/** 端末の鍵が変わったかを見分ける印。見た日時と版だけの違いは数えない */
const markOf = (keys: readonly HouseholdKeys[]): string =>
  JSON.stringify(
    keys.map(({ id, vault, waitingUntil, ended }) => [
      ...[id, vault?.keyVersion, waitingUntil],
      ended !== undefined,
    ]),
  );

/** また入っている。残っていた変更は、続きから送る */
function withoutEnd(keys: HouseholdKeys): HouseholdKeys {
  if (!keys.ended) return keys;
  const joined = { ...keys };
  delete joined.ended;
  return joined;
}

/** 控えを書き直した。前の控えを出し直されても、戻らない */
const withNotes = (keys: HouseholdKeys, notes: number): HouseholdKeys => ({
  ...keys,
  seen: { ...keys.seen, notes },
});

const keysOf = ({ keys }: Opened, id: string): HouseholdKeys | undefined =>
  keys.find((held) => held.id === id);

function codeOf(error: unknown): HouseholdErrorCode {
  if (error instanceof HouseholdError) return error.code;
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return CODES.find((known) => known === code) ?? 'trouble';
}
