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
import { shownHouseholdName } from '@torisetsu/domain/household';
import type { HouseholdChange } from '../../identity/index.ts';
import type { HouseholdKeys } from '../../vault/index.ts';
import { openOnDevice, openWithAccountKey, rewrap } from './keys.ts';
import { openJoined, openName } from './names.ts';
import {
  type Approval,
  type FoundInvite,
  HouseholdError,
  type HouseholdErrorCode,
  type HouseholdPorts,
  type StoredEvent,
  type StoredHousehold,
} from './ports.ts';
import { newApproval, newHousehold, newInvite, newRequest, openFoundInvite } from './requests.ts';
import {
  CLOSED,
  type Household,
  type HouseholdState,
  type JobKind,
  type KeyState,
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

/** 送った要求。結果が分かるまで捨てず、同じものを送り直す */
interface Job {
  readonly kind: JobKind;
  readonly send: () => Promise<void>;
  readonly authKey: AuthKey;
  /** できたら、端末に置く鍵 */
  readonly keys: HouseholdKeys | null;
  readonly finished: () => void;
}

/** 申し込みを開いて、認める用意ができたもの */
interface Prepared {
  readonly inviteId: string;
  readonly approval: Approval;
  readonly authKey: AuthKey;
}

/** 受け取った招待のリンク。秘密はメモリだけに置く */
interface Link {
  readonly secret: InviteSecret;
  opened: { readonly invite: FoundInvite; readonly contents: HouseholdInvite } | null;
}

interface Opened {
  readonly accountId: string;
  keys: HouseholdKeys | null;
  /** 受け取った知らせ。続きだけを聞けるように取っておく */
  events: { readonly householdId: string; readonly found: ReadonlyMap<string, StoredEvent> } | null;
}

/** 入力の途中のもの。鍵を開く画面から戻ったときに、入れ直させない */
export interface Draft {
  readonly name: string;
  readonly memberName: string;
}

const EMPTY_DRAFT: Draft = { name: '', memberName: '' };

export type Households = ReturnType<typeof createHouseholds>;

/**
 * 家族と、作る・招く・参加する・認める流れ。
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
    if (!current || state.joining?.step === 'opening') return;
    update({ joining: { step: 'opening' } });
    try {
      const lookup = await deriveInviteLookup(current.secret);
      const invite = await asOpened(() => api.openInvite(lookup));
      const contents = await openFoundInvite(current.secret, invite).catch(() => {
        // すり替えられたか、壊れている。使えないものと同じに扱う
        throw new HouseholdError('not-found');
      });
      if (link !== current) return;
      current.opened = { invite, contents };
      const { members, expiresAt, requested } = invite;
      update({
        joining: {
          step: 'opened',
          household: shownHouseholdName(contents.household) ?? null,
          manager: shownHouseholdName(contents.manager.name) ?? null,
          ...{ members, expiresAt, requested },
        },
      });
    } catch (error) {
      noteSession(error);
      if (link === current) update({ joining: { step: 'failed', problem: codeOf(error) } });
    }
  }

  /** 家族の様子を聞き、届いた鍵を、聞かずに開けるなら開く */
  async function refresh(): Promise<void> {
    const mine = opened;
    if (!mine) return;
    refreshes += 1;
    const turn = refreshes;
    const isCurrent = () => mine === opened && turn === refreshes;
    try {
      const { enabled, household: found } = await asOpened(() => ask(mine));
      if (!isCurrent()) return;
      const { keys, status } = found
        ? await settleKeys(mine, found)
        : { keys: mine.keys, status: 'open' as const };
      const household = found && (await toHousehold(mine, found, keys, status));
      if (!isCurrent()) return;
      const waiting =
        !household && keys?.vault === null && keys.waitingUntil !== undefined
          ? now() < keys.waitingUntil
          : false;
      update({ list: { enabled, household, waiting } });
    } catch (error) {
      noteSession(error);
      if (isCurrent() && typeof state.list === 'string') update({ list: 'failed' });
    }
  }

  /** 前に受け取った知らせの、続きだけを聞く */
  async function ask(mine: Opened) {
    const events = mine.events;
    const since = Math.max(0, ...[...(events?.found.values() ?? [])].map((it) => it.createdAt));
    let answer = await api.get(since);
    const { household } = answer;
    if (household && events && since > 0 && household.id !== events.householdId) {
      answer = await api.get(0);
    }
    noteEvents(mine, answer.household);
    return answer;
  }

  function noteEvents(mine: Opened, household: StoredHousehold | null): void {
    if (!household) return;
    const before = mine.events?.householdId === household.id ? mine.events.found : [];
    // `since` の日時の分は、もう一度届く
    const found = new Map([...before, ...household.events.map((it) => [it.id, it] as const)]);
    mine.events = { householdId: household.id, found };
  }

  async function settleKeys(
    mine: Opened,
    found: StoredHousehold,
  ): Promise<{ readonly keys: HouseholdKeys | null; readonly status: KeyState }> {
    const before = mine.keys;
    const held = before?.id === found.id ? before : null;
    try {
      const keys = await openOnDevice(mine.accountId, found, before);
      if (!keys) return { keys: held, status: 'locked' };
      if (keys !== before) await hold(mine, keys);
      return { keys, status: 'open' };
    } catch (error) {
      const wentBack = codeOf(error) === 'key-went-back';
      return { keys: held, status: wentBack ? 'went-back' : 'unverified' };
    }
  }

  /** 端末に置く。画面の状態にも、identity から戻ってくる */
  async function hold(mine: Opened, keys: HouseholdKeys): Promise<void> {
    mine.keys = keys;
    await keep(mine.accountId, keys);
  }

  async function toHousehold(
    { accountId, events }: Opened,
    found: StoredHousehold,
    keys: HouseholdKeys | null,
    status: KeyState,
  ): Promise<Household> {
    const vault = keys?.id === found.id ? keys.vault : null;
    const seenAt = keys?.seenAt ?? 0;
    const notices = [...(events?.found.values() ?? [])].sort((a, b) => b.createdAt - a.createdAt);
    return {
      id: found.id,
      name: vault && (await openName(vault, 'household', found.id, found.name)),
      role: found.managerId === accountId ? 'manager' : 'member',
      keys: status,
      members: await Promise.all(
        found.members.map(async (member) => ({
          accountId: member.accountId,
          name: vault && (await openName(vault, 'household-member', member.accountId, member.name)),
          role: member.accountId === found.managerId ? ('manager' as const) : ('member' as const),
          isSelf: member.accountId === accountId,
        })),
      ),
      invites: found.invites.map(({ id, expiresAt, request }) => ({
        ...{ id, expiresAt },
        requestedAt: request?.requestedAt ?? null,
      })),
      notices: await Promise.all(
        notices.map(async (event) => ({
          id: event.id,
          name: vault && (await openJoined(vault, event)),
          createdAt: event.createdAt,
          isNew: event.accountId !== accountId && event.createdAt > seenAt,
        })),
      ),
    };
  }

  /** 送って、できたかどうかを決める。できたら true */
  async function send(current: Job, resending: boolean): Promise<boolean> {
    const { kind } = current;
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
      if (opened && current.keys) opened.keys = current.keys;
      dropJob();
      update({ sending: null, problem: null, done: kind === 'invite' ? null : kind });
      current.finished();
      return true;
    }
    if ((resending ? UNCERTAIN_AGAIN : UNCERTAIN).includes(problem)) {
      update({ sending: { kind, step: 'unknown', problem } });
    } else {
      dropJob();
      update({ sending: null, problem });
      // 断られた理由が、ほかの端末でしたことなら、いまの様子を見せる
      void refresh();
    }
    return false;
  }

  /** @returns できたら、端末に置く鍵。聞き直すのは、呼び出し側がほかのタブに順番を譲ってから */
  async function start(mine: Opened, next: Job): Promise<HouseholdKeys | null> {
    // 用意する間に、ほかのタブがログアウトした。次に開いた人に、前の人の要求を見せない
    if (mine !== opened) {
      next.authKey.fill(0);
      return null;
    }
    dropJob();
    job = next;
    update({ sending: { kind: next.kind, step: 'sending', problem: null } });
    return (await send(next, false)) ? next.keys : null;
  }

  /** 招いた人と、認める用意に使う、いまの家族の鍵。使い終わったら `vaultKey` を消す */
  async function openManaged(mine: Opened, accountKey: AccountKey) {
    const { household: found } = await api.get(0);
    if (!found) throw new HouseholdError('not-found');
    if (found.managerId !== mine.accountId) throw new HouseholdError('not-allowed');
    noteEvents(mine, found);
    const own = await openWithAccountKey(api, mine.accountId, accountKey, found, mine.keys);
    return { found, own };
  }

  /** 申し込めたか、もう認められていれば済み。認めた後の送り直しは、もう入っていると断られる */
  async function sendRequest(send: () => Promise<void>, householdId: string): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (codeOf(error) !== 'already-in-household') throw error;
      const { household } = await api.get(0);
      if (household?.id !== householdId) throw error;
    }
  }

  async function create(
    mine: Opened,
    accountKey: AccountKey,
    input: Draft,
  ): Promise<HouseholdKeys | null> {
    const { request, keys } = await newHousehold(api, mine.accountId, accountKey, input);
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'create', authKey, keys },
      send: () => api.create(request, authKey),
      finished: () => {
        draft = EMPTY_DRAFT;
        void refresh();
      },
    });
  }

  async function invite(mine: Opened, accountKey: AccountKey): Promise<HouseholdKeys | null> {
    const { found, own } = await openManaged(mine, accountKey);
    own.vaultKey.fill(0);
    const { request, secret } = await newInvite(mine.accountId, found, own);
    const text = formatInviteSecret(secret);
    secret.fill(0);
    const authKey = await deriveAuthKey(accountKey);
    const { keys } = own;
    await start(mine, {
      ...{ kind: 'invite', authKey, keys },
      send: () => api.invite(request, authKey),
      finished: () => {
        update({ invite: { secret: text } });
        void refresh();
      },
    });
    return keys;
  }

  async function join(
    mine: Opened,
    accountKey: AccountKey,
    memberName: string,
  ): Promise<HouseholdKeys | null> {
    const current = link;
    if (!current?.opened) throw new HouseholdError('not-found');
    const { invite, contents } = current.opened;
    // 待つ間に閉じると、元の秘密は 0 で埋まる。それで暗号化したものを送らない
    const secret = current.secret.slice() as InviteSecret;
    const { request, keys } = await newRequest(api, mine.accountId, accountKey, {
      ...{ secret, invite, contents, memberName },
    }).finally(() => secret.fill(0));
    const authKey = await deriveAuthKey(accountKey);
    return start(mine, {
      ...{ kind: 'join', authKey, keys },
      send: () => sendRequest(() => api.request(invite.id, request, authKey), invite.householdId),
      finished: () => {
        dropLink();
        draft = EMPTY_DRAFT;
        const { list } = state;
        update({
          joining: null,
          ...(typeof list === 'object' && { list: { ...list, waiting: true } }),
        });
        void refresh();
      },
    });
  }

  async function review(
    mine: Opened,
    accountKey: AccountKey,
    inviteId: string,
  ): Promise<HouseholdKeys | null> {
    const { found, own } = await openManaged(mine, accountKey);
    try {
      const asked = found.invites.find(({ id }) => id === inviteId);
      if (!asked?.request) throw new HouseholdError('not-found');
      const { requestedAt } = asked.request;
      const made = await newApproval(mine.accountId, found, asked, asked.request, own);
      const authKey = await deriveAuthKey(accountKey);
      dropPrepared();
      if (made && mine === opened) prepared = { inviteId, approval: made.approval, authKey };
      else authKey.fill(0);
      if (mine !== opened) return null;
      update({ review: { inviteId, requestedAt, name: made?.name ?? null } });
      return own.keys;
    } finally {
      own.vaultKey.fill(0);
    }
  }

  /** 鍵を開く。管理者から届いたままの包みは、自分の鍵で包み直す */
  async function openKeys(
    accountId: string,
    accountKey: AccountKey,
    before: HouseholdKeys | null,
  ): Promise<HouseholdKeys | null> {
    const { household: found } = await api.get(0);
    if (!found) return null;
    const { keys, vaultKey } = await openWithAccountKey(api, accountId, accountKey, found, before);
    try {
      if (found.keyWrap.kind === 'member') {
        // できなくても、届いた包みで開ける。次の機会に、また包み直す
        await rewrap(api, accountId, accountKey, vaultKey, found).catch(() => undefined);
      }
    } finally {
      vaultKey.fill(0);
    }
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
    open(accountId: string, keys: HouseholdKeys | null): void {
      if (opened?.accountId === accountId) {
        const isChanged = markOf(opened.keys) !== markOf(keys);
        opened.keys = keys;
        // ほかのタブか、鍵を開く操作で、新しい鍵が届いた
        if (isChanged && typeof state.list === 'object') void refresh();
        return;
      }
      close();
      opened = { accountId, keys, events: null };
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
    ): Promise<HouseholdKeys | null> {
      const mine = opened;
      if (mine?.accountId !== accountId || job) return null;
      update({ problem: null, done: null, invite: null });
      const work = () => {
        switch (change.kind) {
          case 'create':
            return create(mine, accountKey, change);
          case 'invite':
            return invite(mine, accountKey);
          case 'join':
            return join(mine, accountKey, change.memberName);
          case 'review':
            return review(mine, accountKey, change.inviteId);
          case 'open':
            return openKeys(accountId, accountKey, mine.keys);
        }
      };
      try {
        const keys = await work();
        return mine === opened ? keys : null;
      } catch (error) {
        noteSession(error);
        // まだ何も送っていない
        if (mine === opened) update({ problem: codeOf(error) });
        return null;
      }
    },

    /** ほかの操作で鍵を開いたついでに、家族の鍵も開く (identity の IdentityPorts) */
    async openAlong(accountId: string, accountKey: AccountKey): Promise<HouseholdKeys | null> {
      const mine = opened?.accountId === accountId ? opened : null;
      const { list } = state;
      // 入っていないと分かっているなら、聞かない
      if (mine && typeof list === 'object' && !list.household) return null;
      try {
        return await openKeys(accountId, accountKey, mine?.keys ?? null);
      } catch {
        return null;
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
      if (current.keys) await keep(mine.accountId, current.keys);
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
      const { inviteId, approval, authKey } = ready;
      const next: Job = {
        ...{ kind: 'approve', authKey, keys: null },
        send: () => api.approve(inviteId, approval, authKey),
        finished: () => void refresh(),
      };
      update({ review: null, problem: null });
      try {
        await asOpened(() => start(mine, next));
      } catch (error) {
        noteSession(error);
        // 送る前に断られた
        authKey.fill(0);
        if (mine === opened) update({ problem: codeOf(error) });
      }
    },

    /** 招待を取り消すか、申し込みを断る。できたら null */
    async cancel(inviteId: string): Promise<HouseholdErrorCode | null> {
      try {
        await asOpened(() => api.cancelInvite(inviteId));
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

    /** 知らせを見た */
    async markSeen(): Promise<void> {
      const mine = opened;
      const { list } = state;
      const notices = typeof list === 'object' ? list.household?.notices : undefined;
      const latest = notices?.[0]?.createdAt ?? 0;
      if (!mine?.keys?.vault || latest <= (mine.keys.seenAt ?? 0)) return;
      await hold(mine, { ...mine.keys, seenAt: latest });
    },

    /** 開いた申し込みと、作ったリンクの画面を閉じる。リンクは、もう出せない */
    dismiss(): void {
      dropPrepared();
      update({ review: null, invite: null, problem: null, done: null });
    },

    /** 家族の画面から離れた。開いたリンクと入力も捨てる。結果の分からないものだけは残す */
    leave(): void {
      dropPrepared();
      dropLink();
      draft = EMPTY_DRAFT;
      const { sending, list } = state;
      if (state.joining ?? state.review ?? state.invite ?? state.problem ?? state.done) {
        update({ ...CLOSED, list, sending });
      }
    },
  };
}

/** 端末の鍵が変わったかを見分ける印。見た日時だけの違いは数えない */
const markOf = (keys: HouseholdKeys | null): string =>
  JSON.stringify([keys?.id, keys?.vault?.keyVersion, keys?.waitingUntil]);

function codeOf(error: unknown): HouseholdErrorCode {
  if (error instanceof HouseholdError) return error.code;
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return CODES.find((known) => known === code) ?? 'trouble';
}
