import {
  accepts,
  type Conflict,
  kindOf,
  type NewerProduct,
  type Product,
  type ProductDocument,
  itemsToCheck,
} from '@torisetsu/domain/library';
import type { LibraryErrorCode, OnDevice, Preferences, RefusedCode } from './ports.ts';
import type { Leftover } from './leaving.ts';
import type { VaultPerson, VaultProfile } from './profile.ts';
export type { VaultPerson };
import type { LostDocument, Progress } from './sender.ts';

/** まだサーバーに書けたことを確かめていない変更の、いまの様子 */
export type Waiting =
  /** つながったら送る */
  | { readonly step: 'send'; readonly seen: string }
  /** 変更が重なった。残すほうを選んでもらうまで送らない */
  | ({ readonly step: 'choose' } & Overlap)
  /** 別の保管庫へ移されている */
  | {
      readonly step: 'moved';
      readonly how: MovedHow;
      /** 移した先。まだ聞けていないか、入っていなければ null */
      readonly vault: VaultChoice | null;
      readonly seen: string;
    }
  /** サーバーからなくなっている。登録し直すか、捨てるかを選んでもらう */
  | { readonly step: 'gone'; readonly seen: string }
  /** この画面が知らない項目が重なった */
  | { readonly step: 'update-required'; readonly seen: string }
  /** 送り直しても変わらない理由で断られた */
  | { readonly step: 'refused'; readonly reason: RefusedCode; readonly seen: string };

/**
 * 別の保管庫へ移されたものの、送っていない変更をどうするか
 * - `follow`: 移した先の「変更の重なり」でまとめる
 * - `wait`: 移した先を、まだ受け取っていない
 * - `confirm`: 元では見られなかった人が見られる所なので、確かめてもらう
 * - `open`: 移した先に入っているが、この端末でまだ鍵を開いていない
 * - `lost`: 移した先を開けないか、見るだけ
 */
export type MovedHow = 'follow' | 'wait' | 'confirm' | 'open' | 'lost';

export interface Overlap {
  /**
   * 相手がどこのものか
   * - `device`: ほかの端末の変更
   * - `server`: サーバーが前の時点に戻されたか、送った結果を確かめられなかった
   * - `screen`: 入力している間に、ほかの画面か端末で変わった
   */
  readonly origin: 'device' | 'server' | 'screen';
  readonly conflicts: readonly Conflict[];
  readonly mine: Product;
  readonly theirs: Product;
  /** 見せた内容の印。選ぶ間に変わっていたら、選んだものを使わずに見せ直す */
  readonly seen: string;
}

/** 画面に出す、1 つの製品 */
export interface ProductEntry {
  readonly id: string;
  readonly vaultId: string;
  /** サーバーから受け取った版。まだサーバーになければ 0 */
  readonly version: number;
  /** 版を受け取ったときの、サーバーの世代 */
  readonly generation: number;
  /** 送っていない変更があれば、自分の値 */
  readonly product: Product | NewerProduct;
  /**
   * 直せない理由。
   * - `newer`: 新しい画面が書いた
   * - `unread`: この後の変更を、まだ読めていない
   */
  readonly locked: 'newer' | 'unread' | null;
  /** 消した日時 (サーバーの時計)。消していないか、まだ分からなければ null */
  readonly deletedAt: number | null;
  /** 入れた人のアカウントの ID。自分が入れて、まだ受け取っていなければ null。分からなければ undefined */
  readonly createdBy: string | null | undefined;
  /** 消した書類のうち、もう戻せないと分かっているもの */
  readonly expired: readonly ProductDocument[];
  /** 送っていない変更がなければ null */
  readonly waiting: Waiting | null;
  /** まだ送っていないファイルの ID */
  readonly unsentFiles: readonly string[];
}

/** 共有の保管庫について、サーバーに聞いたこと */
export interface VaultAccess extends VaultProfile {
  /** 受け取りも送りもしない */
  readonly paused: boolean;
}

/** 開いている保管庫。共有のものは、まだ聞けていなければ、名前も人も分からず、できることは止めない */
export interface VaultChoice extends VaultProfile {
  readonly id: string;
  /** 自分だけが見られる */
  readonly isPersonal: boolean;
}

/** 新しく登録できる保管庫 */
export const writableVaults = (vaults: readonly VaultChoice[]): readonly VaultChoice[] =>
  vaults.filter(({ canChange }) => canChange);

/** 同じ保管庫の製品にもう入れてある設置場所。同じものは 1 つにする */
export const placesIn = (
  entries: readonly ProductEntry[],
  vaultId: string | undefined,
): readonly string[] =>
  [
    ...new Set(
      entries.flatMap((entry) => {
        const { place } = entry.product;
        const isUsed =
          entry.vaultId === vaultId && !isDeleted(entry) && accepts(kindOf(entry.product), 'place');
        return isUsed && place !== undefined ? [place.trim()] : [];
      }),
    ),
  ].sort((a, b) => a.localeCompare(b, 'ja'));

export const vaultOf = (
  { vaults }: Pick<LibraryState, 'vaults'>,
  { vaultId }: Pick<ProductEntry, 'vaultId'>,
): VaultChoice | undefined => vaults.find(({ id }) => id === vaultId);

/**
 * 記録を入れた人。まだサーバーから受け取っていなければ、自分。その人がもういなければ、サーバーが
 * 数え直した先の人 (docs/stage-5.md の「使用量」)
 * @returns 入れた人か、見られる人が、まだ分からなければ null
 */
export function creatorOf(
  { createdBy }: Pick<ProductEntry, 'createdBy'>,
  { people }: Pick<VaultChoice, 'people'>,
): VaultPerson | null {
  if (createdBy === undefined) return null;
  return (
    people.find(({ accountId, isSelf }) =>
      createdBy === null ? isSelf : accountId === createdBy,
    ) ??
    people.find(({ isOwner }) => isOwner) ??
    people.find(({ canChange }) => canChange) ??
    people[0] ??
    null
  );
}

/**
 * すぐに完全に消してよいか。断るのはサーバーで、ほかの人の書類が付いているかは、頼むまで分からない
 */
export const canErase = (entry: Pick<ProductEntry, 'createdBy'>, vault: VaultChoice): boolean =>
  vault.canChange &&
  (vault.isPersonal || vault.isOwned || creatorOf(entry, vault)?.isSelf !== false);

/**
 * 別の保管庫へ移してよいか。オーナーのいない保管庫では、編集できる人なら、だれが入れたものでも移せる。
 * `canErase` と同じく、断るのはサーバー
 */
export const canMove = (entry: Pick<ProductEntry, 'createdBy'>, vault: VaultChoice): boolean =>
  canErase(entry, vault) ||
  (vault.canChange && vault.people.length > 0 && !vault.people.some(({ isOwner }) => isOwner));

/** はじめに選んでおく保管庫。自分だけの保管庫を開けなければ、選んでもらう */
export const defaultVault = (
  vaults: readonly VaultChoice[],
  lastVault: string | null,
): VaultChoice | null =>
  vaults.find(({ id }) => id === lastVault) ?? vaults.find(({ isPersonal }) => isPersonal) ?? null;

/** 絞っている保管庫。1 つしかないか、いまは開けなければ、絞らない */
export const shownVaultOf = ({
  vaults,
  shownVault,
}: Pick<LibraryState, 'vaults' | 'shownVault'>): VaultChoice | null =>
  vaults.length > 1 ? (vaults.find(({ id }) => id === shownVault) ?? null) : null;

/** 先に、送っていない変更をどうするかを決めてもらう */
export const waitsForChoice = ({ waiting }: Pick<ProductEntry, 'waiting'>): boolean =>
  waiting !== null && waiting.step !== 'send';

export interface LibraryState extends Preferences {
  /**
   * - `closed`: アカウントが開いていない
   * - `opening`: 端末の控えを開いている
   * - `unavailable`: 製品の機能が切になっている
   */
  readonly status: 'closed' | 'opening' | 'open' | 'unavailable';
  /** 「消したもの」も入る */
  readonly entries: readonly ProductEntry[];
  /** 1 度は最後まで受け取った。まだなら、製品がないとは言えない */
  readonly complete: boolean;
  /** 別の保管庫へ移した記録の ID → 移した先の、この端末で開ける記録の ID */
  readonly movedIds: ReadonlyMap<string, string>;
  readonly receiving: boolean;
  /** 最後に受け取ろうとしたときの失敗 */
  readonly problem: LibraryErrorCode | null;
  /** 読めない変更の数 */
  readonly unread: number;
  /** まだ送っていない変更の数。開けないものも数える */
  readonly unsent: number;
  /** もう入っていない保管庫に残った、送っていない変更。`unsent` にも数える */
  readonly leftovers: readonly Leftover[];
  /** いま送っている書類の、進み具合 */
  readonly progress: Progress | null;
  /** 最後に送ろうとしたときの失敗 */
  readonly sendProblem: LibraryErrorCode | null;
  /** サーバーにも端末にも残っていなくて、外した書類。本人が閉じるまで出す */
  readonly lost: readonly LostDocument[];
  /** この端末にあるファイルと、「端末に置く」を選んだ製品。端末に置けないなら空 */
  readonly device: OnDevice;
  /** 選んだ製品の書類を、最後に取りに行ったときの失敗。`not-kept` は、端末の空きが足りない */
  readonly placeProblem: LibraryErrorCode | 'not-kept' | 'given-up' | null;
  /** 説明書を取りに行っている製品の ID */
  readonly fetchingManual: string | null;
  /** 説明書を、自分の側の理由で取ってこられずに待っている */
  readonly manualProblem: WriteProblem | null;
  /** 開いている保管庫。はじめのものが、自分だけの保管庫。「見るだけ」のものも入る */
  readonly vaults: readonly VaultChoice[];
  /** 登録や編集を端末に残せる。false なら、送る前に画面を閉じると消える */
  readonly kept: boolean;
  /** 端末に控えを置けない。画面を閉じるまで、メモリだけで使う */
  readonly storageFailed: boolean;
}

export const CLOSED: LibraryState = {
  status: 'closed',
  entries: [],
  complete: false,
  movedIds: new Map(),
  receiving: false,
  problem: null,
  unread: 0,
  unsent: 0,
  leftovers: [],
  progress: null,
  sendProblem: null,
  lost: [],
  device: { placed: new Map(), files: new Map() },
  placeProblem: null,
  fetchingManual: null,
  manualProblem: null,
  vaults: [],
  shownVault: null,
  lastVault: null,
  holders: [],
  assetFilter: {},
  countsBenefits: true,
  stacksBenefits: true,
  kept: false,
  order: 'deadline',
  storageFailed: false,
};

/** まとめて移した結果 */
export interface MoveResult {
  readonly moved: number;
  /** 移せずに残ったものの ID */
  readonly left: readonly string[];
  /** はじめに移せなかった理由 */
  readonly problem: WriteProblem | null;
}

/** 書けなかった理由 */
export type WriteProblem =
  | LibraryErrorCode
  /** 見せていた内容が、もう変わっていた。新しい内容を見て、もう一度決めてもらう */
  | 'changed'
  /** 前の内容に戻すと、いまの決まりに合わない */
  | 'not-undone'
  /** 端末に書けなかった。何も変えていない */
  | 'not-kept'
  /** 先に、重なった変更のどちらを残すかを選ぶ */
  | 'undecided'
  /** 先に、送っていない変更を送る */
  | 'unsent'
  /** 切れると知らせていない対象が、移す先に見つからない */
  | 'target-not-arrived'
  /** 直せないもの (ProductEntry の locked) */
  | 'locked'
  | 'too-large'
  | 'too-many-files'
  | 'too-many-links'
  | 'too-many-deadlines'
  | 'too-many-payments'
  | 'too-many-history'
  /** 直すと、見えているほかの記録と同じになる */
  | 'same-history'
  /** ローンの返済に、ドルの金額を入れた */
  | 'dollar-loan'
  /** 買った記録がいっぱいで、残っているどれよりも古い */
  | 'too-old'
  /** 家にある量の記録がいっぱいで、残っているどれよりも古い */
  | 'too-old-stock'
  /** メンテのやることの数 */
  | 'too-many-care'
  /** メンテの記録がいっぱいで、足しても、すぐに外れる古い日付 */
  | 'too-old-care'
  /** 残高の記録がいっぱいで、残っているどれよりも古い */
  | 'too-old-balance'
  /** 資産の持ち分の数 */
  | 'too-many-lots'
  /** 持っている数より多く売ったことになる */
  | 'not-enough'
  /** 持ち分を買った日か、精錬分割した日より前の売買 */
  | 'before-start'
  /** まとめた古い売買の途中に入る日 */
  | 'in-folded'
  /** 積立と再投資の、まだ記録していない前の設定が多すぎる */
  | 'too-many-terms'
  /** それより前の日の、積立か再投資の値段が、まだ入っていない */
  | 'earlier-first'
  /** 決算日なのに、分配金の額がない */
  | 'needs-distribution'
  /** 積立の額で 1 口も買えない値段 */
  | 'no-units'
  /** 後で精錬分割した分の、取得額が変わる */
  | 'split-later'
  /** 精錬分割の日より後に、実際の数に合わせてある */
  | 'adjusted-later'
  /** 精錬分割した持ち分に買い足す */
  | 'split-lot'
  /** 重さの違うバーを買い足す */
  | 'other-weight'
  /** 売買のある持ち分の、重さを変える */
  | 'traded-weight'
  /** 買った日が、売買より後になる */
  | 'traded-before'
  /** 同じ日の株式分割が、もうある */
  | 'split-exists'
  /** 近い日付の株式分割が、もうある */
  | 'split-close'
  /** 株式分割の数 */
  | 'too-many-splits'
  /** 入れた数が、比率から求めた数と離れている */
  | 'far-count'
  /** 株式分割の後の売りが、持っている数より多くなる */
  | 'split-not-enough'
  /** まとめた古い売買の途中の日の、株式分割 */
  | 'split-in-folded'
  /** 配当の予定の数 */
  | 'too-many-dividends'
  /** 入った配当の記録がいっぱいで、残っているどれよりも古い */
  | 'too-old-dividend'
  /** 株主優待の数 */
  | 'too-many-benefits'
  /** 値段がいっぱいで、足しても、すぐに間引かれる古い日付 */
  | 'too-old-quote'
  /** 次の期限が、いまの期限より後でない */
  | 'not-later'
  /** 開いた中身が、記録と違うか、受け付けない形式 */
  | 'broken-file'
  /** ほかで変わった内容とまとめると、読めない形の記録になる。何も変えていない */
  | 'unreadable'
  /** 入力が、製品の決まりに合わない */
  | 'invalid';

/** 人に決めてもらうまで、送らない変更がある。移した先を受け取れば送れるものは、待つだけ */
export const needsDecision = ({ waiting }: Pick<ProductEntry, 'waiting'>): boolean =>
  waiting !== null &&
  waiting.step !== 'send' &&
  !(waiting.step === 'moved' && ['follow', 'wait'].includes(waiting.how));

export const isDeleted = ({ product }: ProductEntry): boolean => product.deletedAt !== undefined;

/** 手放した製品。消したものは、手放していても「消したもの」にだけ出す */
export const isDisposed = (entry: ProductEntry): boolean =>
  !isDeleted(entry) && entry.product.disposedOn !== undefined;

/** エージェントが入れて、まだ人が確かめていないものがある。いつもの値段と残高だけなら、頼まない */
export const isUnchecked = ({ product }: ProductEntry): boolean => itemsToCheck(product).length > 0;

/** 確かめてもらうもの。「見るだけ」の人は確かめられないので、頼まない */
export const needsCheck = (state: Pick<LibraryState, 'vaults'>, entry: ProductEntry): boolean =>
  isUnchecked(entry) && vaultOf(state, entry)?.canChange !== false;

/** ふだんの一覧と期限に出す製品 */
export const isInUse = ({ product }: ProductEntry): boolean =>
  product.deletedAt === undefined && product.disposedOn === undefined;
