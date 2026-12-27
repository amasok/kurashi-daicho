import {
  type CalendarDate,
  DELETED_LIFETIME,
  type Product,
  type ProductFile,
} from '@torisetsu/domain/library';
import type { OpenedVault } from '../../vault/index.ts';
import { type Chosen, createEditor, type ProductEditor, type SaveResult } from './editor.ts';
import { toEntry } from './entry.ts';
import { createDocuments, type NewDocument, type OpenedFile } from './documents.ts';
import { exportProducts, type ProductsFile, type UnsentGroup, unsentGroups } from './export.ts';
import {
  createFileShelf,
  createMemoryFiles,
  DEVICE_FILES_LIMIT,
  type FileShelf,
  type MemoryFiles,
} from './files.ts';
import { heldMark, written } from './held.ts';
import {
  type Choices,
  decide,
  enqueue,
  isPending,
  merge,
  refuse,
  rewrite,
  saveProblem,
  withDeletion,
  withDisposal,
  withoutPending,
} from './outbox.ts';
import {
  LibraryError,
  type LibraryErrorCode,
  type LibraryPorts,
  type ListOrder,
  type Usage,
} from './ports.ts';
import { receiveChanges, repair } from './receiver.ts';
import { openRecord, recordVault } from './records.ts';
import { sendPending } from './sender.ts';
import {
  type Change,
  createShelf,
  editable,
  EMPTY,
  openHeld,
  latestOf,
  type Shelf,
  type Shelved,
  type Shown,
} from './shelf.ts';
import {
  CLOSED,
  isDeleted,
  type LibraryState,
  type ProductEntry,
  type WriteProblem,
} from './state.ts';

/** 送れなかったときに、次に送り直すまでの間隔。続くほど長くする */
const RETRY_DELAYS = [5_000, 15_000, 60_000, 5 * 60_000] as const;
/** 1 日の上限に達したときの間隔 */
const DAILY_LIMIT_DELAY = 60 * 60_000;
/** 作りかけのファイルを、まだ使うかもしれないとみなす長さ */
const DRAFT_LIFETIME = 24 * 60 * 60_000;
/** 待てば送れるもの。ほかは、ログインや、次に受け取ったときに送る */
const RETRIED: readonly LibraryErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'daily-limit',
  'file-daily-limit',
  'uploads-paused',
  'trouble',
];
/** 何度試しても、しばらくは変わらないもの */
const LONG_WAITS: readonly LibraryErrorCode[] = [
  'daily-limit',
  'file-daily-limit',
  'uploads-paused',
];

const BLANK = { copy: null, unread: null, pending: null };

export interface LibraryAccount {
  readonly accountId: string;
  /** この端末を覚えている。覚えなければ、端末には何も置かない */
  readonly remembered: boolean;
  readonly vaults: readonly OpenedVault[];
}

/** メモリにだけあった送信待ち */
interface Carried {
  readonly vaultId: string;
  readonly shown: Shown;
  /** 端末にもあれば、その行の印 */
  readonly replaces: string | undefined;
}

/** 開いているアカウント。閉じたら、待っていた処理の結果はすべて捨てる */
interface Opened {
  readonly account: LibraryAccount;
  shelves: readonly Shelf[];
  /** 端末に置けないファイル */
  readonly memory: MemoryFiles;
  /** 端末にあるものを開き終わった */
  ready: Promise<void>;
  sending: Promise<void> | null;
  /** 送っている間に、もう一度頼まれた */
  sendAgain: boolean;
  failures: number;
  /**
   * 写真を送れなかった。時間がたつか、つながり直すか、本人が送り直すまで、写真を送らない。
   * ほかの保存や受け取りのたびに試すと、失敗の分も R2 の回数に数えられるため
   */
  heldFiles: { readonly problem: LibraryErrorCode; readonly until: number } | null;
  /** 写真を送れなかった製品の ID。古く失敗した順 */
  failedFiles: readonly string[];
  /** 覚えない端末で開いたときに、前から端末に残っていて引き継いだ送信待ち。製品の ID → 端末の行の印 */
  readonly adopted: Map<string, string>;
  /** 覚えない端末で開いていた間の送信待ち。同じ人が開き直したので、続きから送る */
  carried: readonly Carried[];
  cancelRetry: () => void;
}

export type Library = ReturnType<typeof createLibrary>;

/**
 * 製品の一覧と、端末の控えと、送信待ち。画面はこの状態を映すだけにする。
 *
 * - 登録や編集は、端末の送信待ちに置いてから送る。つながっていなくても、同じように使える
 * - 送信待ちを消すのは、サーバーに書けたときと、本人が捨てると決めたときだけ
 * - 中身はメモリにだけ置き、アカウントが閉じたら捨てる
 */
export function createLibrary(ports: LibraryPorts) {
  const { api, store, now } = ports;
  const listeners = new Set<() => void>();
  let state = CLOSED;
  let opened: Opened | null = null;
  let receiving: Promise<LibraryErrorCode | null> | null = null;
  let reloading: Promise<void> | null = null;
  let reloadAgain = false;
  const fileShelves = new WeakMap<Shelf, FileShelf>();
  const filesOf = (shelf: Shelf): FileShelf => {
    const files = fileShelves.get(shelf);
    if (!files) throw new LibraryError('trouble');
    return files;
  };

  const update = (change: Partial<LibraryState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  function show({ shelves }: Opened, change: Partial<LibraryState> = {}): void {
    const isComplete = (shelf: Shelf) => shelf.position()?.complete ?? false;
    const entries = shelves.flatMap((shelf) =>
      [...shelf.products().values()].flatMap((shown) => toEntry(shown, isComplete(shelf)) ?? []),
    );
    const products = shelves.flatMap((shelf) => [...shelf.products().values()]);
    update({
      ...change,
      entries,
      complete: shelves.length > 0 && shelves.every(isComplete),
      unread: products.filter(
        (shown) => shown.unread !== null || (shown.pending !== null && !latestOf(shown)),
      ).length,
      unsent: products.filter(isPending).length,
      kept: shelves.length > 0 && shelves.every((shelf) => shelf.kept()),
    });
  }

  function open(account: LibraryAccount): void {
    if (opened && sameAccount(opened.account, account)) return;
    const before = opened?.account.accountId === account.accountId ? opened : null;
    const carried = before ? carriedFrom(before) : [];
    close();
    const mine: Opened = {
      account,
      shelves: [],
      memory: before?.memory ?? createMemoryFiles(),
      ready: Promise.resolve(),
      sending: null,
      sendAgain: false,
      failures: 0,
      heldFiles: null,
      failedFiles: [],
      adopted: new Map(),
      carried,
      cancelRetry: () => undefined,
    };
    opened = mine;
    update({ ...CLOSED, status: 'opening' });
    mine.ready = openShelves(mine);
  }

  /** 覚えるかどうかや鍵が替わって開き直すときに、メモリにだけある変更を失わないようにする */
  const carriedFrom = ({ shelves, adopted, carried }: Opened): readonly Carried[] => [
    ...carried,
    ...shelves
      .filter((shelf) => !shelf.kept())
      .flatMap((shelf) =>
        [...shelf.products().values()].filter(isPending).map((shown) => ({
          ...{ vaultId: shelf.vault.id, shown },
          replaces: adopted.get(shown.id),
        })),
      ),
  ];

  /** ログアウトした、鍵を閉じた、など。中身をメモリから捨てる。端末の送信待ちは残る */
  function close(): void {
    if (!opened) return;
    opened.cancelRetry();
    opened = null;
    receiving = null;
    documents.clear();
    update(CLOSED);
  }

  /** 鍵がこの端末にある人のほかの控えを消す。鍵は、先に消えている。送信待ちは残す */
  async function tidy(): Promise<void> {
    await ports
      .withRemembered(async (accountIds) => {
        if (accountIds) await store.retain(accountIds);
      })
      // 消せなくても、鍵がないので開けない。次に起動したときに、また消す
      .catch(() => undefined);
  }

  /** @returns 端末に置けるなら true */
  async function prepareStore({ accountId, remembered, vaults }: LibraryAccount) {
    return ports.withRemembered(async (accountIds) => {
      if (accountIds) await store.retain(accountIds);
      if (!remembered || !accountIds?.includes(accountId)) return false;
      await store.admit(
        accountId,
        vaults.map(({ id }) => id),
      );
      return true;
    });
  }

  /** 端末にあるものを開く。前に開いたことがあれば、電波もほかのタブも待たずに見せる */
  async function openShelves(mine: Opened): Promise<void> {
    const { account } = mine;
    const failed = () => {
      if (mine === opened) update({ storageFailed: true });
    };
    const prepared = prepareStore(account).catch(() => {
      if (account.remembered) failed();
      return false;
    });
    const ordered = account.remembered
      ? store.order(account.accountId).catch(() => null)
      : Promise.resolve(null);
    const shelves = await Promise.all(
      account.vaults.map(async (vault) => {
        const shelf = createShelf(
          await recordVault(vault),
          account.remembered ? store : null,
          account.accountId,
          {
            changed: (stored) => {
              if (stored) ports.tabs.announce();
              if (mine !== opened || !mine.shelves.includes(shelf)) return;
              show(mine);
              void clearAdopted(mine).catch(() => undefined);
            },
            storageFailed: failed,
            filesChanged: mine.memory.change,
          },
        );
        const place = { accountId: account.accountId, vaultId: vault.id };
        fileShelves.set(
          shelf,
          createFileShelf(store, place, { memory: mine.memory, kept: shelf.kept, now }),
        );
        try {
          const found = (await shelf.reload()) || ((await prepared) && (await shelf.reload()));
          if (!found) shelf.useMemoryOnly();
          else if (account.remembered) await repair(shelf);
          else await adoptUnsent(mine, shelf);
        } catch {
          failed();
          shelf.useMemoryOnly();
        }
        await placeCarried(mine, shelf);
        return shelf;
      }),
    );
    const order = (await ordered) ?? state.order;
    if (mine !== opened) return;
    mine.shelves = shelves;
    mine.carried = [];
    show(mine, { status: 'open', order });
    if (account.remembered) {
      void store.sweepFiles(account.accountId, now() - DRAFT_LIFETIME).catch(() => undefined);
    }
  }

  /** 引き継いだ送信待ちを置く。端末に書けなければ、メモリに置く */
  async function placeCarried({ carried }: Opened, shelf: Shelf): Promise<void> {
    const left = carried.filter(({ vaultId }) => vaultId === shelf.vault.id);
    if (left.length === 0) return;
    const { vault } = shelf;
    const place = () =>
      shelf.change(
        left.map(({ shown }) => shown.id),
        async ({ products }) => ({
          put: await Promise.all(
            left.map(async ({ shown, replaces }) => {
              const { id, pending } = shown;
              const found = products.get(id) ?? { ...BLANK, id, contents: EMPTY };
              const waiting = found.pending?.revision;
              if (waiting === undefined || waiting === replaces || waiting === pending?.revision) {
                return openHeld(vault, { id, copy: found.copy, unread: found.unread, pending });
              }
              // ほかのタブでも同じ製品を変えていた。どちらも消さないように、別の製品として残す
              const latest = latestOf(shown);
              const fresh: Shown = { ...BLANK, id: crypto.randomUUID(), contents: EMPTY };
              const files = pending?.files ?? [];
              return latest ? rewrite(vault, fresh, latest.product, { files }) : found;
            }),
          ),
        }),
        { mustKeep: true },
      );
    const files = left.flatMap(({ shown }) => shown.pending?.files.map(({ id }) => id) ?? []);
    // 中身より先に、写真を端末に移す。途中で閉じても、送信待ちだけが残ることはない
    if (shelf.kept() && !(await filesOf(shelf).moveToDevice(files))) shelf.useMemoryOnly();
    if ((await place()) === 'done') return;
    shelf.useMemoryOnly();
    await place();
  }

  /** 前にこの端末を覚えていたときの送信待ちを、メモリに引き継いで続きから送る */
  async function adoptUnsent({ account, adopted }: Opened, shelf: Shelf): Promise<void> {
    const left = (await store.unsent()).filter(
      ({ accountId, vaultId }) => accountId === account.accountId && vaultId === shelf.vault.id,
    );
    await shelf.change('all', async () => ({
      put: await Promise.all(
        left.map(({ id, pending }) => openHeld(shelf.vault, { ...BLANK, id, pending })),
      ),
    }));
    for (const { id, pending } of left) adopted.set(id, pending.revision);
  }

  /** 引き継いだ分のうち、書けたか捨てたものを、端末からも消す */
  async function clearAdopted({ account, adopted, shelves }: Opened): Promise<void> {
    const isWaiting = (id: string) =>
      shelves.some((shelf) => (shelf.products().get(id)?.pending ?? null) !== null);
    const done = [...adopted].filter(([id]) => !isWaiting(id));
    if (done.length === 0) return;
    await store.discard(
      account.accountId,
      done.map(([, revision]) => revision),
    );
    for (const [id] of done) adopted.delete(id);
  }

  /** ほかのタブが、端末に置いたものを変えた。続けて届いたら、まとめて 1 度だけ読む */
  function reload(): Promise<void> {
    const mine = opened;
    if (!mine) return Promise.resolve();
    if (reloading) {
      reloadAgain = true;
      return reloading;
    }
    reloading = (async () => {
      await mine.ready;
      do {
        reloadAgain = false;
        // 読めなければ、いま見せているもののままにする
        for (const shelf of mine.shelves) await shelf.reload().catch(() => undefined);
      } while (reloadAgain as boolean);
    })().finally(() => {
      reloading = null;
      if (reloadAgain) void reload();
    });
    return reloading;
  }

  /**
   * サーバーから変更を受け取り、残っている変更を送り始める。受け取れなければ、その理由を返す
   * @param fresh いま受け取っている分には入っていないかもしれないので、終わってからもう一度受け取る
   * @param resend つながり直したか、本人が押した。送れなかった写真も、待たずに送る
   */
  const sync = ({ fresh = false, resend = false } = {}) => {
    if (resend) releaseFiles();
    return receive({ fresh, sends: true });
  };

  /** 送れなかった写真を、次に送るときに、また試す */
  function releaseFiles(): void {
    if (opened) opened.heldFiles = null;
  }

  /** @param sends 送れない理由があって間を空けている間は、false。受け取るたびに送り直して、繰り返さないため */
  function receive({ fresh, sends }: { fresh: boolean; sends: boolean }) {
    const mine = opened;
    if (!mine) return Promise.resolve(null);
    if (receiving && !fresh) return receiving;
    const next: Promise<LibraryErrorCode | null> = (receiving ?? mine.ready).then(async () => {
      if (mine !== opened) return null;
      update({ receiving: true });
      let problem: LibraryErrorCode | null = null;
      try {
        for (const shelf of mine.shelves) await receiveChanges(api, shelf, () => mine === opened);
      } catch (error) {
        problem = failed(error);
      }
      if (mine !== opened) return null;
      if (receiving === next) receiving = null;
      const unavailable = problem === 'closed' || (problem && state.status === 'unavailable');
      update({
        problem,
        receiving: receiving !== null,
        status: unavailable ? 'unavailable' : 'open',
      });
      if (!problem && sends) void send();
      return problem;
    });
    receiving = next;
    return next;
  }

  /** 送信待ちを送る。送れるものがなくなるか、止まるまで待つ */
  function send(): Promise<void> {
    const mine = opened;
    if (!mine) return Promise.resolve();
    if (mine.sending) {
      mine.sendAgain = true;
      return mine.sending;
    }
    mine.cancelRetry();
    mine.sending = (async () => {
      await mine.ready;
      do {
        mine.sendAgain = false;
        if (mine !== opened || !hasSendable(mine)) return;
        await ports.sendAlone(() => sendAll(mine));
      } while (mine.sendAgain as boolean);
    })()
      .catch(() => undefined)
      .finally(() => {
        mine.sending = null;
        if (mine.sendAgain) void send();
      });
    return mine.sending;
  }

  async function sendAll(mine: Opened): Promise<void> {
    let wrote = false;
    let problem: LibraryErrorCode | null = null;
    let filesProblem: LibraryErrorCode | null = null;
    let skipped = false;
    if (mine.heldFiles && now() >= mine.heldFiles.until) mine.heldFiles = null;
    const wasHeld = mine.heldFiles !== null;
    for (const shelf of mine.shelves) {
      // 順番を待つ間に、ほかのタブが送っているかもしれない
      await shelf.reload().catch(() => undefined);
      if (mine !== opened) return;
      const current = () => mine === opened;
      const sent = await sendPending(shelf, {
        api,
        now,
        current,
        receive: () => receiveChanges(api, shelf, current),
        files: filesOf(shelf),
        holdsFiles: mine.heldFiles !== null || filesProblem !== null,
        failedFiles: mine.failedFiles,
        progress: (progress) => {
          if (current()) update({ progress });
        },
        lost: (found) => {
          if (current()) update({ lost: [...state.lost, ...found] });
        },
      });
      wrote ||= sent.wrote;
      problem ??= sent.problem;
      filesProblem ??= sent.filesProblem;
      skipped ||= sent.skipped;
      const { failedAt } = sent;
      if (failedAt !== null) {
        mine.failedFiles = [...mine.failedFiles.filter((id) => id !== failedAt), failedAt];
      }
    }
    if (mine !== opened) return;
    if (filesProblem && RETRIED.includes(filesProblem)) {
      mine.heldFiles = { problem: filesProblem, until: now() + nextDelay(mine, filesProblem) };
      skipped = true;
    }
    const { heldFiles } = mine;
    const failure = problem ?? filesProblem;
    update({ sendProblem: failure ?? (skipped ? (heldFiles?.problem ?? null) : null) });
    if (failure === 'unauthenticated') ports.sessionLost();
    if (wrote) void store.trimFiles(DEVICE_FILES_LIMIT).catch(() => undefined);
    if (wrote && !failure && !skipped) mine.failures = 0;
    const recordDelay = problem && RETRIED.includes(problem) ? nextDelay(mine, problem) : null;
    if (failure) mine.failures += 1;
    if (recordDelay !== null) retryLater(mine, recordDelay);
    // 送っている間に、つながり直したか、本人が送り直した
    else if (skipped && wasHeld && !heldFiles) mine.sendAgain = true;
    else if (skipped && heldFiles) {
      // 端末の時計が戻っていても、いつまでも待たない
      const left = Math.min(heldFiles.until - now(), DAILY_LIMIT_DELAY);
      retryLater(mine, Math.max(0, left), () => {
        mine.heldFiles = null;
      });
    }
    // 変更の番号と、サーバーの時計での日時を受け取る
    if (wrote) void receive({ fresh: true, sends: !failure });
  }

  /** 次に送り直すまでの間隔。続くほど長くする */
  function nextDelay(mine: Opened, problem: LibraryErrorCode): number {
    if (LONG_WAITS.includes(problem)) return DAILY_LIMIT_DELAY;
    return RETRY_DELAYS[mine.failures] ?? RETRY_DELAYS[RETRY_DELAYS.length - 1] ?? 0;
  }

  function retryLater(mine: Opened, delay: number, before: () => void = () => undefined): void {
    mine.cancelRetry();
    mine.cancelRetry = ports.later(delay, () => {
      before();
      if (mine === opened) void send();
    });
  }

  /** 人が選ぶのを待っているもののほかに、送るものがある */
  const hasSendable = (mine: Opened): boolean =>
    mine.shelves.some((shelf) => [...shelf.products().values()].some(isPending)) &&
    state.entries.some(({ waiting }) => waiting?.step === 'send');

  function failed(error: unknown): LibraryErrorCode {
    const code = error instanceof LibraryError ? error.code : 'trouble';
    if (code === 'unauthenticated') ports.sessionLost();
    return code;
  }

  /** 書き始めた人が、いまも開いている。待つ間にアカウントが替わったら、ほかの人の保管庫に書かない */
  const openedBy = (accountId: string) => (opened?.account.accountId === accountId ? opened : null);

  /**
   * 1 つの製品を変えて、送り始める
   * @param decideChange 書かないときは、その理由を返す
   */
  async function write<Refusal>(
    accountId: string,
    id: string,
    decideChange: (
      shown: Shown | undefined,
      shelved: Shelved,
      shelf: Shelf,
    ) => Promise<Change | Refusal>,
    isChange: (result: Change | Refusal) => result is Change,
  ): Promise<Refusal | WriteProblem | null> {
    const mine = openedBy(accountId);
    await mine?.ready;
    const shelf = mine?.shelves.find((found) => found.products().has(id)) ?? mine?.shelves[0];
    if (!mine || !shelf || mine !== opened) return 'trouble';
    const refused: { reason: Refusal | null } = { reason: null };
    const outcome = await shelf.change(
      [id],
      async (shelved) => {
        refused.reason = null;
        const result = await decideChange(shelved.products.get(id), shelved, shelf);
        if (isChange(result)) return result;
        refused.reason = result;
        return null;
      },
      { mustKeep: true },
    );
    if (refused.reason !== null) return refused.reason;
    if (outcome !== 'done') return outcome === 'failed' ? 'not-kept' : 'trouble';
    // 待つ間に閉じた。メモリにだけ置いたものは、もう残っていない
    if (mine !== opened && !shelf.kept()) return 'trouble';
    if (shelf.kept()) ports.keepStorage();
    void send();
    return null;
  }

  /** 画面に出している製品を変える */
  function change(
    id: string,
    decideChange: (shown: Shown, shelved: Shelved, shelf: Shelf) => Promise<Change | WriteProblem>,
  ): Promise<WriteProblem | null> {
    const accountId = opened?.account.accountId ?? '';
    return write<WriteProblem>(
      accountId,
      id,
      (shown, shelved, shelf) =>
        shown ? decideChange(shown, shelved, shelf) : Promise.resolve('changed'),
      (result) => typeof result !== 'string',
    );
  }

  /** 重なりの画面などで決めたこと。見せた内容から変わっていたら、使わない */
  const settle = (
    id: string,
    seen: string,
    decideChange: (shown: Shown, shelved: Shelved, shelf: Shelf) => Promise<Change | WriteProblem>,
  ) =>
    change(id, (shown, shelved, shelf) =>
      heldMark(shown) === seen
        ? decideChange(shown, shelved, shelf)
        : Promise.resolve<WriteProblem>('changed'),
    );

  /**
   * 入力を、いま端末にある記録とまとめて、送信待ちに置く
   * @param start 編集を始めたときの内容
   */
  async function keepInput(
    accountId: string,
    id: string,
    start: Product | null,
    product: Product,
    chosen?: Chosen,
  ): Promise<SaveResult> {
    type Refusal = Exclude<SaveResult, { status: 'saved' }>;
    const fail = (problem: WriteProblem): Refusal => ({ status: 'failed', problem });
    const result = await write<Refusal>(
      accountId,
      id,
      async (found, _shelved, { vault }) => {
        const shown = found ?? { ...BLANK, id, contents: EMPTY };
        const latest = latestOf(shown);
        let next = product;
        if (shown.unread || (shown.pending && !latest) || latest?.status === 'newer') {
          return fail('locked');
        }
        const theirs = editable(latest);
        if (theirs) {
          const seen = heldMark(shown);
          const choices = chosen?.seen === seen ? chosen.choices : {};
          const merged = merge({ base: start, mine: product, theirs }, choices);
          if (merged.status === 'update-required') return fail('locked');
          if (merged.status === 'conflicted') {
            const { conflicts } = merged;
            return {
              status: 'overlapped',
              overlap: { origin: 'screen', conflicts, mine: product, theirs, seen },
            };
          }
          next = merged.product;
        } else if (start || shown.copy) return { status: 'gone' };
        const queued = await enqueue(vault, shown, next);
        const refused = saveProblem(queued, next, theirs);
        return refused ? fail(refused) : { put: [queued] };
      },
      (outcome): outcome is Change => !('status' in outcome),
    );
    if (result === null) return { status: 'saved', id };
    return typeof result === 'string' ? fail(result) : result;
  }

  const documents = createDocuments({
    api,
    store,
    now,
    change,
    shelfOf: (id) => {
      const shelf = opened?.shelves.find((found) => found.products().has(id));
      return shelf ? { shelf, files: filesOf(shelf) } : null;
    },
    failed,
    send,
    sync: () => sync({ fresh: true }),
  });

  ports.tabs.listen(() => void reload());

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): LibraryState => state,
    open,
    close,
    tidy,
    sync,

    /**
     * 受け取って、送れるものを送り終わるまで待つ
     * @returns すべて送れたら true。待つ間に閉じたか、別の人が開いたら false
     */
    async flush(): Promise<boolean> {
      const mine = opened;
      if (!(await sync({ fresh: true, resend: true }))) await send();
      return mine !== null && mine === opened && state.unsent === 0;
    },

    /** 製品の登録か編集を始める。その後の変更とは、保存するときにまとめる */
    edit(id?: string): ProductEditor {
      const accountId = opened?.account.accountId ?? '';
      const entry = state.entries.find((found) => found.id === id);
      const start = entry && !entry.locked ? (entry.product as Product) : null;
      return createEditor(
        { keep: (...args) => keepInput(accountId, ...args), now },
        id !== undefined && start ? { id, start } : null,
      );
    },

    photos: ports.photos,

    addDocument: (productId: string, document: NewDocument): Promise<WriteProblem | null> =>
      documents.add(productId, document),
    removeDocument: documents.remove,
    restoreDocument: documents.restore,
    purgeDocument: documents.purge,
    sendWithoutFiles: documents.sendWithout,
    openFile: (productId: string, file: ProductFile): Promise<OpenedFile> =>
      documents.open(productId, file),

    usage: (): Promise<Usage> => api.usage(),

    /** 外した書類の知らせを閉じる */
    dismissLost: (): void => {
      update({ lost: [] });
    },

    /** 一覧の並びを選ぶ。覚えた端末にだけ残す */
    arrange(order: ListOrder): void {
      if (!opened) return;
      const { accountId, remembered } = opened.account;
      update({ order });
      // 残せなくても、画面を閉じるまではこの並びで使える
      if (remembered) void store.keepOrder(accountId, order).catch(() => undefined);
    },

    /**
     * 手放した日を付けて、「手放したもの」に移す。ほかの項目は変えない
     * @param disposedOn null なら、一覧に戻す
     */
    dispose: (
      { id }: ProductEntry,
      disposedOn: CalendarDate | null,
    ): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, { vault }) => {
        const latest = editable(latestOf(shown));
        if (!latest || shown.unread) return 'locked';
        // 見ている間に、ほかで消していた
        if (latest.deletedAt !== undefined) return 'changed';
        const product = withDisposal(latest, disposedOn, now());
        const queued = await enqueue(vault, shown, product);
        return saveProblem(queued, product, latest) ?? { put: [queued] };
      }),

    /** 「消したもの」に移す。まだ送っていない編集は、混ぜずに捨てる */
    remove: ({ id }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, { position }, { vault }) => {
        const { pending, contents, copy, unread } = shown;
        const latest = editable(latestOf(shown));
        if (!latest || unread) return 'locked';
        if (latest.deletedAt !== undefined) return {};
        const current = editable(contents.copy);
        if (!pending) return { put: [await rewrite(vault, shown, withDeletion(latest, now()))] };
        if (pending.started) {
          // 送っている途中の分は、書けたものとして続ける
          const sent = editable(contents.mine) ?? latest;
          return { put: [await enqueue(vault, shown, withDeletion(sent, now()))] };
        }
        const { step } = decide(shown, position?.complete ?? false);
        if (pending.review || ['choose', 'gone', 'update-required'].includes(step)) {
          return 'undecided';
        }
        // まだ一度も送っていなければ、自分の内容しかない
        const product = withDeletion(copy && current ? current : latest, now());
        return { put: [await rewrite(vault, shown, product)] };
      }),

    restore: ({ id }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, { vault }) => {
        const latest = editable(latestOf(shown));
        if (!latest || shown.unread) return 'locked';
        return { put: [await enqueue(vault, shown, withDeletion(latest, null))] };
      }),

    /** 重なった所の、残すほうを決める */
    choose: (id: string, seen: string, choices: Choices): Promise<WriteProblem | null> =>
      settle(id, seen, async (shown, { position }, { vault }) => {
        const decision = decide(shown, position?.complete ?? false, choices);
        if (decision.step === 'settled') return { put: [withoutPending(shown)] };
        if (decision.step !== 'rewrite') return 'changed';
        const put = await rewrite(vault, shown, decision.product);
        // 写真が多すぎるときは、選んだ結果を残して、書類を消してもらう
        return put.pending?.refused === 'too-large' ? 'too-large' : { put: [put] };
      }),

    /** サーバーからなくなっていた製品を、登録し直す */
    registerAgain: (id: string, seen: string): Promise<WriteProblem | null> =>
      settle(id, seen, async (shown, _shelved, { vault }) => {
        const mine = editable(latestOf(shown));
        if (!mine) return 'locked';
        const product = withDeletion(mine, null);
        if (!shown.copy) return { put: [await rewrite(vault, shown, product)] };
        // 完全に消した製品と同じ ID では、登録し直せない
        const fresh: Shown = { ...BLANK, id: crypto.randomUUID(), contents: EMPTY };
        const files = shown.pending?.files ?? [];
        return { put: [withoutPending(shown), await rewrite(vault, fresh, product, { files })] };
      }),

    /** 本人が決めた。まだ送っていない変更を捨てる */
    discard: async (id: string, seen: string): Promise<WriteProblem | null> => {
      let files: readonly string[] = [];
      const problem = await settle(id, seen, (shown) => {
        files = shown.pending?.files.map((file) => file.id) ?? [];
        return Promise.resolve({ put: [withoutPending(shown)] });
      });
      if (!problem) documents.forget(files);
      return problem;
    },

    /** 脇に置いたものを、もう一度送ってみる */
    retry: (id: string, seen: string): Promise<WriteProblem | null> => {
      releaseFiles();
      return settle(id, seen, (shown) => Promise.resolve({ put: [refuse(shown, null)] }));
    },

    /** すぐに完全に消す。画面に出している版だけを消し、その後の変更は消さない */
    async purge(entry: ProductEntry): Promise<WriteProblem | null> {
      const mine = opened;
      const shelf = mine?.shelves.find((found) => found.products().has(entry.id));
      if (!mine || !shelf || !isDeleted(entry)) return 'trouble';
      if (entry.waiting) {
        // 消す印を、まだ送っていない
        await send();
        const { waiting } = state.entries.find(({ id }) => id === entry.id) ?? {};
        if (waiting) return waiting.step === 'send' ? 'unsent' : 'undecided';
        // 送った版は、人がまだ見ていない版ではない
        entry = state.entries.find(({ id }) => id === entry.id) ?? entry;
        if (!isDeleted(entry)) return 'changed';
      }
      // 見せていない変更があるときは、消さない
      if (entry.locked === 'unread') return 'locked';
      const { id, version, generation } = entry;
      try {
        await api.purge(shelf.vault.id, { id, generation, version });
      } catch (error) {
        const problem = failed(error);
        if (problem !== 'version-conflict' && problem !== 'generation-changed') return problem;
        return (await sync({ fresh: true })) ?? 'changed';
      }
      const purged = { id, version: version + 1, change: 0, changedAt: now(), record: null };
      await shelf.change([id], ({ position, products }) => {
        const shown = products.get(id);
        if (!shown || position?.generation !== generation) return Promise.resolve(null);
        const held = written(shown, generation, purged);
        const copy = held === shown ? shown.contents.copy : null;
        return Promise.resolve({ put: [{ ...held, contents: { ...shown.contents, copy } }] });
      });
      void sync({ fresh: true });
      return null;
    },

    /** いま画面に出している、まだ送っていない分。捨てるときに渡す */
    openedRevisions: (): readonly string[] =>
      opened
        ? [
            ...opened.shelves.flatMap((shelf) =>
              [...shelf.products().values()].flatMap(({ pending }) => pending?.revision ?? []),
            ),
            ...opened.adopted.values(),
          ]
        : [],

    /** この端末に残っている送信待ちを、人ごとに数える。鍵がなくても数えられる */
    async unsent(): Promise<readonly UnsentGroup[]> {
      return unsentGroups(await store.unsent());
    },

    /** 開いているアカウントの、まだ送っていない分を書き出す */
    exportOpened: (): ProductsFile => {
      const { shelves = [], adopted = new Map<string, string>() } = opened ?? {};
      const found = shelves.flatMap((shelf) =>
        [...shelf.products().values()].flatMap((shown) => {
          const { id, pending } = shown;
          if (!pending) return [];
          return {
            ...{ id, revision: pending.revision, files: pending.files.length },
            product: latestOf(shown)?.product ?? null,
          };
        }),
      );
      const file = exportProducts(found, now());
      // 前から端末にあった分も、写真が残っていれば、消すと失われる
      const withPhotos = new Set(found.flatMap(({ id, files }) => (files > 0 ? [id] : [])));
      const covered = [...adopted].flatMap(([id, revision]) =>
        withPhotos.has(id) ? [] : [revision],
      );
      return { ...file, revisions: [...file.revisions, ...covered] };
    },

    /** 残っている鍵で開いて、書き出す */
    async exportLeft(accountId: string, vaults: readonly OpenedVault[]): Promise<ProductsFile> {
      const keys = new Map(
        await Promise.all(
          vaults.map(async (vault) => [vault.id, await recordVault(vault)] as const),
        ),
      );
      const left = (await store.unsent()).filter((unsent) => unsent.accountId === accountId);
      const products = await Promise.all(
        left.map(async ({ id, vaultId, pending }) => {
          const vault = keys.get(vaultId);
          const sealed = pending.next ?? pending.mine;
          const opened = vault ? await openRecord(vault, id, sealed) : null;
          return {
            ...{ id, revision: pending.revision, files: pending.files.length },
            product: opened?.product ?? null,
          };
        }),
      );
      return exportProducts(products, now());
    },

    /** 本人が決めた。見せた送信待ちを、端末から消す */
    discardLeft: (accountId: string, revisions: readonly string[]): Promise<void> =>
      store.discard(accountId, revisions),
  };
}

/** 完全に消える日時。まだ分からなければ null */
export const purgedAt = ({ deletedAt }: ProductEntry): number | null =>
  deletedAt === null ? null : deletedAt + DELETED_LIFETIME;

/** 鍵が替わったときも、開き直す */
function sameAccount(a: LibraryAccount, b: LibraryAccount): boolean {
  const key = ({ accountId, remembered, vaults }: LibraryAccount) =>
    JSON.stringify([accountId, remembered, vaults.map(({ id, keyVersion }) => [id, keyVersion])]);
  return key(a) === key(b);
}
