import type { Bytes } from '@torisetsu/crypto';
import {
  dateInJapan,
  isKnownFormat,
  writtenDueSplits,
  accepts,
  type CalendarDate,
  carryTargets,
  DELETED_LIFETIME,
  type Disposal,
  documentsInUse,
  filesInUse,
  kindOf,
  markSeen,
  type NewerProduct,
  type Product,
  type ProductFile,
  sameContent,
  withAskedQuotes,
  withShownQuotes,
} from '@torisetsu/domain/library';
import { nextRound, readSignalSchedule } from '@torisetsu/domain/reminder';
import type { OpenedVault } from '../../vault/index.ts';
import { type Chosen, createEditor, type ProductEditor, type SaveResult } from './editor.ts';
import { isAsset } from './asset-input.ts';
import { conditionsOf, filterChoice, showing } from './asset-filter.ts';
import { createEntries } from './entries.ts';
import { toEntry } from './entry.ts';
import { createDocuments, type NewDocument, type OpenedFile } from './documents.ts';
import {
  documentFile,
  type ExportItem,
  type Exporting,
  exportProducts,
  type SavedFile,
  type UnsentGroup,
  unsentGroups,
  VAULT_NAMES,
  type VaultExport,
} from './export.ts';
import {
  createFileShelf,
  createMemoryFiles,
  DEVICE_FILES_LIMIT,
  type FileShelf,
  isViewable,
  type MemoryFiles,
} from './files.ts';
import { fetchWaiting, type FetchTry, hasWaiting } from './fetching.ts';
import { contentMark, heldMark, written } from './held.ts';
import {
  carryOver,
  type Destination,
  movedHow,
  type MovingPlace,
  sealMove,
  settleMove,
} from './moving.ts';
import { cutTargets } from './target-names.ts';
import { dropLeftover, keepUnsentOnly, leftoversOf, moveOut } from './leaving.ts';
import { manualKind } from './manuals.ts';
import { type CheckedPdf, checkPdf } from './pdf.ts';
import { fillPlaced, movedToOf } from './placing.ts';
import {
  type Choices,
  decide,
  enqueue,
  enqueueMoved,
  fileIdsOf,
  isPending,
  merge,
  refuse,
  rewrite,
  saveProblem,
  tidied,
  withDeletion,
  withDisposal,
  withoutPending,
} from './outbox.ts';
import {
  LibraryError,
  type LibraryErrorCode,
  type LibraryPorts,
  type MovedTo,
  type OnDevice,
  type SentReminder,
  type Preferences,
  type Usage,
  type VaultPlace,
} from './ports.ts';
import { openChoice, openProfile, sealChoice, sealProfile, type VaultProfile } from './profile.ts';
import { receiveChanges, repair } from './receiver.ts';
import { openRecord, recordVault } from './records.ts';
import { DAILY_RENEWALS, hasOldRecords, renewRecords } from './renewal.ts';
import { sendPending, type Sent } from './sender.ts';
import {
  type Change,
  createShelf,
  editable,
  EMPTY,
  hasUnread,
  openHeld,
  latestOf,
  type Shelf,
  type Shelved,
  type Shown,
} from './shelf.ts';
import { createShownPrices, isHiddenRecord, type Origin } from './shown-prices.ts';
import { type SiteImages, siteImagesFor } from './site-images.ts';
import { sitePictureKind } from './site-pictures.ts';
import {
  CLOSED,
  isDeleted,
  type LibraryState,
  type MovedHow,
  type MoveResult,
  type ProductEntry,
  type VaultAccess,
  type VaultChoice,
  type WriteProblem,
} from './state.ts';

/** 送れなかったときに、次に送り直すまでの間隔。続くほど長くする */
const RETRY_DELAYS = [5_000, 15_000, 60_000, 5 * 60_000] as const;
/** 「端末に置く」を選んだ書類を、また取りに行くまでの間隔 */
const PLACE_DELAY = 60_000;
/** 説明書や写真を取りに行けなかったときに、また試すまでの間隔。続くほど長くする */
const MANUAL_DELAYS = [60_000, 5 * 60_000, 60 * 60_000] as const;
/** 1 日の上限に達したときの間隔 */
const DAILY_LIMIT_DELAY = 60 * 60_000;
const DAY = 24 * 60 * 60_000;
/** 作りかけのファイルを、まだ使うかもしれないとみなす長さ */
const DRAFT_LIFETIME = DAY;
/** 待てば送れるもの。ほかは、ログインや、次に受け取ったときに送る */
const RETRIED: readonly LibraryErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'daily-limit',
  'file-daily-limit',
  'uploads-paused',
  'vault-key-changed',
  'trouble',
];
/** 何度試しても、しばらくは変わらないもの */
const LONG_WAITS: readonly LibraryErrorCode[] = [
  'daily-limit',
  'file-daily-limit',
  'uploads-paused',
];

/** 鍵か、できることか、入っているかどうかが変わったかもしれない */
const ACCESS_PROBLEMS: readonly LibraryErrorCode[] = ['closed', 'view-only', 'vault-key-changed'];

/** どの保管庫でも同じ理由で失敗する。ほかの理由なら、次の保管庫へ進む */
const SHARED: readonly LibraryErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'unauthenticated',
  'read-only',
];
/** 移せたかどうかが、受け取り直すまで分からない */
const MOVE_DOUBTS: readonly LibraryErrorCode[] = [
  'version-conflict',
  'generation-changed',
  'unreachable',
  'trouble',
];
/** 1 つの記録だけの理由。まとめて移すときは、次へ進む */
const MOVE_SKIPS: readonly WriteProblem[] = [
  'not-creator',
  'others-files',
  'changed',
  'undecided',
  'unsent',
  'locked',
  'unreadable',
  'target-not-arrived',
];
/** ファイルを送るときと取りに行くときに、どの保管庫でも同じになる上限 */
const FILE_LIMITS: readonly LibraryErrorCode[] = [
  'too-many-requests',
  'daily-limit',
  'file-daily-limit',
  'uploads-paused',
];

/** 説明書や写真を取りに行くときに、どの保管庫でも同じになる理由 */
const FETCH_LIMITS: readonly WriteProblem[] = [
  ...SHARED.filter((code) => code !== 'unreachable'),
  ...FILE_LIMITS,
  'file-storage-full',
];

/** 書き出す間に、短い間に何度も取りに行ったと断られたときに、待つ長さと回数 */
const EXPORT_WAIT = 30_000;
const EXPORT_TRIES = 5;
/** ほかのファイルを取りに行っても、同じ理由で失敗する */
const EXPORT_STOPS: readonly WriteProblem[] = [
  'unreachable',
  'too-many-requests',
  'file-daily-limit',
  'closed',
  'unauthenticated',
];

/** まだ聞けていない、共有の保管庫。できることは、断られるまで止めない */
const UNKNOWN_PROFILE: VaultProfile = { canChange: true, isOwned: false, name: null, people: [] };

const BLANK = { copy: null, unread: null, pending: null };

export interface LibraryAccount {
  readonly accountId: string;
  /** この端末を覚えている。覚えなければ、端末には何も置かない */
  readonly remembered: boolean;
  /** はじめのものが、自分だけの保管庫。新しい製品は、ここに入れる */
  readonly vaults: readonly OpenedVault[];
  /** もう入っていない保管庫。控えを消し、送っていない変更だけを、どうするか決めてもらうまで残す */
  readonly ended?: readonly OpenedVault[];
}

/** メモリにだけあった送信待ち */
interface Carried {
  readonly vaultId: string;
  readonly shown: Shown;
  /** 端末にもあれば、その行の印 */
  readonly replaces: readonly string[];
}

/** 続けて失敗しないように、間を空けている */
interface Hold<Problem> {
  readonly problem: Problem;
  /** この時刻まで、試さない */
  readonly until: number;
}

type PlaceProblem = NonNullable<LibraryState['placeProblem']>;

/** 1 つの保管庫の、送る様子。片方が失敗し続けても、もう片方を待たせない */
interface Lane {
  /** 続けて失敗した回数 */
  failures: number;
  /**
   * 写真を送れなかった。時間がたつか、つながり直すか、本人が送り直すまで、写真を送らない。
   * ほかの保存や受け取りのたびに試すと、失敗の分も R2 の回数に数えられるため
   */
  heldFiles: Hold<LibraryErrorCode> | null;
  /** 写真を送れなかった製品の ID。古く失敗した順 */
  failedFiles: readonly string[];
}

/** 1 つの保管庫を送った結果 */
interface Turn {
  readonly lane: Lane;
  /** 送る前から、写真を送らずに間を空けていた */
  readonly wasHeld: boolean;
  readonly sent: Sent;
}

/** すべての保管庫を受け取った結果 */
interface Reception {
  readonly problem: LibraryErrorCode | null;
  /** 受け取れなかった保管庫と、その理由 */
  readonly problems: ReadonlyMap<string, LibraryErrorCode>;
  /** 受け取れた保管庫があり、続けて送ったり取りに行ったりしてよい */
  readonly proceeds: boolean;
}

/** 開いているアカウント。閉じたら、待っていた処理の結果はすべて捨てる */
interface Opened {
  readonly account: LibraryAccount;
  shelves: readonly Shelf[];
  /** もう入っていない保管庫。送りも受け取りもしない */
  ended: readonly Shelf[];
  /** 端末に置けないファイル */
  readonly memory: MemoryFiles;
  /** 端末にあるものを開き終わった */
  ready: Promise<void>;
  /** 端末に、保管庫の置き場所を作り終わった */
  prepared: Promise<unknown>;
  sending: Promise<void> | null;
  /** 送っている間に、もう一度頼まれた */
  sendAgain: boolean;
  /** 保管庫の ID ごとの、送る様子 */
  readonly lanes: Map<string, Lane>;
  /** 保管庫の ID ごとの、最後に受け取れなかった理由 */
  readonly problems: Map<string, LibraryErrorCode>;
  /** 前の鍵の記録の書き直し。`spentOn` は、その日の分を使い切った日 */
  readonly renewing: { readonly skipped: Set<string>; readonly spentOn: Map<string, number> };
  /** 覚えない端末で開いたときに、前から端末に残っていて引き継いだ送信待ち。製品の ID → 端末の行の中身の印 */
  readonly adopted: Map<
    string,
    { readonly vaultId: string; readonly revisions: readonly string[] }
  >;
  /** 覚えない端末で開いていた間の送信待ち。同じ人が開き直したので、続きから送る */
  carried: readonly Carried[];
  /** 端末に置いてある、保管庫の名前や人。保管庫の ID ごとの JSON */
  readonly profiles: Map<string, string>;
  cancelRetry: () => void;
  /** 「端末に置く」を選んだ製品の書類を取りに行くこと */
  readonly placing: {
    running: Promise<void> | null;
    again: boolean;
    /** 保管庫の ID ごとの、取りに行かずに待っている理由 */
    readonly held: Map<string, Hold<PlaceProblem>>;
    readonly failures: Map<string, number>;
    cancelRetry: () => void;
  };
  /** エージェントが渡した URL の説明書と、公式サイトの写真を取ってくること */
  readonly manuals: {
    running: Promise<void> | null;
    again: boolean;
    /** 保管庫の ID ごとの、自分の側の理由で取りに行かずに待っていること。写真だけの理由なら null */
    readonly held: Map<string, Hold<WriteProblem | null>>;
    /** 保管庫の ID ごとの、自分の側の理由で、続けて止まった回数 */
    readonly failures: Map<string, number>;
    readonly tries: Map<string, FetchTry>;
    readonly closing: AbortController;
    cancelRetry: () => void;
  };
}

/** 受け取り終えた、1 つの保管庫 */
export interface Settled {
  readonly id: string;
  readonly generation: number;
  /** 受け取った、いちばん新しい変更の番号 */
  readonly change: number;
  readonly products: () => readonly {
    readonly id: string;
    readonly product: Product | NewerProduct;
  }[];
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
  let receiving: Promise<Reception | null> | null = null;
  /** いま受け取っている分が、どの保管庫も飛ばさない */
  let receivesAll = false;
  let reloading: Promise<void> | null = null;
  let reloadAgain = false;
  let access: ReadonlyMap<string, VaultAccess> = new Map();
  /** 最後に開いた人。`access` は、この人のもの */
  let accessOf: string | null = null;
  const canChange = ({ vault }: Shelf): boolean => access.get(vault.id)?.canChange ?? true;
  const isPaused = ({ vault }: Shelf): boolean => access.get(vault.id)?.paused ?? false;
  /** 受け取りと送りをしてよい保管庫 */
  const activeOf = ({ shelves }: Opened): readonly Shelf[] =>
    shelves.filter((shelf) => !isPaused(shelf));
  const fileShelves = new WeakMap<Shelf, FileShelf>();
  const pricesOf = createShownPrices();
  /** いま見せているものの、記録のままの中身。直すときの元にする */
  let stored: ReadonlyMap<string, Product | NewerProduct> = new Map();
  /** 移した先の記録の ID → 移す前の記録。前の版の画面は、見えている値段を写さずに移す */
  let movedFromIds: ReadonlyMap<string, readonly Origin[]> = new Map();
  /** 値段の記録を合わせて、その日が来た株式分割を当てて、画面に見せる形にする。返したものは、記録としては書かない */
  const withPrices = <T extends Product | NewerProduct>(shelf: Shelf, id: string, product: T): T =>
    pricesOf(product, [{ shelf, id }, ...(movedFromIds.get(id) ?? [])], dateInJapan(now()));
  const filesOf = (shelf: Shelf): FileShelf => {
    const files = fileShelves.get(shelf);
    if (!files) throw new LibraryError('trouble');
    return files;
  };

  const update = (change: Partial<LibraryState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  /** 画面に出す、いま開いている保管庫 */
  function choiceOf({ account }: Opened, { vault: { id } }: Shelf): VaultChoice {
    const isPersonal = id === account.vaults[0]?.id;
    const { name, people, ...can } = access.get(id) ?? UNKNOWN_PROFILE;
    return isPersonal
      ? { id, isPersonal, canChange: true, isOwned: true, name: null, people: [] }
      : { id, isPersonal, canChange: can.canChange, isOwned: can.isOwned, name, people };
  }

  const placeFor = (shelf: Shelf): MovingPlace => ({ shelf, files: filesOf(shelf) });

  const destinationOf = (mine: Opened, shelf: Shelf): Destination => ({
    ...{ shelf, canChange: canChange(shelf), paused: isPaused(shelf) },
    isPersonal: shelf.vault.id === mine.account.vaults[0]?.id,
  });

  /** 移されたものの、送っていない変更をどうするか */
  function movedFrom(
    mine: Opened,
    from: Shelf,
    shown: Shown,
    { vaultId, productId }: MovedTo,
  ): { readonly how: MovedHow; readonly vault: VaultChoice | null } {
    const to = mine.shelves.find(({ vault }) => vault.id === vaultId) ?? null;
    return {
      how: movedHow(
        ...([from, shown, to && destinationOf(mine, to), productId] as const),
        ...([access.has(vaultId), mine.shelves] as const),
      ),
      vault: to && choiceOf(mine, to),
    };
  }

  /** 移した記録の、いまの ID。続けて移していれば、最後の移した先 */
  function movedIdsOf({ shelves }: Opened): ReadonlyMap<string, string> {
    const found = new Map<string, string>();
    const next = ({ vaultId, productId }: MovedTo) =>
      shelves
        .find(({ vault }) => vault.id === vaultId)
        ?.products()
        .get(productId);
    for (const shown of shelves.flatMap((shelf) => [...shelf.products().values()])) {
      if (isPending(shown)) continue;
      const passed = new Set<Shown>([shown]);
      let to = movedToOf(shown);
      while (to) {
        const target = next(to);
        // おかしなサーバーが輪にしても、止まる
        if (!target || passed.has(target)) break;
        passed.add(target);
        if (latestOf(target)) found.set(shown.id, target.id);
        to = isPending(target) ? undefined : movedToOf(target);
      }
    }
    return found;
  }

  function show(mine: Opened, change: Partial<LibraryState> = {}): void {
    const { shelves } = mine;
    const movedIds = movedIdsOf(mine);
    const origins = new Map<string, Origin[]>();
    for (const [id, to] of movedIds) {
      const shelf = shelves.find((found) => found.products().has(id));
      if (shelf) origins.set(to, [...(origins.get(to) ?? []), { shelf, id }]);
    }
    movedFromIds = origins;
    const kept = new Map<string, Product | NewerProduct>();
    const isComplete = (shelf: Shelf) => shelf.position()?.complete ?? false;
    /** 開けたのに、画面に出す形にできなかったもの。読めない変更と同じに数えて、ほかは出す */
    const broken = new Set<Shown>();
    const entries = shelves.flatMap((shelf) =>
      [...shelf.products().values()].flatMap((shown) => {
        const { id } = shown;
        try {
          if (isHiddenRecord(shown)) return [];
          const entry = toEntry(
            ...([shown, isComplete(shelf), shelf.checkedAt(), canChange(shelf)] as const),
            (product) => {
              kept.set(id, product);
              return withPrices(shelf, id, product);
            },
            (to) => movedFrom(mine, shelf, shown, to),
          );
          return entry ? { ...entry, vaultId: shelf.vault.id } : [];
        } catch {
          // 例外には記録の中身が入りうるので、受け取らず、どこにも出さない
          broken.add(shown);
          kept.delete(id);
          return [];
        }
      }),
    );
    stored = kept;
    const products = shelves.flatMap((shelf) => [...shelf.products().values()]);
    const leftovers = mine.ended.flatMap(leftoversOf);
    update({
      ...change,
      entries,
      movedIds,
      complete: shelves.length > 0 && shelves.every(isComplete),
      unread: products.filter(
        (shown) =>
          broken.has(shown) || hasUnread(shown) || (shown.pending !== null && !latestOf(shown)),
      ).length,
      unsent: products.filter(isPending).length + unopenedOf(mine).length + leftovers.length,
      leftovers,
      vaults: shelves.map((shelf) => choiceOf(mine, shelf)),
      kept: shelves.length > 0 && shelves.every((shelf) => shelf.kept()),
    });
  }

  function open(account: LibraryAccount): void {
    if (opened && sameAccount(opened.account, account)) return;
    const before = opened?.account.accountId === account.accountId ? opened : null;
    const carried = before ? carriedFrom(before) : [];
    const { order, shownVault, lastVault, holders, assetFilter } = state;
    const { countsBenefits, stacksBenefits } = state;
    close();
    // 前の人に見えていた名前やできることを、次の人に使わない
    if (accessOf !== null && accessOf !== account.accountId) access = new Map();
    accessOf = account.accountId;
    const mine: Opened = {
      account,
      shelves: [],
      ended: [],
      memory: before?.memory ?? createMemoryFiles(),
      ...{ ready: Promise.resolve(), prepared: Promise.resolve() },
      sending: null,
      sendAgain: false,
      lanes: new Map(),
      problems: new Map(),
      renewing: before?.renewing ?? { skipped: new Set(), spentOn: new Map() },
      adopted: new Map(),
      carried,
      profiles: new Map(),
      cancelRetry: () => undefined,
      placing: {
        running: null,
        again: false,
        held: new Map(),
        failures: new Map(),
        cancelRetry: () => undefined,
      },
      manuals: {
        running: null,
        again: false,
        held: new Map(),
        failures: new Map(),
        // 鍵が替わって開き直しても、取得元に何度も頼まない
        tries: before?.manuals.tries ?? new Map<string, FetchTry>(),
        closing: new AbortController(),
        cancelRetry: () => undefined,
      },
    };
    opened = mine;
    update({
      ...CLOSED,
      status: 'opening',
      ...(before && {
        ...{ order, shownVault, lastVault, holders, assetFilter },
        ...{ countsBenefits, stacksBenefits },
      }),
    });
    mine.ready = openShelves(mine);
  }

  /** 覚えるかどうかや鍵が替わって開き直すときに、メモリにだけある変更を失わないようにする */
  const carriedFrom = ({ shelves, ended, adopted, carried }: Opened): readonly Carried[] => [
    ...carried,
    ...[...shelves, ...ended]
      .filter((shelf) => !shelf.kept())
      .flatMap((shelf) =>
        [...shelf.products().values()].filter(isPending).map((shown) => ({
          ...{ vaultId: shelf.vault.id, shown },
          replaces: adopted.get(shown.id)?.revisions ?? [],
        })),
      ),
  ];

  /** ログアウトした、鍵を閉じた、など。中身をメモリから捨てる。端末の送信待ちは残る */
  function close(): void {
    if (!opened) return;
    opened.cancelRetry();
    opened.placing.cancelRetry();
    opened.manuals.cancelRetry();
    opened.manuals.closing.abort();
    opened = null;
    receiving = null;
    documents.clear();
    update(CLOSED);
  }

  /** 画面で選んだものを替える。覚えた端末にだけ残す */
  function prefer(chosen: Partial<Preferences>): void {
    if (!opened) return;
    const { accountId, remembered } = opened.account;
    update(chosen);
    if (!remembered) return;
    const { holders, assetFilter, ...plain } = chosen;
    // 残せなくても、画面を閉じるまでは使える
    if (Object.keys(plain).length > 0) {
      void store.keepPreferences(accountId, plain).catch(() => undefined);
    }
    if (holders) void keepChoice(opened, 'holders', holders).catch(() => undefined);
    if (assetFilter) void keepChoice(opened, 'assetFilter', assetFilter).catch(() => undefined);
  }

  /** 「だれの分」としぼる条件を、暗号化して端末に残す */
  async function keepChoice<Name extends 'holders' | 'assetFilter'>(
    mine: Opened,
    name: Name,
    chosen: Preferences[Name],
  ): Promise<void> {
    const [shelf] = mine.shelves;
    if (!shelf) return;
    const sealed = await sealChoice(shelf.vault, name, chosen);
    // 待つ間に選び直していれば、そちらを残す
    if (state[name] !== chosen) return;
    await store.keepPreferences(mine.account.accountId, { [name]: sealed });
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
  async function prepareStore(mine: Opened) {
    const { accountId, remembered, vaults, ended = [] } = mine.account;
    return ports.withRemembered(async (accountIds) => {
      if (accountIds) await store.retain(accountIds);
      if (!remembered || !accountIds?.includes(accountId)) return false;
      // 開き直していれば、もう消した保管庫の置き場所を作ってしまう
      if (mine !== opened) return false;
      await store.admit(
        accountId,
        [...vaults, ...ended].map(({ id }) => id),
      );
      return true;
    });
  }

  /** 端末にあるものを開く。前に開いたことがあれば、電波もほかのタブも待たずに見せる */
  async function openShelves(mine: Opened): Promise<void> {
    const { account } = mine;
    const endedIds = new Set(account.ended?.map(({ id }) => id));
    const failed = () => {
      if (mine === opened) update({ storageFailed: true });
    };
    const prepared = prepareStore(mine).catch(() => {
      if (account.remembered) failed();
      return false;
    });
    mine.prepared = prepared;
    const remembered = account.remembered
      ? store.preferences(account.accountId).catch(() => null)
      : Promise.resolve(null);
    const found = await Promise.allSettled(
      [...account.vaults, ...(account.ended ?? [])].map(async (vault) => {
        const shelf = createShelf(
          await recordVault(vault),
          account.remembered ? store : null,
          account.accountId,
          {
            changed: (stored) => {
              if (stored) ports.tabs.announce();
              if (mine !== opened || ![...mine.shelves, ...mine.ended].includes(shelf)) return;
              show(mine);
              void refreshDevice(mine);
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
        const profile = account.remembered && (await heldProfile(shelf, place));
        if (profile) {
          mine.profiles.set(vault.id, JSON.stringify(profile));
          // 開いている間に聞けていれば、そちらが新しい
          if (mine === opened && !access.has(vault.id)) {
            access = new Map([...access, [vault.id, { ...profile, paused: false }]]);
          }
        }
        await placeCarried(mine, shelf);
        if (endedIds.has(vault.id)) await keepUnsentOnly(shelf);
        return shelf;
      }),
    );
    // 開けない保管庫があっても、ほかは使えるようにする
    const shelves = found.flatMap((each) => (each.status === 'fulfilled' ? [each.value] : []));
    const [failure] = found.filter((each) => each.status === 'rejected');
    if (failure && shelves.length === 0) throw failure.reason;
    const isEnded = ({ vault }: Shelf) => endedIds.has(vault.id);
    const { holders: people, assetFilter: conditions, ...plain } = (await remembered) ?? {};
    const keys = shelves.map(({ vault }) => vault);
    const holders = people && (await openChoice(keys, 'holders', people));
    const assetFilter = conditions && (await openChoice(keys, 'assetFilter', conditions));
    const chosen = { ...plain, ...(holders && { holders }), ...(assetFilter && { assetFilter }) };
    if (mine !== opened) return;
    mine.shelves = shelves.filter((shelf) => !isEnded(shelf));
    mine.ended = shelves.filter(isEnded);
    // 開けなかった保管庫の送信待ちは、次に開き直すまで持っておく
    mine.carried = unopenedOf(mine);
    show(mine, { status: 'open', ...chosen });
    void keepProfiles(mine);
    void refreshDevice(mine);
    void forgetEnded(mine);
    if (account.remembered) {
      void store.sweepFiles(account.accountId, now() - DRAFT_LIFETIME).catch(() => undefined);
    }
  }

  async function heldProfile({ vault }: Shelf, place: VaultPlace): Promise<VaultProfile | null> {
    try {
      const sealed = await store.profile(place);
      return sealed && (await openProfile(vault, sealed));
    } catch {
      return null;
    }
  }

  /** 名前と人とできることを、次につながっていないときのために、端末に置く */
  async function keepProfiles(mine: Opened): Promise<void> {
    for (const shelf of mine.shelves) {
      // 待つ間に別の人が開いたら、`access` はその人のもの
      if (mine !== opened) return;
      const { vault } = shelf;
      const found = access.get(vault.id);
      if (!found || !shelf.kept()) continue;
      const { canChange, isOwned, name, people } = found;
      const profile = { canChange, isOwned, name, people };
      const text = JSON.stringify(profile);
      if (mine.profiles.get(vault.id) === text) continue;
      mine.profiles.set(vault.id, text);
      try {
        const sealed = await sealProfile(vault, profile);
        // 待つ間に新しい様子を聞いていれば、そちらを置く
        if (mine.profiles.get(vault.id) !== text) continue;
        await store.keepProfile(placeOf(mine, shelf), sealed);
      } catch {
        // 置けなければ、次に聞いたときに、また置く
        if (mine.profiles.get(vault.id) === text) mine.profiles.delete(vault.id);
      }
    }
  }

  /** もう入っていない保管庫のうち、残った変更がなくなったものを、端末から消す */
  async function forgetEnded(mine: Opened): Promise<void> {
    const { accountId, remembered } = mine.account;
    // 先に消すと、後から空の置き場所ができて、消えずに残る
    await mine.prepared;
    const settled = mine.ended.filter((shelf) => leftoversOf(shelf).length === 0);
    const forgotten: string[] = [];
    for (const shelf of settled) {
      const isForgotten = await store.forgetVault(placeOf(mine, shelf)).catch(() => !remembered);
      if (isForgotten) forgotten.push(shelf.vault.id);
    }
    if (mine !== opened || forgotten.length === 0) return;
    mine.ended = mine.ended.filter(({ vault }) => !forgotten.includes(vault.id));
    ports.tabs.announce();
    ports.vaultsEnded(accountId, forgotten);
  }

  /** 開けなかった保管庫の、メモリにだけある送信待ち */
  const unopenedOf = ({ account, shelves, ended, carried }: Opened): readonly Carried[] =>
    carried.filter(
      ({ vaultId }) =>
        [...account.vaults, ...(account.ended ?? [])].some(({ id }) => id === vaultId) &&
        ![...shelves, ...ended].some(({ vault }) => vault.id === vaultId),
    );

  /** メモリにある送信待ち。開けなかった保管庫の分も入る */
  const waitingIn = (
    mine: Opened,
  ): readonly { readonly vaultId: string; readonly shown: Shown }[] => [
    ...[...mine.shelves, ...mine.ended].flatMap(({ products, vault }) =>
      [...products().values()].map((shown) => ({ vaultId: vault.id, shown })),
    ),
    ...unopenedOf(mine),
  ];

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
              if (
                !found.pending ||
                replaces.includes(contentMark(found.pending)) ||
                found.pending.revision === pending?.revision
              ) {
                // もう開いてある。いまの鍵だけでは開き直せないこともある
                const { base, mine, next } = shown.contents;
                const contents = { copy: found.contents.copy, base, mine, next };
                return { id, copy: found.copy, unread: found.unread, pending, contents };
              }
              // ほかのタブでも同じ製品を変えていた。どちらも消さないように、別の製品として残す
              const latest = latestOf(shown);
              const fresh: Shown = { ...BLANK, id: crypto.randomUUID(), contents: EMPTY };
              const files = pending?.files ?? [];
              if (!latest) return found;
              const own = editable(latest);
              const product = own
                ? withShownQuotes(own, withPrices(shelf, id, own))
                : latest.product;
              return rewrite(vault, fresh, product, { files });
            }),
          ),
        }),
        { mustKeep: true },
      );
    const files = left.flatMap(({ shown }) => shown.pending?.files.map(({ id }) => id) ?? []);
    // 中身より先に、写真を端末に移す。途中で閉じても、送信待ちだけが残ることはない
    if (shelf.kept() && !(await filesOf(shelf).moveToDevice(files, { unsent: true })))
      shelf.useMemoryOnly();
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
    for (const { id, pending } of left) {
      adopted.set(id, { vaultId: shelf.vault.id, revisions: [contentMark(pending)] });
    }
  }

  /** 引き継いだ分を、別の製品として置き直した。それを送り終わるまで、端末の行を残す */
  function readopt({ adopted }: Opened, id: string, to: Shelf, productId: string): void {
    const held = adopted.get(id);
    if (!held) return;
    const revisions = [...(adopted.get(productId)?.revisions ?? []), ...held.revisions];
    adopted.delete(id);
    adopted.set(productId, { vaultId: to.vault.id, revisions });
  }

  /** 引き継いだ分のうち、書けたか捨てたものを、端末からも消す */
  async function clearAdopted({ account, adopted, shelves, ended }: Opened): Promise<void> {
    // 開けなかった保管庫の分は、送れたかどうかが分からないので、残す
    const done = [...adopted].filter(([id, { vaultId }]) => {
      const shelf = [...shelves, ...ended].find(({ vault }) => vault.id === vaultId);
      return shelf && !shelf.products().get(id)?.pending;
    });
    if (done.length === 0) return;
    await store.discard(
      account.accountId,
      done.flatMap(([, { revisions }]) => revisions),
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
        for (const shelf of mine.ended) {
          // ほかのタブで決め終わって、置き場所ごと消えていた
          if (await shelf.reload().catch(() => true)) continue;
          mine.ended = mine.ended.filter((other) => other !== shelf);
          if (mine === opened) show(mine);
        }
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
   * @param latest サーバーに聞いた、保管庫の ID ごとの、いちばん新しい変更の番号。進んでいない保管庫は呼ばない
   */
  const sync = ({
    fresh = false,
    resend = false,
    latest = null,
  }: {
    fresh?: boolean;
    resend?: boolean;
    latest?: ReadonlyMap<string, number> | null;
  } = {}) => {
    if (resend) releaseFiles();
    return receive({ fresh, sends: true, latest }).then((received) => received?.problem ?? null);
  };

  /** 送れなかった写真と、取りに行けなかった書類を、次の機会に、また試す */
  function releaseFiles(): void {
    if (!opened) return;
    for (const lane of opened.lanes.values()) lane.heldFiles = null;
    opened.placing.held.clear();
    opened.manuals.held.clear();
  }

  const placeOf = ({ account }: Opened, { vault }: Shelf): VaultPlace => ({
    accountId: account.accountId,
    vaultId: vault.id,
  });

  /** この端末にあるファイルを数え直す。読めなければ、いま見せているもののままにする */
  async function refreshDevice(mine: Opened): Promise<void> {
    const found: OnDevice[] = [];
    try {
      for (const shelf of mine.shelves) {
        if (shelf.kept()) found.push(await store.onDevice(placeOf(mine, shelf)));
      }
    } catch {
      return;
    }
    if (mine !== opened) return;
    update({
      device: {
        placed: new Map(found.flatMap(({ placed }) => [...placed])),
        files: new Map(found.flatMap(({ files }) => [...files])),
      },
    });
  }

  /** いちばん早く終わるものまで待つ長さ。端末の時計が戻っていても、いつまでも待たない */
  const leftOf = ({ until }: Hold<unknown>): number =>
    Math.max(0, Math.min(until - now(), DAILY_LIMIT_DELAY));

  /** 間を空けていない保管庫がある */
  const canTry = (
    mine: Opened,
    { held }: { readonly held: ReadonlyMap<string, Hold<unknown>> },
  ): boolean => activeOf(mine).some(({ vault }) => now() >= (held.get(vault.id)?.until ?? 0));

  /** 「端末に置く」を選んだ製品の書類を取りに行く。つながっているときに呼ぶ */
  function fill(): void {
    const mine = opened;
    if (!mine) return;
    const { placing } = mine;
    if (placing.running) {
      placing.again = true;
      return;
    }
    if (!canTry(mine, placing)) return;
    placing.cancelRetry();
    placing.running = (async () => {
      do {
        placing.again = false;
        await fillAll(mine).catch(() => undefined);
      } while ((placing.again as boolean) && canTry(mine, placing));
      // 間を空けると、その間に頼まれた分を落とす
      placing.running = null;
    })();
  }

  async function fillAll(mine: Opened): Promise<void> {
    const { placing } = mine;
    const current = () => mine === opened;
    const found: LibraryState['placeProblem'][] = [];
    let broken = false;
    await followPlaced(mine).catch(() => undefined);
    for (const shelf of activeOf(mine)) {
      if (!shelf.kept()) continue;
      const held = placing.held.get(shelf.vault.id);
      if (held && now() < held.until) {
        found.push(held.problem);
        continue;
      }
      placing.held.delete(shelf.vault.id);
      let problem: LibraryState['placeProblem'];
      try {
        problem = await fillShelf(mine, shelf);
      } catch {
        broken = true;
        continue;
      }
      if (!current()) return;
      found.push(problem);
      // もう取りに行かないものがあっても、後から足された書類は取りに行く
      if (!problem || problem === 'given-up') continue;
      const isShared = problem !== 'not-kept' && [...SHARED, ...FILE_LIMITS].includes(problem);
      const until = now() + placeDelay(problem);
      for (const { vault } of isShared && problem !== 'unreachable' ? mine.shelves : [shelf]) {
        placing.held.set(vault.id, { problem, until });
      }
    }
    if (!current()) return;
    const waits = [...placing.held].filter(([, { until }]) => Number.isFinite(until));
    if (waits.length > 0) {
      const delay = Math.min(...waits.map(([, held]) => leftOf(held)));
      const due = waits.filter(([, held]) => leftOf(held) <= delay);
      placing.cancelRetry();
      placing.cancelRetry = ports.later(delay, () => {
        for (const [vaultId] of due) placing.held.delete(vaultId);
        if (current()) fill();
      });
    }
    // 端末を読めなければ、いま見せているもののままにする
    if (broken && found.length === 0) return;
    await refreshDevice(mine);
    if (current()) update({ placeProblem: found.find((problem) => problem !== null) ?? null });
  }

  /** ほかの端末で移した記録の「端末に置く」の印を、移した先へ付け替える。書類は、そこで取り直す */
  async function followPlaced(mine: Opened): Promise<void> {
    for (const shelf of mine.shelves) {
      if (!shelf.kept()) continue;
      const place = placeOf(mine, shelf);
      for (const productId of (await store.onDevice(place)).placed.keys()) {
        const shown = shelf.products().get(productId);
        const to = shown && !isPending(shown) ? movedToOf(shown) : undefined;
        const target = to && mine.shelves.find(({ vault }) => vault.id === to.vaultId);
        if (!to || !target?.kept() || mine !== opened) continue;
        await store.rehome(
          { ...place, productId },
          { ...placeOf(mine, target), productId: to.productId },
          [],
        );
      }
    }
  }

  async function fillShelf(mine: Opened, shelf: Shelf): Promise<LibraryState['placeProblem']> {
    const current = () => mine === opened;
    const place = placeOf(mine, shelf);
    // 選んだものがなければ、ほかのタブを待たない
    if ((await store.onDevice(place)).placed.size === 0) return null;
    let problem = null as LibraryState['placeProblem'];
    await ports.placeAlone(async () => {
      if (!current()) return;
      problem = await fillPlaced(shelf, place, {
        store,
        files: filesOf(shelf),
        fetch: (id, file) => documents.open(id, file),
        failures: mine.placing.failures,
        changed: () => {
          void refreshDevice(mine);
        },
        current,
      });
    });
    return problem;
  }

  /** エージェントが渡した URL の説明書と、公式サイトの写真を取ってくる。つながっているときに呼ぶ */
  function fetchFound(): void {
    const mine = opened;
    if (!mine) return;
    const { manuals } = mine;
    if (manuals.running) {
      manuals.again = true;
      return;
    }
    if (!canTry(mine, manuals)) return;
    manuals.cancelRetry();
    manuals.running = (async () => {
      do {
        manuals.again = false;
        await fetchAll(mine).catch(() => undefined);
      } while ((manuals.again as boolean) && mine === opened && canTry(mine, manuals));
      manuals.running = null;
    })();
  }

  let applyingSplits = false;
  /**
   * 効力が出る日が来た株式分割を、記録に書く。前の版の画面にも、分割の後の数と値段で読ませるため。どの端末で
   * 書いても同じ中身なので、重なっても人に聞かない。書けなければ、次に受け取ったときに書く
   */
  async function applySplits(): Promise<void> {
    const mine = opened;
    if (!mine || applyingSplits) return;
    applyingSplits = true;
    try {
      const today = dateInJapan(now());
      for (const shelf of activeOf(mine).filter(canChange)) {
        for (const [id, { contents }] of shelf.products()) {
          const product = contents.copy?.product;
          if (!product || !isKnownFormat(product) || product.deletedAt !== undefined) continue;
          try {
            if (withPrices(shelf, id, product).stockSplits === product.stockSplits) continue;
          } catch {
            // 画面にも出せない記録。ほかの記録には書く
            continue;
          }
          await documents
            .amend(id, (latest) => {
              const written = writtenDueSplits(latest, withPrices(shelf, id, latest), today);
              return written === latest ? 'changed' : written;
            })
            .catch(() => undefined);
          if (mine !== opened) return;
        }
      }
    } finally {
      applyingSplits = false;
    }
  }

  const manual = manualKind({
    api,
    pdf: ports.pdf,
    keep: (...args) => documents.keepManual(...args),
    giveUp: (...args) => documents.failManual(...args),
  });
  const sitePicture = sitePictureKind({
    api,
    photos: ports.photos,
    keep: (...args) => documents.keepSitePicture(...args),
    noteTries: (...args) => documents.noteSitePictureTries(...args),
    giveUp: (...args) => documents.failSitePicture(...args),
  });

  async function fetchAll(mine: Opened): Promise<void> {
    const { manuals } = mine;
    const { signal } = manuals.closing;
    let problem = null as WriteProblem | null;
    /** 保管庫の ID ごとの、間を空けた製品を次に試す時刻 */
    const nexts = new Map<string, number>();
    for (const shelf of activeOf(mine)) {
      const { id } = shelf.vault;
      // 取ってきても、書けない
      if (!canChange(shelf)) continue;
      const held = manuals.held.get(id);
      if (held && now() < held.until) {
        problem ??= held.problem;
        continue;
      }
      manuals.held.delete(id);
      // 待っているものがなければ、ほかのタブを待たない
      if (!hasWaiting(shelf, manual) && !hasWaiting(shelf, sitePicture)) {
        manuals.failures.delete(id);
        continue;
      }
      let stop = null as WriteProblem | null;
      let shownStop = null as WriteProblem | null;
      await ports.manualAlone(async () => {
        // 順番を待つ間に、ほかのタブが取ってきたかもしれない
        await shelf.reload().catch(() => undefined);
        if (signal.aborted) return;
        const common = { api, tries: manuals.tries, now, signal };
        const found = await fetchWaiting(shelf, manual, {
          ...common,
          working: (id) => {
            if (mine === opened) update({ fetchingManual: id });
          },
        });
        problem ??= found.problem;
        shownStop = found.problem;
        const outcomes = [found];
        // 写真は、取れなくても黙って待つ。説明書の文に混ぜない
        if (!found.stopped && mine === opened) {
          outcomes.push(
            await fetchWaiting(shelf, sitePicture, { ...common, working: () => undefined }),
          );
        }
        for (const outcome of outcomes) {
          if (outcome.stopped) stop ??= outcome.problem;
          nexts.set(id, Math.min(nexts.get(id) ?? Infinity, outcome.next ?? Infinity));
        }
      });
      if (mine !== opened) return;
      if (!stop) {
        manuals.failures.delete(id);
        continue;
      }
      if (stop === 'unauthenticated') ports.sessionLost();
      const failures = (manuals.failures.get(id) ?? 0) + 1;
      manuals.failures.set(id, failures);
      const until = now() + manualDelay(stop, failures);
      // 1 日の上限や容量は 1 人の分なので、ほかの保管庫でも同じになる
      const isShared = FETCH_LIMITS.includes(stop);
      for (const { vault } of isShared ? mine.shelves : [shelf]) {
        manuals.held.set(vault.id, { problem: shownStop, until });
      }
    }
    update({ manualProblem: problem });
    const times = mine.shelves.map(
      ({ vault: { id } }) => manuals.held.get(id)?.until ?? nexts.get(id) ?? Infinity,
    );
    const at = Math.min(...times);
    if (!Number.isFinite(at)) return;
    const due = [...manuals.held].filter(([, { until }]) => until <= at);
    // ほかの製品を取りに行く間に、もう過ぎていることもある
    manuals.cancelRetry();
    manuals.cancelRetry = ports.later(Math.max(0, at - now()), () => {
      // 端末の時計が少し戻っていても、必ず試す
      for (const [id] of due) manuals.held.delete(id);
      if (mine === opened) fetchFound();
    });
  }

  /**
   * @param sends 送れない理由があって間を空けている間は、false。受け取るたびに送り直して、繰り返さないため
   * @param only 受け取る保管庫の ID。渡さなければすべて
   */
  function receive({
    fresh,
    sends,
    latest = null,
    only,
  }: {
    fresh: boolean;
    sends: boolean;
    latest?: ReadonlyMap<string, number> | null;
    only?: ReadonlySet<string>;
  }) {
    const mine = opened;
    if (!mine) return Promise.resolve(null);
    // 飛ばす保管庫があるものに任せると、頼まれた保管庫を受け取り漏らす
    if (receiving && receivesAll && !fresh) return receiving;
    const next: Promise<Reception | null> = (receiving ?? mine.ready).then(async () => {
      if (mine !== opened) return null;
      update({ receiving: true });
      const received = await receiveAll(mine, latest, only);
      if (mine !== opened) return null;
      if (receiving === next) receiving = null;
      const { problem, problems, proceeds } = received;
      // 片方だけが使えなくなっても、もう片方は使う
      const isClosed =
        problems.size > 0 &&
        activeOf(mine).every(({ vault }) => problems.get(vault.id) === 'closed');
      const isStill =
        state.status === 'unavailable' &&
        activeOf(mine).every(({ vault }) => problems.has(vault.id));
      // 変更がなくても、書類がもう戻せないと分かることがある
      show(mine, {
        problem,
        receiving: receiving !== null,
        status: isClosed || (problem && isStill) ? 'unavailable' : 'open',
      });
      if (proceeds) {
        fill();
        fetchFound();
        void applySplits();
        if (sends) void send();
      }
      return received;
    });
    receiving = next;
    receivesAll = !only && latest === null;
    return next;
  }

  /** 保管庫ごとに受け取る。1 つで失敗しても、どの保管庫でも同じになる理由でなければ、次へ進む */
  async function receiveAll(
    mine: Opened,
    latest: ReadonlyMap<string, number> | null,
    only: ReadonlySet<string> | undefined,
  ): Promise<Reception> {
    const { problems } = mine;
    const active = activeOf(mine);
    for (const { vault } of mine.shelves.filter(isPaused)) problems.delete(vault.id);
    for (const [index, shelf] of active.entries()) {
      const { id } = shelf.vault;
      if (only && !only.has(id)) continue;
      problems.delete(id);
      const personal = mine.shelves.find(({ vault }) => vault.id === mine.account.vaults[0]?.id);
      if (personal && shelf !== personal && isUpToDate(shelf, latest?.get(id), personal)) {
        shelf.markChecked(personal.checkedAt());
        continue;
      }
      try {
        await receiveChanges(api, shelf, () => mine === opened);
      } catch (error) {
        const problem = failed(error);
        if (SHARED.includes(problem)) {
          for (const { vault } of active.slice(index)) {
            if (!only || only.has(vault.id)) problems.set(vault.id, problem);
          }
          return { problem, problems, proceeds: false };
        }
        problems.set(id, problem);
        askAccess(mine, shelf, problem);
      }
      if (mine !== opened) break;
    }
    const isShort = mine.shelves.length < mine.account.vaults.length;
    return {
      problem: [...problems.values()][0] ?? (isShort ? 'trouble' : null),
      problems: new Map(problems),
      proceeds: problems.size === 0 || problems.size < active.length,
    };
  }

  /** 共有の保管庫で断られたら、いまの鍵と、できることを聞き直してもらう */
  function askAccess(mine: Opened, { vault }: Shelf, problem: LibraryErrorCode): void {
    if (vault.id !== mine.account.vaults[0]?.id && ACCESS_PROBLEMS.includes(problem)) {
      ports.accessChanged();
    }
  }

  /** 「見るだけ」なので断られた変更の数 */
  const lowered = (shelf: Shelf): number =>
    [...shelf.products().values()].filter(({ pending }) => pending?.refused === 'view-only').length;

  /** 今日はもう、書き直す分が残っていない */
  const isSpent = ({ renewing }: Opened, { vault }: Shelf): boolean =>
    renewing.spentOn.get(vault.id) === Math.floor(now() / DAY);

  const canRenew = (mine: Opened, shelf: Shelf): boolean =>
    access.get(shelf.vault.id)?.isOwned === true &&
    !isSpent(mine, shelf) &&
    hasOldRecords(shelf, mine.renewing.skipped);

  /** @returns 書いたら true */
  async function renew(mine: Opened, shelf: Shelf): Promise<boolean> {
    const day = Math.floor(now() / DAY);
    const { wrote, spent } = await renewRecords(shelf, {
      ...{ api, now, skipped: mine.renewing.skipped },
      take: () => store.takeRenewal(placeOf(mine, shelf), day, DAILY_RENEWALS).catch(() => false),
      receive: () => receiveChanges(api, shelf, () => mine === opened),
      current: () => mine === opened && !isPaused(shelf),
    });
    if (spent) mine.renewing.spentOn.set(shelf.vault.id, day);
    return wrote;
  }

  /**
   * 共有の保管庫が、サーバーに聞いた番号まで受け取れているか。サーバーを前の時点に戻すと、番号が偶然
   * 同じになりうるので、いま受け取った自分だけの保管庫と、世代も比べる
   */
  function isUpToDate(shelf: Shelf, latest: number | undefined, personal: Shelf): boolean {
    const position = shelf.position();
    return (
      latest !== undefined &&
      position?.complete === true &&
      position.after === latest &&
      !opened?.problems.has(personal.vault.id) &&
      position.generation === personal.position()?.generation
    );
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
        if (
          mine !== opened ||
          !(hasSendable(mine) || activeOf(mine).some((shelf) => canRenew(mine, shelf)))
        )
          return;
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

  function laneOf({ lanes }: Opened, { vault }: Shelf): Lane {
    const lane = lanes.get(vault.id) ?? { failures: 0, heldFiles: null, failedFiles: [] };
    lanes.set(vault.id, lane);
    return lane;
  }

  async function sendAll(mine: Opened): Promise<void> {
    const current = () => mine === opened;
    const isAwaited = (id: string) =>
      state.entries.some(
        ({ id: found, waiting }) =>
          found === id && waiting?.step === 'moved' && waiting.how === 'wait',
      );
    const awaited = new Set(state.entries.map(({ id }) => id).filter(isAwaited));
    const turns: Turn[] = [];
    const written = new Set<string>();
    /** どの保管庫でも写真を送れない理由 */
    let sharedFiles: LibraryErrorCode | null = null;
    // 同じ保管庫で止まり続けないように、続けて失敗しているものを後に回す
    const shelves = [...activeOf(mine)].sort(
      (a, b) => laneOf(mine, a).failures - laneOf(mine, b).failures,
    );
    for (const shelf of shelves) {
      const lane = laneOf(mine, shelf);
      if (lane.heldFiles && now() >= lane.heldFiles.until) lane.heldFiles = null;
      const wasHeld = lane.heldFiles !== null;
      // 順番を待つ間に、ほかのタブが送っているかもしれない
      await shelf.reload().catch(() => undefined);
      if (!current()) return;
      const refused = lowered(shelf);
      const sent = await sendPending(shelf, {
        api,
        now,
        current,
        signals: ports.signals,
        receive: () => receiveChanges(api, shelf, current),
        files: filesOf(shelf),
        holdsFiles: lane.heldFiles !== null || sharedFiles !== null,
        failedFiles: lane.failedFiles,
        progress: (progress) => {
          if (current()) update({ progress });
        },
        lost: (found) => {
          if (current()) update({ lost: [...state.lost, ...found] });
        },
      });
      const { problem, filesProblem, failedAt } = sent;
      if (failedAt !== null) {
        lane.failedFiles = [...lane.failedFiles.filter((id) => id !== failedAt), failedAt];
      }
      turns.push({ lane, wasHeld, sent });
      if (sent.wrote) written.add(shelf.vault.id);
      if (lowered(shelf) > refused) askAccess(mine, shelf, 'view-only');
      const refusal = problem ?? filesProblem;
      if (refusal) askAccess(mine, shelf, refusal);
      if (!problem && current() && canRenew(mine, shelf) && (await renew(mine, shelf))) {
        written.add(shelf.vault.id);
      }
      if (filesProblem && [...SHARED, ...FILE_LIMITS].includes(filesProblem)) {
        sharedFiles ??= filesProblem;
      }
      if (problem && SHARED.includes(problem)) break;
    }
    if (!current()) return;
    const waits = turns.flatMap((turn) => waitAfter(mine, turn, sharedFiles) ?? []);
    const sents = turns.map(({ sent }) => sent);
    const failures = [
      ...sents.flatMap(({ problem }) => problem ?? []),
      ...sents.flatMap(({ filesProblem }) => filesProblem ?? []),
    ];
    const [failure] = failures;
    const held = turns.flatMap(({ lane, sent }) =>
      sent.skipped && lane.heldFiles ? [lane.heldFiles.problem] : [],
    );
    update({ sendProblem: failure ?? held[0] ?? null });
    if (failures.includes('unauthenticated')) ports.sessionLost();
    if (written.size > 0) void store.trimFiles(DEVICE_FILES_LIMIT).catch(() => undefined);
    if (waits.length > 0) retryLater(mine, Math.min(...waits));
    // 変更の番号と、サーバーの時計での日時を受け取る
    if (await followAll(mine)) mine.sendAgain = true;
    if (!current()) return;
    // 送ろうとして、移されていたと分かった。移した先を受け取ってから、付け替える
    const arriving = mine.shelves.flatMap((shelf) =>
      [...shelf.products().values()].flatMap((shown) =>
        isPending(shown) && !awaited.has(shown.id) && isAwaited(shown.id)
          ? (movedToOf(shown)?.vaultId ?? [])
          : [],
      ),
    );
    const only = new Set([...written, ...arriving]);
    if (only.size > 0) void receive({ fresh: true, sends: !failure, only });
  }

  /**
   * 移された記録の送信待ちを、黙って従ってよいものだけ、移した先へ付け替える
   * @returns 1 つでも付け替えたら true
   */
  async function followAll(mine: Opened): Promise<boolean> {
    let hasMoved = false;
    for (const { id, waiting } of state.entries) {
      if (mine !== opened) break;
      if (waiting?.step !== 'moved' || waiting.how !== 'follow') continue;
      if ((await followOne(mine, id, waiting.seen)) === null) hasMoved = true;
    }
    return hasMoved;
  }

  async function followOne(mine: Opened, id: string, seen: string): Promise<WriteProblem | null> {
    const from = mine.shelves.find((shelf) => shelf.products().has(id));
    const shown = from?.products().get(id);
    const movedTo = shown && movedToOf(shown);
    const to = mine.shelves.find(({ vault }) => vault.id === movedTo?.vaultId);
    if (!from || !to || !movedTo) return 'changed';
    // 待つ間に、人やできることが変わっているかもしれない
    if (!['follow', 'confirm'].includes(movedFrom(mine, from, shown, movedTo).how))
      return 'changed';
    const [source, target] = [placeOf(mine, from), placeOf(mine, to)];
    const carried = await carryOver(
      ...([id, seen, placeFor(from), placeFor(to), mine.shelves] as const),
      (left, productId, pending) =>
        store.transfer({ ...source, ...left }, { ...target, productId }, pending),
      (productId) => {
        readopt(mine, id, to, productId);
      },
    );
    if (typeof carried === 'string') return carried;
    ports.tabs.announce();
    if (mine === opened && carried.lost.length > 0) {
      update({ lost: [...state.lost, ...carried.lost] });
    }
    return null;
  }

  /**
   * 1 つの記録を、別の保管庫へ移す。画面に出している版だけを移す
   * @param told 外れると知らせた対象の ID
   * @returns 移せたら null
   */
  async function moveOne(
    mine: Opened,
    { id, version, generation }: Pick<ProductEntry, 'id' | 'version' | 'generation'>,
    toVaultId: string,
    told: ReadonlySet<string>,
  ): Promise<WriteProblem | null> {
    const from = mine.shelves.find((shelf) => shelf.products().has(id));
    const to = mine.shelves.find(({ vault }) => vault.id === toVaultId);
    if (mine !== opened || !from || !to || from === to) return 'trouble';
    if (!canChange(from)) return 'view-only';
    if (!canChange(to)) return 'destination-unavailable';
    const sealed = await sealMove(
      { from, to, shelves: mine.shelves },
      { id, version, generation },
      told,
      (found) => withShownQuotes(found, withPrices(from, id, found)),
    );
    if (typeof sealed === 'string') return sealed;
    const { product } = sealed;
    const source = choiceOf(mine, from);
    const vault = mine.account.vaults.find((found) => found.id === from.vault.id);
    if (!vault) return 'trouble';
    const name = source.people.find(({ isSelf }) => isSelf)?.name ?? null;
    const title = product.nickname ?? product.name;
    let doubt: LibraryErrorCode | null = null;
    let isMoved = false;
    try {
      const event = source.isPersonal ? null : await ports.movedOutEvent(vault, name, title);
      const move = { productId: id, generation, version, to: sealed.to, event };
      isMoved = (await api.move(from.vault.id, move)) === 'moved';
    } catch (error) {
      const problem = failed(error);
      if ([...ACCESS_PROBLEMS, 'destination-unavailable'].includes(problem)) ports.accessChanged();
      if (!MOVE_DOUBTS.includes(problem)) return problem;
      doubt = problem;
    }
    if (!isMoved) {
      // もう移してあったかもしれない。移した先にあるのは、前に送った暗号文なので、受け取ったものを使う
      const only = new Set([from.vault.id, to.vault.id]);
      const received = await receive({ fresh: true, sends: true, only });
      const left = from.products().get(id);
      if (left && movedToOf(left)?.productId === sealed.to.productId) return null;
      const isAnswered = doubt === 'version-conflict' || doubt === 'generation-changed';
      return (
        received?.problems.get(from.vault.id) ?? (isAnswered ? 'changed' : (doubt ?? 'trouble'))
      );
    }
    if (from.kept() && to.kept()) {
      // 元を印にすると、端末にあるファイルを消すので、先に付け替える
      await store
        .rehome(
          { ...placeOf(mine, from), productId: id },
          { ...placeOf(mine, to), productId: sealed.to.productId },
          fileIdsOf(product),
        )
        .catch(() => false);
    }
    await settleMove(from, to, sealed, generation, now());
    return null;
  }

  /** 残っていた変更を送った後で、移してよいか。@returns 移してよければ、いまの記録 */
  function readyToMove(entry: ProductEntry): ProductEntry | WriteProblem {
    const found = state.entries.find(({ id }) => id === entry.id);
    if (!found) return 'changed';
    // 見せた後に変わっていれば、移すときに断る
    if (!entry.waiting) return entry;
    if (found.waiting) return found.waiting.step === 'send' ? 'unsent' : 'undecided';
    return isDeleted(found) ? 'changed' : found;
  }

  /**
   * 1 つの保管庫を送った後の、次に送り直すまでの間隔を決める
   * @returns 送り直すものがなければ null
   */
  function waitAfter(
    mine: Opened,
    { lane, wasHeld, sent }: Turn,
    sharedFiles: LibraryErrorCode | null,
  ): number | null {
    const { problem, filesProblem, wrote } = sent;
    const files = filesProblem ?? (sent.skipped ? sharedFiles : null);
    let { skipped } = sent;
    if (files && RETRIED.includes(files)) {
      const hold = { problem: files, until: now() + nextDelay(lane, files) };
      // ほかの保管庫の短い理由で、上限に達して待っている分を縮めない
      if (filesProblem || !lane.heldFiles || lane.heldFiles.until < hold.until) {
        lane.heldFiles = hold;
      }
      skipped = true;
    }
    const failure = problem ?? filesProblem;
    if (wrote && !failure && !skipped) lane.failures = 0;
    const recordDelay = problem && RETRIED.includes(problem) ? nextDelay(lane, problem) : null;
    if (failure) lane.failures += 1;
    if (recordDelay !== null) return recordDelay;
    if (!skipped) return null;
    if (lane.heldFiles) return leftOf(lane.heldFiles);
    // 送っている間に、つながり直したか、本人が送り直した
    if (wasHeld) mine.sendAgain = true;
    return null;
  }

  /** 次に送り直すまでの間隔。続くほど長くする */
  function nextDelay({ failures }: Lane, problem: LibraryErrorCode): number {
    if (LONG_WAITS.includes(problem)) return DAILY_LIMIT_DELAY;
    return RETRY_DELAYS[failures] ?? RETRY_DELAYS[RETRY_DELAYS.length - 1] ?? 0;
  }

  function retryLater(mine: Opened, delay: number): void {
    mine.cancelRetry();
    const due = [...mine.lanes.values()].filter(
      ({ heldFiles }) => heldFiles && leftOf(heldFiles) <= delay,
    );
    mine.cancelRetry = ports.later(delay, () => {
      for (const lane of due) lane.heldFiles = null;
      if (mine === opened) void send();
    });
  }

  /** 人が選ぶのを待っているもののほかに、送るものがある */
  const hasSendable = (mine: Opened): boolean =>
    activeOf(mine).some((shelf) => [...shelf.products().values()].some(isPending)) &&
    state.entries.some(
      ({ waiting }) =>
        waiting?.step === 'send' || (waiting?.step === 'moved' && waiting.how === 'follow'),
    );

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
    {
      vaultId,
      settles = false,
    }: {
      /** まだどこにもない製品を入れる保管庫 */
      readonly vaultId?: string | undefined;
      /** 残っている送信待ちを、どうするか決める。「見るだけ」になった後でもできる */
      readonly settles?: boolean;
    } = {},
  ): Promise<Refusal | WriteProblem | null> {
    const mine = openedBy(accountId);
    await mine?.ready;
    const target = vaultId ?? mine?.account.vaults[0]?.id;
    // 選んだ保管庫か、自分だけの保管庫を開けなかったときに、ほかの保管庫に入れない
    const shelf =
      mine?.shelves.find((found) => found.products().has(id)) ??
      mine?.shelves.find(({ vault }) => vault.id === target);
    if (!mine || !shelf || mine !== opened) return 'trouble';
    if (!settles && !canChange(shelf)) return 'view-only';
    const refused: { reason: Refusal | WriteProblem | null } = { reason: null };
    const outcome = await shelf.change(
      [id],
      async (shelved) => {
        refused.reason = null;
        const result = await decideChange(shelved.products.get(id), shelved, shelf);
        if (isChange(result) && !isUnreadable(result)) return result;
        // 読めない形のものを置くと、次に開いたときに、入力も開けなくなる。何も変えずに、画面に残してもらう
        refused.reason = isChange(result) ? 'unreadable' : result;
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

  const isUnreadable = ({ put = [] }: Change): boolean =>
    put.some(({ pending }) => pending?.refused === 'unreadable');

  /** 画面に出している製品を変える */
  function change(
    id: string,
    decideChange: (shown: Shown, shelved: Shelved, shelf: Shelf) => Promise<Change | WriteProblem>,
    settles = false,
  ): Promise<WriteProblem | null> {
    const accountId = opened?.account.accountId ?? '';
    return write<WriteProblem>(
      accountId,
      id,
      (shown, shelved, shelf) =>
        shown ? decideChange(shown, shelved, shelf) : Promise.resolve('changed'),
      (result) => typeof result !== 'string',
      { settles },
    );
  }

  /** 重なりの画面などで決めたこと。見せた内容から変わっていたら、使わない */
  const settle = (
    id: string,
    seen: string,
    decideChange: (shown: Shown, shelved: Shelved, shelf: Shelf) => Promise<Change | WriteProblem>,
  ) =>
    change(
      id,
      (shown, shelved, shelf) =>
        heldMark(shown) === seen
          ? decideChange(shown, shelved, shelf)
          : Promise.resolve<WriteProblem>('changed'),
      true,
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
    vaultId?: string,
  ): Promise<SaveResult> {
    type Refusal = Exclude<SaveResult, { status: 'saved' }>;
    const fail = (problem: WriteProblem): Refusal => ({ status: 'failed', problem });
    const result = await write<Refusal>(
      accountId,
      id,
      async (found, _shelved, shelf) => {
        const { vault, checkedAt } = shelf;
        const shown = found ?? { ...BLANK, id, contents: EMPTY };
        const latest = latestOf(shown);
        let next: Product;
        if (hasUnread(shown) || (shown.pending && !latest) || latest?.status === 'newer') {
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
          // 何も直していなければ、送らない
          next = sameContent(merged.product, theirs)
            ? merged.product
            : tidied(shown, merged.product, checkedAt());
        } else if (start && movedToOf(shown)) {
          // 直している間に移されていた。移した先でまとめる
          const queued = await enqueueMoved(vault, shown, { start, product });
          const refused = saveProblem(queued, product, start);
          return refused ? fail(refused) : { put: [queued] };
        } else if (start || shown.copy) return { status: 'gone' };
        else {
          // 消えていたものを登録し直すときは、保管庫が替わることがある
          const products = shelf.products();
          next = carryTargets(product, (target) =>
            products.has(target) ? product.targets?.find((each) => each.id === target) : undefined,
          );
        }
        const queued = await enqueue(vault, shown, next);
        const refused = saveProblem(queued, next, theirs);
        return refused ? fail(refused) : { put: [queued] };
      },
      (outcome): outcome is Change => !('status' in outcome),
      { vaultId },
    );
    // 待つ間に人が替わっていたら、次の人の選択は変えない
    if (result === null && vaultId !== undefined && opened?.account.accountId === accountId) {
      // ほかの保管庫か、ほかの人か、当てはまらない条件に絞ったままだと、いま登録したものが見えない
      const isHidden = state.shownVault !== null && state.shownVault !== vaultId;
      // もう効いていない条件が、いま登録したもので戻らないようにする。受け取りの途中なら、まだ分からない
      const conditions = state.complete
        ? filterChoice({ ...state, entries: state.entries.filter((each) => each.id !== id) }).chosen
        : state.assetFilter;
      const { holders, filter } = isAsset({ product })
        ? showing(product, state.holders, conditions)
        : { holders: state.holders, filter: conditions };
      const isFilterChanged =
        conditionsOf(filter).length !== conditionsOf(state.assetFilter).length;
      prefer({
        lastVault: vaultId,
        ...(isHidden && { shownVault: null }),
        ...(holders !== state.holders && { holders }),
        ...(isFilterChanged && { assetFilter: filter }),
      });
    }
    if (result === null) return { status: 'saved', id };
    return typeof result === 'string' ? fail(result) : result;
  }

  const documents = createDocuments({
    api,
    store,
    now,
    change,
    shelfOf: (id) => {
      const shelves = opened ? [...opened.shelves, ...opened.ended] : [];
      const shelf = shelves.find((found) => found.products().has(id));
      return shelf ? { shelf, files: filesOf(shelf) } : null;
    },
    failed,
    send,
    sync: () => sync({ fresh: true }),
  });

  /** 開いて、この端末にあるファイルを数え直す */
  async function openFile(productId: string, file: ProductFile): Promise<OpenedFile> {
    const found = await documents.open(productId, file);
    if (opened) void refreshDevice(opened);
    return found;
  }

  /** 書き出すファイルを開く。この端末になければ、取りに行く */
  function fileReader() {
    /** もう取りに行かないと決めた ZIP。次の ZIP では、また試す */
    let stopped: AbortSignal | undefined;
    let limited = false;
    return async (productId: string, file: ProductFile, signal: AbortSignal) => {
      for (let tries = 1; stopped !== signal; tries += 1) {
        const found = await documents.open(productId, file);
        if (found.status === 'opened') return found.bytes;
        const { problem } = found;
        // 数が多いと、短い間の上限に届く。続きは、少し待てば取れる
        if (problem === 'too-many-requests' && tries < EXPORT_TRIES) {
          await new Promise<void>((resolve) => {
            ports.later(EXPORT_WAIT, resolve);
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
          signal.throwIfAborted();
          continue;
        }
        if (!EXPORT_STOPS.includes(problem)) return null;
        stopped = signal;
        limited = problem === 'file-daily-limit';
      }
      return (await documents.openHeld(productId, file)) ?? (limited ? 'daily-limit' : null);
    };
  }

  /**
   * 書き出すものを、保管庫ごとに分ける
   * @param vaultIds はじめのものが、自分だけの保管庫
   */
  const byVault = (
    vaultIds: readonly string[],
    items: readonly (ExportItem & { readonly vaultId: string })[],
  ): VaultExport[] =>
    [...new Set([...vaultIds, ...items.map(({ vaultId }) => vaultId)])].flatMap((id) => {
      const found = items.filter(({ vaultId }) => vaultId === id);
      const kind = id === vaultIds[0] ? 'personal' : 'shared';
      return found.length > 0 ? [{ name: VAULT_NAMES[kind], kind, items: found }] : [];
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
     * 受け取り終えた保管庫の、サーバーにある版。送信待ちは入れないので、番号が同じなら、どの端末でも
     * 同じ中身になる。まだ読めない版があるものは、足りない中身を渡さないように除く
     */
    settled: (): readonly Settled[] =>
      state.status !== 'open' || receiving
        ? []
        : (opened?.shelves ?? []).flatMap((shelf) => {
            const position = shelf.position();
            const shown = [...shelf.products().values()];
            if (!position?.complete || shown.some(hasUnread)) return [];
            const { generation, after } = position;
            const products = () =>
              shown.flatMap((each) => {
                const { copy } = each.contents;
                return copy && !isHiddenRecord(each)
                  ? [{ id: each.id, product: copy.product }]
                  : [];
              });
            return [{ id: shelf.vault.id, generation, change: after, products }];
          }),

    /**
     * サーバーにあるものと同じだと分かっている、リマインダー。合図と比べるために使う。
     * @returns 受け取っている途中か、まだ開いていなければ null
     */
    sentReminders(): readonly SentReminder[] | null {
      if (state.status !== 'open' || receiving) return null;
      return (opened?.shelves ?? []).flatMap((shelf) =>
        !shelf.position()?.complete
          ? []
          : [...shelf.products().values()].flatMap((shown) => {
              const product = editable(shown.contents.copy);
              if (!shown.copy || !product || isPending(shown) || hasUnread(shown)) return [];
              if (kindOf(product) !== 'todo' || product.deletedAt !== undefined) return [];
              const { version } = shown.copy.state;
              return [
                { vaultId: shelf.vault.id, id: shown.id, version, schedule: product.schedule },
              ];
            }),
      );
    },

    /**
     * その記録が、サーバーにあるか
     * - `sent`: ある
     * - `waiting`: 送っていない変更があるか、まだ分からない
     * - `gone`: もうない
     */
    recordState(vaultId: string, id: string): 'sent' | 'waiting' | 'gone' {
      const shelf = opened?.shelves.find(({ vault }) => vault.id === vaultId);
      if (state.status !== 'open' || !shelf) return 'waiting';
      const shown = shelf.products().get(id);
      if (!shown) return !receiving && shelf.position()?.complete ? 'gone' : 'waiting';
      // 断られて脇に置いたものは、もう送られない。サーバーにある版の分を送る
      if (shown.pending && !(shown.pending.refused && shown.copy)) return 'waiting';
      if (!shown.copy) return 'waiting';
      const isGone = shown.copy.state.record === null || shown.copy.state.deletedAt !== null;
      return isGone ? 'gone' : 'sent';
    },

    /**
     * 受け取って、送れるものを送り終わるまで待つ
     * @returns すべて送れたら true。待つ間に閉じたか、別の人が開いたら false
     */
    async flush(): Promise<boolean> {
      const mine = opened;
      releaseFiles();
      const received = await receive({ fresh: true, sends: true });
      if (!received || received.proceeds) await send();
      if (mine === null || mine !== opened || state.unsent > 0) return false;
      // 開けなかった保管庫に、送っていないものが残っているかもしれない
      return mine.shelves.length === mine.account.vaults.length;
    },

    /** 製品の登録か編集を始める。その後の変更とは、保存するときにまとめる */
    edit(id?: string): ProductEditor {
      const accountId = opened?.account.accountId ?? '';
      const entry = state.entries.find((found) => found.id === id);
      const start = entry && !entry.locked ? (stored.get(entry.id) as Product) : null;
      return createEditor(
        { keep: (...args) => keepInput(accountId, ...args), now },
        entry && start ? { id: entry.id, start, shown: entry.product as Product } : null,
      );
    },

    /** 期限・支払い・更新と金額の記録を、1 つずつ変える */
    entries: createEntries({
      ...{ amend: documents.amend, now },
      shown: (id, product) => {
        const shelf = opened?.shelves.find((found) => found.products().has(id));
        return shelf ? withPrices(shelf, id, product) : product;
      },
    }),

    photos: ports.photos,
    /** 人が頼んだときに、公式サイトの画像を取ってくる */
    siteImages: (url: string): SiteImages => siteImagesFor(url, { api, failed }),

    addDocument: (productId: string, document: NewDocument): Promise<WriteProblem | null> =>
      documents.add(productId, document),
    removeDocument: documents.remove,
    restoreDocument: documents.restore,
    purgeDocument: documents.purge,
    addLink: documents.addLink,
    editLink: documents.editLink,
    removeLink: documents.removeLink,
    /** 取ってこられなかった説明書を、もう一度取りに行く */
    async retryManual(productId: string): Promise<WriteProblem | null> {
      const problem = await documents.retryManual(productId);
      if (problem || !opened) return problem;
      const { manuals } = opened;
      const product = opened.shelves
        .map((shelf) => shelf.products().get(productId))
        .flatMap((shown) => (shown && latestOf(shown)?.product) ?? [])[0];
      const documentId = product?.manual?.documentId;
      if (documentId !== undefined) manuals.tries.delete(documentId);
      manuals.held.clear();
      fetchFound();
      return null;
    },
    sendWithoutFiles: documents.sendWithout,
    openFile,
    /** 選んだファイルが、受け付ける PDF かを確かめる。違えば PdfRefused */
    readPdf: (source: Blob, signal: AbortSignal): Promise<CheckedPdf> =>
      checkPdf(ports.pdf, source, signal),

    /**
     * 製品の書類を、まとめて端末に置くかどうかを選ぶ。選んだ製品の書類は、勝手に消さない。
     * 選ぶのをやめても、すぐには消さず、開いた書類の控えと同じに扱う
     */
    async placeOnDevice(productId: string, chosen: boolean): Promise<WriteProblem | null> {
      const mine = opened;
      const shelf = mine?.shelves.find((found) => found.products().has(productId));
      const shown = shelf?.products().get(productId);
      const product = shown && latestOf(shown)?.product;
      if (!mine || !shelf?.kept() || !product) return 'trouble';
      const fileIds = chosen ? filesInUse(product as Product).map(({ id }) => id) : null;
      try {
        if (!(await store.place(placeOf(mine, shelf), productId, fileIds))) return 'trouble';
        if (!chosen) await store.trimFiles(DEVICE_FILES_LIMIT);
      } catch {
        return 'not-kept';
      }
      ports.tabs.announce();
      if (mine !== opened) return null;
      await refreshDevice(mine);
      if (chosen) {
        ports.keepStorage();
        mine.placing.held.clear();
        mine.placing.failures.clear();
      } else {
        // 空いた分に、ほかの製品の書類が入るかもしれない
        for (const [vaultId, { until }] of mine.placing.held) {
          if (until === Infinity) mine.placing.held.delete(vaultId);
        }
      }
      fill();
      return null;
    },

    usage: (): Promise<Usage> => api.usage(),

    /** 共有の保管庫で、いまできることが分かった。止めていた保管庫がまた使えるようになったら、続ける */
    follow(next: ReadonlyMap<string, VaultAccess>): void {
      const isResumed = [...access].some(([id, { paused }]) => paused && !next.get(id)?.paused);
      const isRaised = [...next].some(
        ([id, { isOwned }]) => isOwned && access.get(id)?.isOwned !== true,
      );
      const isChanged = JSON.stringify([...access]) !== JSON.stringify([...next]);
      access = next;
      if (isChanged && opened && state.status === 'open') {
        show(opened);
        void keepProfiles(opened);
        // 移した先でできることが分かって、付け替えられるようになった
        if (state.entries.some(({ waiting: w }) => w?.step === 'moved' && w.how === 'follow')) {
          void send();
        }
      }
      if (isResumed) void sync({ fresh: true });
      else if (isRaised && state.status === 'open') void send();
    },

    /** 送れない変更を、自分だけの保管庫に、新しい製品として入れる */
    async takeOut(id: string, seen: string): Promise<WriteProblem | null> {
      const mine = opened;
      const from =
        mine && [...mine.shelves, ...mine.ended].find((shelf) => shelf.products().has(id));
      const to = mine?.shelves.find(({ vault }) => vault.id === mine.account.vaults[0]?.id);
      if (!mine || !from || !to) return 'trouble';
      const moved = await moveOut(
        ...([id, seen, placeFor(from), placeFor(to), mine.shelves] as const),
        (product) => withShownQuotes(product, withPrices(from, id, product)),
        (newId) => {
          readopt(mine, id, to, newId);
        },
      );
      if (typeof moved === 'string') return moved;
      if (mine !== opened) return moved.problem;
      if (moved.lost.length > 0) update({ lost: [...state.lost, ...moved.lost] });
      void send();
      void forgetEnded(mine);
      return moved.problem;
    },

    /** 本人が決めた。移された記録の、まだ送っていない変更を、移した先の記録とまとめる */
    async followMove(id: string, seen: string): Promise<WriteProblem | null> {
      const mine = opened;
      if (!mine) return 'trouble';
      const problem = await followOne(mine, id, seen);
      if (!problem) void send();
      return problem;
    },

    /** 記録を、別の保管庫へ移す。つながっているときだけできる */
    async move(entry: ProductEntry, toVaultId: string): Promise<WriteProblem | null> {
      const mine = opened;
      if (!mine) return 'trouble';
      const told = new Set(cutTargets(state, entry, () => false, toVaultId).keys());
      if (entry.waiting) await send();
      const ready = readyToMove(entry);
      if (typeof ready === 'string') return ready;
      const problem = await moveOne(mine, ready, toVaultId, told);
      if (!problem) void sync({ fresh: true });
      return problem;
    },

    /**
     * 選んだ記録を、1 つずつ移す。その記録だけの理由なら次へ進み、どれも同じになる理由なら止める
     * @param progress 移し終わった数
     */
    async moveAll(
      entries: readonly ProductEntry[],
      toVaultId: string,
      progress: (moved: number) => void = () => undefined,
    ): Promise<MoveResult> {
      const mine = opened;
      const left: string[] = [];
      let moved = 0;
      let problem: WriteProblem | null = null;
      let isStopped = !mine;
      const moving = new Set(entries.map(({ vaultId, id }) => `${vaultId} ${id}`));
      const isMoving = ({ vaultId, id }: ProductEntry) => moving.has(`${vaultId} ${id}`);
      // 一緒に移すはずの対象が残るか、まだ届かなければ、切れると知らせていないので、契約も残す
      const told = new Map(
        entries.map((entry) => [
          entry,
          new Set(cutTargets(state, entry, isMoving, toVaultId).keys()),
        ]),
      );
      if (entries.some(({ waiting }) => waiting)) await send();
      // 対象を先に移す。契約と消耗品は、移した先の記録につなぎ直せる
      const links = (entry: ProductEntry) => accepts(kindOf(entry.product), 'targets');
      const ordered = [...entries.filter((each) => !links(each)), ...entries.filter(links)];
      for (const entry of ordered) {
        if (isStopped || !mine || mine !== opened) {
          left.push(entry.id);
          problem ??= 'trouble';
          continue;
        }
        const ready = readyToMove(entry);
        const failure =
          typeof ready === 'string'
            ? ready
            : await moveOne(mine, ready, toVaultId, told.get(entry) ?? new Set());
        if (failure === null) {
          moved += 1;
          progress(moved);
          continue;
        }
        left.push(entry.id);
        // 止まった理由を伝える。その記録だけの理由は、残りをやり直しても変わらない
        if (!MOVE_SKIPS.includes(failure)) {
          isStopped = true;
          problem = failure;
        }
        problem ??= failure;
      }
      if (moved > 0) void sync({ fresh: true });
      return { moved, left, problem };
    },

    /** 本人が決めた。もう入っていない保管庫に残った変更を捨てる */
    async dropLeftover(id: string, seen: string): Promise<WriteProblem | null> {
      const mine = opened;
      const shelf = mine?.ended.find((found) => found.products().has(id));
      if (!mine || !shelf) return 'trouble';
      const problem = await dropLeftover(shelf, id, seen);
      if (!problem) void forgetEnded(mine);
      return problem;
    },

    /** 外した書類の知らせを閉じる */
    dismissLost: (): void => {
      update({ lost: [] });
    },

    prefer,

    /**
     * 手放した日 (契約なら解約した日) を付けて、使っているものから外す。ほかの項目は変えない
     * @param disposedOn null なら、一覧に戻す
     * @param disposal どうしたか・金額・相手。契約ならメモ
     */
    dispose: (
      { id }: ProductEntry,
      disposedOn: CalendarDate | null,
      disposal?: Disposal,
    ): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, { vault, checkedAt }) => {
        const latest = editable(latestOf(shown));
        if (!latest || hasUnread(shown)) return 'locked';
        // 見ている間に、ほかで消していた
        if (latest.deletedAt !== undefined) return 'changed';
        // 前の画面で手放したことにしたものは、どの種類でも一覧に戻せる
        if (disposedOn !== null && !accepts(kindOf(latest), 'disposal')) return 'invalid';
        const changed = withDisposal(latest, disposedOn, now(), disposal);
        const product = tidied(shown, changed, checkedAt());
        const queued = await enqueue(vault, shown, product);
        return saveProblem(queued, product, latest) ?? { put: [queued] };
      }),

    /** 止まっているリマインダーの合図を、いまから先の回で書き直す */
    signalAgain: ({ id }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, { vault }) => {
        const latest = editable(latestOf(shown));
        if (!latest || hasUnread(shown)) return 'locked';
        if (latest.deletedAt !== undefined || !latest.schedule) return 'changed';
        const at = now();
        const moved = { ...latest.schedule, from: at };
        const signal = readSignalSchedule(moved);
        // 1 回だけのもので時刻を過ぎていたら、いまにすると、済んでいない回まで消えてしまう。
        // 中身が同じだと送らないので、回の変わらない分だけ早める
        const isAhead = signal !== undefined && nextRound(signal, at) !== undefined;
        const from = isAhead ? at : latest.schedule.from - 1;
        const schedule = { ...latest.schedule, from };
        return { put: [await enqueue(vault, shown, { ...latest, schedule, editedAt: at })] };
      }),

    /** エージェントが入れた内容は合っている。画面に出していた内容から変わっていたら、見直してもらう */
    confirm: ({ id, product: seen }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, shelf) => {
        const latest = editable(latestOf(shown));
        if (!latest || hasUnread(shown)) return 'locked';
        const priced = withPrices(shelf, id, latest);
        if (!sameContent(priced, seen as Product)) return 'changed';
        // エージェントがまとめて入れた値段に確かめてもらうものがあれば、確かめたものとして、この記録に写す
        const copied = withAskedQuotes(latest, priced);
        if (copied === 'too-large') return copied;
        const { vault, checkedAt } = shelf;
        const checked = { ...markSeen(copied), editedAt: now() };
        const product = tidied(shown, checked, checkedAt());
        const queued = await enqueue(vault, shown, product);
        return saveProblem(queued, product, latest) ?? { put: [queued] };
      }),

    /** 「消したもの」に移す。まだ送っていない編集は、混ぜずに捨てる */
    remove: ({ id }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, { position }, { vault }) => {
        const { pending, contents, copy } = shown;
        const latest = editable(latestOf(shown));
        if (!latest || hasUnread(shown)) return 'locked';
        if (latest.deletedAt !== undefined) return {};
        const current = editable(contents.copy);
        if (!pending) return { put: [await rewrite(vault, shown, withDeletion(latest, now()))] };
        if (pending.started) {
          // 送っている途中の分は、書けたものとして続ける
          const sent = editable(contents.mine) ?? latest;
          return { put: [await enqueue(vault, shown, withDeletion(sent, now()))] };
        }
        const { step } = decide(shown, position?.complete ?? false);
        if (pending.review || ['choose', 'gone', 'moved', 'update-required'].includes(step)) {
          return 'undecided';
        }
        // まだ一度も送っていなければ、自分の内容しかない
        const product = withDeletion(copy && current ? current : latest, now());
        return { put: [await rewrite(vault, shown, product)] };
      }),

    restore: ({ id }: ProductEntry): Promise<WriteProblem | null> =>
      change(id, async (shown, _shelved, { vault }) => {
        const latest = editable(latestOf(shown));
        if (!latest || hasUnread(shown)) return 'locked';
        const { schedule } = latest;
        // 消していた間の回は、知らせなかったことにする。いまから先の回だけを動かす
        const back = schedule ? { ...latest, schedule: { ...schedule, from: now() } } : latest;
        return { put: [await enqueue(vault, shown, withDeletion(back, null))] };
      }),

    /** 重なった所の、残すほうを決める */
    choose: (id: string, seen: string, choices: Choices): Promise<WriteProblem | null> =>
      settle(id, seen, async (shown, { position }, shelf) => {
        if (!canChange(shelf)) return 'view-only';
        const { vault } = shelf;
        const decision = decide(shown, position?.complete ?? false, choices);
        if (decision.step === 'settled') return { put: [withoutPending(shown)] };
        if (decision.step !== 'rewrite') return 'changed';
        const put = await rewrite(vault, shown, decision.product);
        // 写真が多すぎるときは、選んだ結果を残して、書類を消してもらう
        return put.pending?.refused === 'too-large' ? 'too-large' : { put: [put] };
      }),

    /** サーバーからなくなっていた製品を、登録し直す */
    registerAgain: (id: string, seen: string): Promise<WriteProblem | null> =>
      settle(id, seen, async (shown, _shelved, shelf) => {
        if (!canChange(shelf)) return 'view-only';
        const { vault } = shelf;
        const mine = editable(latestOf(shown));
        if (!mine) return 'locked';
        const product = withDeletion(withShownQuotes(mine, withPrices(shelf, id, mine)), null);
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
      if (!canChange(shelf)) return 'view-only';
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
        const received = await receive({ fresh: true, sends: true });
        return received?.problems.get(shelf.vault.id) ?? 'changed';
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

    /** いま画面に出している、まだ送っていない分の、中身の印。捨てるときに渡す */
    openedRevisions: (): readonly string[] =>
      opened
        ? [
            ...waitingIn(opened).flatMap(({ shown }) =>
              shown.pending ? [contentMark(shown.pending)] : [],
            ),
            ...[...opened.adopted.values()].flatMap(({ revisions }) => revisions),
          ]
        : [],

    /** この端末に残っている送信待ちを、人ごとに数える。鍵がなくても数えられる */
    async unsent(): Promise<readonly UnsentGroup[]> {
      return unsentGroups(await store.unsent());
    },

    /**
     * 選んだ保管庫の、消したもののほかを、すべて書き出す。まだ送っていない分も入る
     * @param chosen 名前は、フォルダの名前にする。渡さなければ、開いている保管庫のすべて
     */
    exportAll(chosen?: readonly { readonly id: string; readonly name: string }[]): Exporting {
      const mine = opened;
      const ids = mine?.shelves.map(({ vault }) => vault.id) ?? [];
      const kindIn = (id: string) =>
        id === mine?.account.vaults[0]?.id ? ('personal' as const) : ('shared' as const);
      const vaults = chosen ?? ids.map((id) => ({ id, name: VAULT_NAMES[kindIn(id)] }));
      return exportProducts(
        vaults.map(({ id, name }) => ({
          name,
          kind: kindIn(id),
          items: ids.includes(id)
            ? state.entries.filter((entry) => entry.vaultId === id && !isDeleted(entry))
            : null,
        })),
        now(),
        fileReader(),
      );
    },

    /** 1 つの書類を書き出す。開けなければ、その理由を返す */
    async exportDocument(productId: string, documentId: string): Promise<SavedFile | WriteProblem> {
      const product = state.entries.find(({ id }) => id === productId)?.product;
      const document = product && documentsInUse(product).find(({ id }) => id === documentId);
      if (!document) return 'changed';
      const contents: Bytes[] = [];
      for (const file of document.files) {
        const found = await openFile(productId, file);
        if (found.status === 'failed') return found.problem;
        contents.push(found.bytes);
      }
      return documentFile(product, document, contents, now());
    },

    /** 開いているアカウントの、まだ送っていない分を書き出す */
    exportOpened: (): Exporting => {
      const mine = opened;
      const items = (mine ? waitingIn(mine) : []).flatMap(({ vaultId, shown }) => {
        const { id, pending } = shown;
        if (!pending) return [];
        const waiting = new Set(pending.files.map((file) => file.id));
        const product = latestOf(shown)?.product;
        const shelf = mine?.shelves.find(({ vault }) => vault.id === vaultId);
        return [
          {
            ...{ id, vaultId },
            product: (product && shelf ? withPrices(shelf, id, product) : product) ?? null,
            // 前から端末にあった分も、同じ中身を引き継いでいる
            revisions: [contentMark(pending), mine?.adopted.get(id)?.revisions ?? []].flat(),
            includes: (file: ProductFile) => waiting.has(file.id),
          },
        ];
      });
      const vaults = byVault(mine?.account.vaults.map(({ id }) => id) ?? [], items);
      return exportProducts(vaults, now(), (id, file) => documents.openHeld(id, file));
    },

    /** 残っている鍵で開いて、書き出す */
    async exportLeft(accountId: string, vaults: readonly OpenedVault[]): Promise<Exporting> {
      // 壊れた鍵があっても、ほかの保管庫の分は書き出す
      const found = await Promise.allSettled(vaults.map(recordVault));
      const keys = new Map(
        found.flatMap((each) =>
          each.status === 'fulfilled' ? [[each.value.id, each.value] as const] : [],
        ),
      );
      const left = (await store.unsent()).filter((unsent) => unsent.accountId === accountId);
      const shelves = new Map<string, FileShelf>();
      const items = await Promise.all(
        left.map(async ({ id, vaultId, pending }) => {
          const vault = keys.get(vaultId);
          const opened = vault ? await openRecord(vault, id, pending.next ?? pending.mine) : null;
          const place = { accountId, vaultId };
          const memory = createMemoryFiles();
          shelves.set(id, createFileShelf(store, place, { memory, kept: () => true, now }));
          const waiting = new Set(pending.files.map((file) => file.id));
          return {
            ...{ id, vaultId },
            product: opened?.product ?? null,
            revisions: [contentMark(pending)],
            includes: (file: ProductFile) => waiting.has(file.id),
          };
        }),
      );
      const groups = byVault(
        vaults.map(({ id }) => id),
        items,
      );
      return exportProducts(groups, now(), async (id, file) => {
        const bytes = await shelves
          .get(id)
          ?.open(file)
          .catch(() => null);
        return bytes && isViewable(file.type, bytes) ? bytes : null;
      });
    },

    /** 本人が決めた。見せた送信待ちを、端末から消す */
    discardLeft: (accountId: string, revisions: readonly string[]): Promise<void> =>
      store.discard(accountId, revisions),
  };
}

/** 自分の側の理由で取りに行けなかった後の間隔。待っても変わらないものは、つながり直すか、開き直すまで待つ */
function manualDelay(problem: WriteProblem, failures: number): number {
  if (problem === 'file-storage-full' || LONG_WAITS.some((code) => code === problem)) {
    return DAILY_LIMIT_DELAY;
  }
  const isRetried = RETRIED.some((code) => code === problem);
  return isRetried ? (MANUAL_DELAYS[failures - 1] ?? DAILY_LIMIT_DELAY) : Infinity;
}

/** 「端末に置く」を選んだ書類を、また取りに行くまでの間隔 */
function placeDelay(problem: PlaceProblem): number {
  // 空きが足りないときは、選び直すか、つながり直すか、開き直すまで待つ
  if (problem === 'not-kept' || problem === 'given-up' || !RETRIED.includes(problem)) {
    return Infinity;
  }
  return LONG_WAITS.includes(problem) ? DAILY_LIMIT_DELAY : PLACE_DELAY;
}

/** 完全に消える日時。まだ分からなければ null */
export const purgedAt = ({ deletedAt }: ProductEntry): number | null =>
  deletedAt === null ? null : deletedAt + DELETED_LIFETIME;

/** 鍵が替わったときも、開き直す */
function sameAccount(a: LibraryAccount, b: LibraryAccount): boolean {
  const key = ({ accountId, remembered, vaults, ended = [] }: LibraryAccount) =>
    JSON.stringify([
      ...[accountId, remembered],
      vaults.map(({ id, keyVersion, previous = [] }) => [
        ...[id, keyVersion],
        previous.map((held) => held.keyVersion),
      ]),
      ended.map(({ id }) => id),
    ]);
  return key(a) === key(b);
}
