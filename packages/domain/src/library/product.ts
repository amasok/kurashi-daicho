import { type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import { MAX_AGENT_NAME_LENGTH } from '../agent/index.ts';
import type { Currency } from '../currency/index.ts';
import { isKnownFormat } from './currency.ts';
import { isLinkUrl } from './link-url.ts';

/** 記録の形の版。ファイルを指す場所や、種類の値を足すときは、必ず上げる。ドル建ての資産だけは 2、ドルの支払いがあれば 4 (`formatOf`) */
export const PRODUCT_FORMAT = 1;

/** 1 つの製品に付けられるファイルの数。断るのはサーバー */
export const MAX_FILES = 40;
/** 1 つの保管庫の記録の数。「消したもの」は数え、完全に消した印は数えない */
export const MAX_PRODUCTS = 2_000;
/**
 * 1 つの製品に貼れるリンクの数。足すときだけ断る。
 * 2 台で足したものをまとめて超えても、記録は読めなければならないので、読むときは断らない
 */
export const MAX_LINKS = 20;
/** 1 つのファイルの大きさの上限 (バイト)。断るのはサーバー */
export const MAX_FILE_BYTES = 30_000_000;

/** 消していない記録の、暗号文の上限 (バイト)。サーバーが断る 32 KiB より小さくし、消す印の分を空けておく */
export const MAX_LIVE_RECORD_BYTES = 31 * 1024;

/** 消した製品と書類を戻せる長さ (ミリ秒)。過ぎたら、サーバーが完全に消す */
export const DELETED_LIFETIME = 30 * 24 * 60 * 60_000;

/** 名前・メーカー・型番・呼び名・設置場所の長さの上限 */
export const MAX_TEXT_LENGTH = 100;
/** メモの長さの上限 */
export const MAX_NOTE_LENGTH = 2000;
/** 一覧に出す小さな JPEG の大きさの上限 (バイト)。記録と一緒に、すべての端末が受け取る */
export const MAX_THUMBNAIL_BYTES = 4096;
/** 購入価格の上限 (円) */
export const MAX_PRICE = 999_999_999;
/** 保証の長さの上限 (月) */
export const MAX_WARRANTY_MONTHS = 1200;
// 次の 4 つと、足した項目の文の長さ、買った記録の上限は、リンクの数と同じく、足すときだけ見る
/** 1 つの記録に入れられる保証の数。名前・メーカー・型番を 20 個とも長く入れても、記録の大きさの半分に収まる */
export const MAX_WARRANTIES = 20;
/** 保証の名前・メーカー・型番の長さの上限 */
export const MAX_WARRANTY_TEXT_LENGTH = 40;
/** 保証の、対象になるものと連絡先の長さの上限 */
export const MAX_WARRANTY_TERMS_LENGTH = 100;
/** 注文番号の長さの上限。購入先は `MAX_SHOP_LENGTH` */
export const MAX_ORDER_NUMBER_LENGTH = 40;
/** 1 つの契約か消耗品に付けられる対象の数 */
export const MAX_TARGETS = 10;
/** 1 つの記録に入れられる期限の数 */
export const MAX_DEADLINES = 20;
/** 1 つの記録に入れられる支払いの数 */
export const MAX_PAYMENTS = 10;
/** 1 つの記録に入れられる、更新と金額の記録の数 */
export const MAX_HISTORY = 60;
/** 1 つの記録に入れられる、買った記録の数。超えたら、古いものから外す */
export const MAX_PURCHASES = 100;
/** 買った量と、標準の量の上限と下限 */
export const MAX_QUANTITY = 999_999;
export const MIN_QUANTITY = 0.001;
/** 1 つの記録に入れられる、家にある量の記録の数。超えたら、古いものから外す。記録の大きさに収まる数 */
export const MAX_STOCKS = 12;
/** 量の単位、買った店、買った記録のメモの長さの上限。100 回分が、記録の大きさに収まるように短くする */
export const MAX_UNIT_LENGTH = 10;
export const MAX_SHOP_LENGTH = 40;
export const MAX_PURCHASE_NOTE_LENGTH = 100;
/** 1 つの記録に入れられる、メンテのやることの数 */
export const MAX_CARE_TASKS = 12;
/** 1 つの記録に入れられる、メンテをやった記録の数。超えたら、古いものから外す (`care-limit.ts`) */
export const MAX_CARE_RECORDS = 30;
/** やることの名前の長さの上限。店とメモは、買った記録と同じ */
export const MAX_CARE_NAME_LENGTH = 40;
/** メンテの間隔の上限。どちらも 10 年 */
export const MAX_CARE_EVERY = { week: 520, month: 120 } as const;
/** メンテの間隔にする距離と、走行距離の上限 (km) */
export const MAX_CARE_DISTANCE = 999_999;
export const MAX_ODOMETER = 9_999_999;
/** 車両情報の、文と、量 (L) の上限 */
export const MAX_VEHICLE_TEXT_LENGTH = 40;
export const MAX_LITERS = 999;
/** 1 つの記録に入れられる、給油の数。超えたら、古いものを年ごとの合計にまとめる (`fuel-fold.ts`) */
export const MAX_FILLS = 30;
/** 大きさの上限を超えるときに、まとめずに残す給油の数 */
export const MIN_FILLS = 10;
/** まとめた給油のうち、ID を残しておく数 */
export const MAX_FOLDED_FILLS = 30;
/** 1 つの資産に入れられる持ち分の数 */
export const MAX_LOTS = 20;
/** 1 つの資産に入れられる値段と、1 つの口座に入れられる残高の数。超えたら、古いものを間引く (`quote-limit.ts`) */
export const MAX_QUOTES = 40;
/** 残高の上限 (円) */
export const MAX_BALANCE = 9_999_999_999;
/** 資産の、名前・口座・セクター・地域・店などの長さの上限 */
export const MAX_ASSET_TEXT_LENGTH = 40;
/** 会社のことの長さの上限 */
export const MAX_PROFILE_LENGTH = 400;
/** 持ち分の数 (株・口・本) と、金の 1 本の重さ (g) の上限 */
export const MAX_HOLDING = 9_999_999_999;
export const MAX_BAR_WEIGHT = 99_999;
/** 1 つの資産に入れられる、配当の予定の数。毎月の分 */
export const MAX_DIVIDENDS = 12;
/** 1 つの資産に入れられる、実際に入った配当の数。超えたら、古いものから外す */
export const MAX_DIVIDEND_RECORDS = 40;
/** 1 つの株に入れられる、株主優待の数と、株数ごとの段階の数と、メモの長さ */
export const MAX_BENEFITS = 8;
export const MAX_BENEFIT_STEPS = 6;
export const MAX_BENEFIT_NOTE_LENGTH = 100;
/** 1 つの資産に入れられる、売買の記録の数。超えたら、古いものを合計にまとめる (`trade-fold.ts`) */
export const MAX_TRADES = 60;
/** 株式分割の比率の、それぞれの側の上限 */
export const MAX_SPLIT_RATIO = 10_000;
/** 1 つの銘柄に入れられる、株式分割と併合の数 */
export const MAX_STOCK_SPLITS = 10;
/** 大きさの上限を超えるときに、まとめずに残す売買の数 */
export const MIN_TRADES = 12;
/** まとめた売買のうち、ID と値を残しておく数 */
export const MAX_FOLDED_TRADES = 30;
/** それより前にまとめた売買のうち、ID だけを残しておく数。並びの上限と同じにし、1 度に全部まとめても残す */
export const MAX_FOLDED_TRADE_IDS = 60;
/** 1 つの持ち分に残す、積立と再投資の設定の数。替える前のものも、まだ記録していない月があれば残す */
export const MAX_TERMS = 6;
/** 配当性向の上限 (%) */
export const MAX_PAYOUT_RATIO = 9_999;
/** 違約金と、更新のメモの長さの上限 */
export const MAX_SHORT_NOTE_LENGTH = 200;
/** 期限の長さと、支払いの周期の上限 (月) */
export const MAX_PERIOD_MONTHS = 1200;

export type WarrantyType = 'maker' | 'extended';
export const DOCUMENT_TYPES = ['manual', 'warranty', 'receipt', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export type FileType = 'pdf' | 'jpeg';

/** 終わりは、長さ (月) か、終わりの日のどちらかで持つ */
export type Warranty = {
  readonly id: string;
  readonly type: WarrantyType;
  /** 「パネル」「パワーコンディショナ」など、どの機材の保証か。画面に出すときは `warrantyName` */
  readonly name?: string;
  /** 製品のものと違うときの、機材のメーカーと型番 */
  readonly maker?: string;
  readonly model?: string;
  /** 対象になるもの。「部品と出張費。消耗部品は除く」 */
  readonly covers?: string;
  /** 連絡先。電話番号か URL か、窓口の名前。文字として出す */
  readonly contact?: string;
  /** なければ、製品の購入日から数える */
  readonly startsOn?: CalendarDate;
  /** 何日前に知らせるか。[] は知らせない。なければ初めの値 */
  readonly notice?: readonly number[];
} & (
  | { readonly months: number; readonly endsOn?: never }
  | { readonly endsOn: CalendarDate; readonly months?: never }
);

export interface ProductFile {
  readonly id: string;
  /** ファイルの鍵 (32 バイトの base64url) */
  readonly key: string;
  readonly type: FileType;
  /** 元の大きさ (バイト) */
  readonly size: number;
  readonly pages: number;
}

export interface ProductDocument {
  readonly id: string;
  readonly type: DocumentType;
  readonly name: string;
  readonly files: readonly ProductFile[];
  /** 端末の時計での、消した日時 (ミリ秒)。ずれていることがあるので、期限の判断には使わない */
  readonly deletedAt?: number;
  /** エージェントが渡した URL から、端末が取ってきたものなら、その URL */
  readonly sourceUrl?: string;
  /** どの保証のものか。その保証がなければ、どれのものでもない。読むときは `warrantyOf` を使う */
  readonly warrantyId?: string;
}

/** よそに置いてある書類への、リンク。先のものは、アプリに写さず、取りにも行かない */
export interface ProductLink {
  readonly id: string;
  readonly type: DocumentType;
  readonly name: string;
  /** `https:` だけ。`isLinkUrl` に合うもの */
  readonly url: string;
  /** 書類の `warrantyId` と同じ */
  readonly warrantyId?: string;
}

/** 期限。範囲を外れた値の扱いは `deadlines.ts` */
export interface Deadline {
  readonly id: string;
  /** 「車検」「免許」 */
  readonly name: string;
  /** `renew` (手続きして更新する)・`auto` (自動で続く)・`end` (終わるだけ)。知らない値も読む */
  readonly action: string;
  readonly dueOn: CalendarDate;
  /** 次までの長さ。`end` にはない */
  readonly months?: number;
  /** 何日前に知らせるか。[] は知らせない。なければ初めの値 */
  readonly notice?: readonly number[];
}

/** 続く支払い。金額は持たず、`history` から求める */
export interface Payment {
  readonly id: string;
  /** 「任意保険」「月額」 */
  readonly name: string;
  /** 更新と一緒に払うものなら、その期限 */
  readonly deadlineId?: string;
  readonly stoppedOn?: CalendarDate;
  readonly loan?: Loan;
}

/**
 * ローンの返済なら、ある日の残高と金利。返済額と間隔は、金額の記録から取る。計算と、範囲を外れた値の扱いは `loan.ts`
 */
export interface Loan {
  /** 残高 (円) */
  readonly balance: number;
  /** いつの時点の残高か。この日の返済は、もう済んだものとする */
  readonly on: CalendarDate;
  /** 年利。小数の誤差を避けるため、0.001 % を 1 とする整数。1.3 % なら 1300 */
  readonly rate: number;
}

/** 更新の記録と、金額の記録。更新と一緒に金額が変われば、1 つに両方を入れる */
export interface HistoryEntry {
  readonly id: string;
  /** 更新した日か、金額が変わった日 */
  readonly on: CalendarDate;
  readonly deadlineId?: string;
  readonly previousDueOn?: CalendarDate;
  readonly paymentId?: string;
  /** 税込み。`currency` の通貨で、ドルなら小数 2 桁まで */
  readonly amount?: number;
  /** `amount` の通貨。円なら入れない。契約だけ */
  readonly currency?: Currency;
  /** 何か月ごとに払うか */
  readonly every?: number;
  readonly note?: string;
}

/** 契約か消耗品の対象。製品・車・家か、契約なら人 (`contract-target.ts`) */
export interface ContractTarget {
  /** 同じ保管庫の記録の ID */
  readonly id: string;
  /** 人だけ `person`。ほかの種類には入れない。人を見せていないエージェントに、対象を開かずに隠すため */
  readonly kind?: string;
}

/** 消耗品の、1 回に買う標準の量。「1.5 kg」「20 本」 */
export interface Standard {
  readonly quantity: number;
  readonly unit?: string;
}

/** 買った記録。範囲を外れた値の扱いは `purchases.ts` */
export interface Purchase {
  readonly id: string;
  readonly on: CalendarDate;
  /** 払った額。税込みの円 */
  readonly price?: number;
  /** 買った量。省いたときは、そのときの標準の量を書き込んである */
  readonly quantity?: number;
  readonly unit?: string;
  readonly shop?: string;
  readonly note?: string;
}

/** 数えた日の終わりに、家にある量。範囲を外れた値の扱いは `stocks.ts` */
export interface Stock {
  /** `careId` で作る、短い ID */
  readonly id: string;
  readonly on: CalendarDate;
  /** なくなっていれば 0 */
  readonly quantity: number;
  readonly unit?: string;
  /** 買った記録より多く残っていて、人が「そのまま」にした量 */
  readonly extra?: number;
}

/** 定期メンテの、やること。範囲を外れた値の扱いは `care.ts` */
export interface CareTask {
  /** `careId` で作る、短い ID */
  readonly id: string;
  /** 「オイル交換」「換気扇」 */
  readonly name: string;
  /** 何週か何か月ごとか。`unit` は `week`・`month`。知らない値も読む */
  readonly every?: number;
  readonly unit?: string;
  /** 何 km ごとか。車だけ。両方あれば、早いほう */
  readonly distance?: number;
  /** 何日前に知らせるか。[] は知らせない。なければ初めの値 */
  readonly notice?: readonly number[];
}

/** メンテをやった記録 */
export interface CareRecord {
  /** `careId` で作る、短い ID */
  readonly id: string;
  readonly taskId: string;
  readonly on: CalendarDate;
  /** 払った額。税込みの円 */
  readonly price?: number;
  readonly shop?: string;
  /** そのときの走行距離 (km)。車だけ */
  readonly odometer?: number;
  readonly note?: string;
}

/** 車両情報。購入日・購入金額・メーカー・型番は、ほかの種類と同じ所に置く */
export interface Vehicle {
  /** 初度登録の年月。`2026-03` */
  readonly firstRegistered?: string;
  readonly grade?: string;
  readonly color?: string;
  /** 買ったときの走行距離 (km) */
  readonly odometer?: number;
  /** `FUEL_TYPES` の値。知らない値も読む */
  readonly fuel?: string;
  /** タンクの容量 (L) */
  readonly tank?: number;
  readonly tire?: string;
  /** オイルの粘度。「0W-20」 */
  readonly oil?: string;
  /** オイルの量 (L) */
  readonly oilQuantity?: number;
  readonly battery?: string;
  readonly wiper?: string;
}

/**
 * ナンバーと車台番号。エージェントには見せず、書かせない。`Vehicle` と分けて置き、サーバーは、記録を開いた
 * 所で、この項目ごと外す (docs/care.md の「番号を、エージェントに出さない」)
 */
export interface VehicleNumbers {
  readonly plate?: string;
  readonly chassis?: string;
}

/** 給油。範囲を外れた値の扱いは `fuel.ts` */
export interface Fill {
  /** `careId` で作る、短い ID */
  readonly id: string;
  readonly on: CalendarDate;
  /** 払った額。税込みの円 */
  readonly price?: number;
  /** 入れた量 (L) */
  readonly quantity?: number;
  /** そのときの走行距離 (km) */
  readonly odometer?: number;
  /** 満タンでなければ true。満タンなら入れない */
  readonly partial?: boolean;
  readonly shop?: string;
  readonly note?: string;
  /** 日付・金額・量を直したことがあれば true。まとめるときに、値も残す */
  readonly edited?: boolean;
}

/** まとめた給油の、年ごとの合計 */
export interface FuelYear {
  readonly year: number;
  readonly count: number;
  /** 円 */
  readonly price: number;
  /** L */
  readonly quantity: number;
  /** いちばん小さい走行距離と、いちばん大きい走行距離 (km) */
  readonly from?: number;
  readonly to?: number;
}

/** まとめた給油。直したことのあるものだけ、合計に入れた値も持つ (`year` がなければ、値はない) */
export interface FoldedFill {
  readonly id: string;
  readonly year?: number;
  readonly price?: number;
  readonly quantity?: number;
}

/** 資産の、銘柄のこと。範囲を外れた値の扱いは `asset.ts` */
export interface Asset {
  /** `ASSET_TYPES` の値。知らない値も読む */
  readonly type: string;
  /** `stock-foreign` が、ETF でない海外株だと選んだもの。なければ、ETF と 1 つの種類だったころのもの */
  readonly typeChosen?: boolean;
  /** 現金・預金と MMF だけ。だれのものか。ほかの種類は、持ち分ごとの `Lot.holder` */
  readonly holder?: string;
  /** 値段・買値・売買・配当・残高の通貨。円なら入れない。海外株と ETF と、現金・預金と、MMF だけ。読むときは `currencyOf` を使う */
  readonly currency?: Currency;
  /** 証券コードなど */
  readonly code?: string;
  readonly sector?: string;
  readonly region?: string;
  /** 値段がいくつ分か。投資信託は 10,000 口。なければ 1。暗号資産は、数と値段の持ち方も決める (`coin.ts`) */
  readonly per?: number;
  /** 金の純度 */
  readonly purity?: string;
  /** 高配当の銘柄として数えるか */
  readonly highDividend?: boolean;
  /** 配当性向 (%) */
  readonly payoutRatio?: number;
  /** 配当の予定が 1 つもないことを、いつ確かめたか (ミリ秒)。予定があれば、`Dividend` のほうを見る */
  readonly dividendsCheckedAt?: number;
  /** 株主優待があるかと、その中身を、いつ確かめたか (ミリ秒)。優待のない株にも入れる。なくても、もう一度確かめるだけ */
  readonly benefitsCheckedAt?: number;
  /** 次の決算発表日。株だけ (`earnings.ts`) */
  readonly earningsOn?: CalendarDate;
  /** 次の決算発表日を、いつ確かめたか (ミリ秒)。まとめるときは、後で確かめたほうの日を残す */
  readonly earningsCheckedAt?: number;
  readonly profile?: AssetProfile;
  /** 積立は、注文の翌営業日の基準価額で買う。海外の投資信託に多い */
  readonly settlesNextDay?: boolean;
  readonly distribution?: Distribution;
  /** 債券だけ */
  readonly bond?: Bond;
  /** 変動金利の利率を、いつ確かめたか (ミリ秒) */
  readonly rateCheckedAt?: number;
  /** MMF だけ。年の利回り。0.001 % を 1 とする整数。`Bond` の `rate` と同じ */
  readonly yieldRate?: number;
  readonly paid?: PaidForMmf;
}

/** MMF を買うのに、円で払った額 (`mmf-cost.ts`)。いつの、いくらの残高の分かも持ち、残高が変わった後に使わない */
export interface PaidForMmf {
  readonly yen: number;
  /** 額を入れたときの、いちばん新しい残高の日 */
  readonly on: CalendarDate;
  /** その残高。`balances` は間引かれるので、写しておく。通貨は `currencyOf` */
  readonly balance: number;
}

/** 債券の決まり。範囲を外れた値の扱いは `bond.ts` */
export interface Bond {
  /** 年の利率。0.001 % を 1 とする整数。`Loan` と同じ */
  readonly rate: number;
  /** 利子の入る月。利子のない債券は、空 */
  readonly months: readonly number[];
  /** 満期の日 */
  readonly maturesOn: CalendarDate;
  /** 個人向け国債。値段は動かず、額面のまま */
  readonly retail?: boolean;
  /** 変動金利 */
  readonly floating?: boolean;
  /** 満期の何日前に知らせるか。[] なら知らせない。なければ `bond.ts` の初めの値 */
  readonly notice?: readonly number[];
}

/** 投資信託の決算日。分配金を再投資する日 */
export interface Distribution {
  /** 1 から 31。その日がない月は月末 */
  readonly day: number;
  readonly months: readonly number[];
}

/** 会社のこと */
export interface AssetProfile {
  readonly text: string;
  /** いつ書いたか */
  readonly on: CalendarDate;
}

/** 持ち分。だれが・どこで・いくつ持っているか */
export interface Lot {
  /** `careId` で作る、短い ID */
  readonly id: string;
  /** だれのものか。同じ人かは `isSameHolder` で比べる */
  readonly holder?: string;
  /** 証券会社の名前。金は保管場所 */
  readonly account?: string;
  /** `WRAPPERS` の値。知らない値も読む */
  readonly wrapper?: string;
  /** **始まりの数**。株・口。金は本数。いまの数は、売買を当てた `heldLot` (`holding.ts`) で求める */
  readonly quantity: number;
  /** 金の 1 本の重さ (g) */
  readonly weight?: number;
  /** **始まりの買値**。株は 1 株、投資信託は `per` 口、金は 1 g あたりの額で、通貨は `currencyOf`。小数 4 桁まで。いまの平均は `heldLot` で求める */
  readonly cost?: number;
  /** ドル建てだけ。買った日の、1 ドルの銭。`cost` と一緒に使い、なければ分からない */
  readonly usdSen?: number;
  readonly boughtOn?: CalendarDate;
  /** 金を買った店 */
  readonly shop?: string;
  /** 精錬分割したものだけ */
  readonly split?: Split;
  /** 毎月の積立。額か日を替えたら、前のものを終わらせて足す。どの月まで記録したかは `rounds` */
  readonly plans?: readonly PlanTerm[];
  /** 分配金を再投資する間。なければ受け取る */
  readonly reinvests?: readonly RoundTerm[];
}

/** いつの月の分から、いつの月の分まで。月は「2027-01」 */
export interface RoundTerm {
  readonly from: string;
  /** 終わりの月。なければ、続いている */
  readonly until?: string;
}

export interface PlanTerm extends RoundTerm {
  /** 毎月の額 (円) */
  readonly amount: number;
  /** 1 から 31。その日がない月は月末 */
  readonly day: number;
}

/**
 * 1 つの持ち分の、積立と再投資の進み具合。持ち分とは別に持つ。エージェントが記録している間に、人が持ち分を
 * 直しても、重なりにしないため
 */
export interface LotRounds {
  /** 持ち分の ID */
  readonly id: string;
  readonly plan?: RoundTrack;
  readonly reinvest?: RoundTrack;
}

export interface RoundTrack {
  /** この月の分までは、すべて済んだ */
  readonly until?: string;
  /** それより後で、先に済んだ月。古い順 */
  readonly done?: readonly string[];
  /** 日を替えた、まだ済んでいない月。古い順 */
  readonly moved?: readonly MovedRound[];
  /** 済んだことにした後で、人が「もう一度入れる」を選んだ月。古い順。`until`・`done` より優先する */
  readonly again?: readonly string[];
}

export interface MovedRound {
  readonly month: string;
  readonly on: CalendarDate;
  /** 「その日の値段はない」と言われて、次の営業日にした回数。人が決めた日なら、ない */
  readonly tries?: number;
}

/** 精錬分割。持ち分の `cost`・`boughtOn`・`shop` は、分割する前のもの */
export interface Split {
  readonly on: CalendarDate;
  /** 頼んだ所 */
  readonly shop?: string;
  /** 手数料 (円) */
  readonly fee?: number;
  /** 前の 1 本の重さ (g) */
  readonly weight: number;
  /** 前の本数 */
  readonly quantity: number;
  /** 受け取った本数。後で一部を売っても変えない。なければ、いまの本数 */
  readonly into?: number;
  /** 前のバーの、取得額の合計 (円)。売買のある持ち分から分けたもので、平均の買値の端数を落とさないために残す */
  readonly paid?: number;
}

/** 持ち分の、買い増し・一部を売ったこと・実際の数に合わせたこと。順に当てた結果は `holding.ts` */
export interface Trade {
  /** 短い ID。積立と再投資でできたものは、持ち分と注文の日から決める */
  readonly id: string;
  readonly lotId: string;
  readonly on: CalendarDate;
  /** `TRADE_KINDS` の値。知らない値も読む */
  readonly kind: string;
  /** 株・口・本。`adjust` は、その日の終わりの実際の数 */
  readonly quantity: number;
  /** 値段。単位は `Quote` と同じ。売ったときは売値 */
  readonly price?: number;
  /** `adjust` のときの、平均の買値 */
  readonly cost?: number;
  /** ドル建てだけ。その日の、1 ドルの銭。`adjust` は、`cost` と組の平均 */
  readonly usdSen?: number;
  /** 金の 1 本の重さ (g)。ほかの端末が分割した後の、重さの違うバーと取り違えない */
  readonly weight?: number;
  /** `split` (精錬分割に出した分)・`plan` (積立)・`reinvest` (再投資)・`stock-split` (株式分割の、前の版のための写し)。なければ、人かエージェントが入れた */
  readonly from?: string;
}

/** 株式分割か併合。いまの数・値段・配当は、`done` のものを当てて求める (`stock-split.ts`) */
export interface StockSplit {
  /** 効力が出る日から決める */
  readonly id: string;
  /** 効力が出る日。この日からの売買は、分割の後の数 */
  readonly on: CalendarDate;
  /** `from` 株が `to` 株になる。約分した整数 */
  readonly from: number;
  readonly to: number;
  /** 当て終わった。なければ、まだ来ていない予定 */
  readonly done?: boolean;
  /** 当てた持ち分 */
  readonly lots?: readonly SplitLot[];
  /** 直した配当の予定 */
  readonly dividends?: readonly SplitDividend[];
  /** 配当の予定は、もう分割の後の額なので、直さない */
  readonly keepsDividends?: boolean;
  /** 株主優待の条件を、分割の後に確かめた */
  readonly benefitsSeen?: boolean;
}

export interface SplitLot {
  /** 持ち分の ID */
  readonly id: string;
  /** 人が証券会社の画面の数を入れたときの、直前の数。いまの直前の数と違えば、`quantity` は使わない */
  readonly held?: number;
  /** 人が入れた、分割の後の数。0 なら、全部が端数になった */
  readonly quantity?: number;
}

export interface SplitDividend {
  /** 配当の予定の ID */
  readonly id: string;
  /** 1 株あたりの、前と後の額 */
  readonly before: number;
  readonly after: number;
}

/** 古い売買をまとめた合計。続けて買った分か、続けて売った分で 1 つ */
export interface TradeSum {
  /** はじめにまとめた売買の ID */
  readonly id: string;
  readonly lotId: string;
  /** `buy` か `sell` */
  readonly kind: string;
  /** いちばん古い日と、いちばん新しい日 */
  readonly from: CalendarDate;
  readonly to: CalendarDate;
  readonly count: number;
  /** 数の合計。0.0001 を 1 とする整数。足し引きで誤差を出さないように、文字で持つ */
  readonly quantity: string;
  /** 数 × 値段の合計。0.00000001 を 1 とする整数 */
  readonly amount: string;
  /** 値段の分からないものの数 */
  readonly unpriced?: number;
  /** ドル建てだけ。レートの分かるものの、数 × 値段 × 銭 の合計。0.00000001 銭を 1 とする整数 */
  readonly yen?: string;
  /** ドル建てだけ。値段はあるが、レートの分からないものの数 */
  readonly unrated?: number;
  readonly weight?: number;
}

/** まとめた売買の、まとめたときの値。2 台がまとめたときに、2 度数えたものを引くのに使う */
export interface FoldedTrade {
  readonly id: string;
  /** 入れた `TradeSum` の ID */
  readonly sum: string;
  readonly quantity: number;
  readonly price?: number;
  readonly usdSen?: number;
}

/** 値段。日付ごとに 1 つ */
export interface Quote {
  /** いつの値段か */
  readonly on: CalendarDate;
  /** 通貨は `currencyOf`。小数 4 桁まで */
  readonly price: number;
  /** いつ確かめたか (ミリ秒) */
  readonly checkedAt: number;
  /** 前の版のために、分割の前の値段を比率で直して書いたもの。`at` が `checkedAt` と違えば、後から入れ直した本物 */
  readonly carried?: CarriedFrom;
}

/** 元の値段の日付と、確かめた時刻 */
export interface CarriedFrom {
  readonly on: CalendarDate;
  readonly at: number;
}

/** 現金・預金と MMF の残高。日付ごとに 1 つ。範囲を外れた値の扱いは `balance.ts` */
export interface Balance {
  /** いつの残高か */
  readonly on: CalendarDate;
  /** 通貨は `currencyOf`。円は整数、ドルは小数 2 桁まで。0 も正しい */
  readonly amount: number;
  /** いつ確かめたか (ミリ秒) */
  readonly checkedAt: number;
}

/** 値段の記録 (`price-sheet.ts`) にある値段を、人が消したこと。`at` までに確かめたものは使わない */
export interface GoneQuote {
  readonly on: CalendarDate;
  readonly at: number;
}

/** 配当の予定。毎年くり返す。範囲を外れた値の扱いは `dividend.ts` */
export interface Dividend {
  /** 短い ID。`setDividends` が決める */
  readonly id: string;
  /** 1 株 (投資信託は `per` 口) あたりの、税を引く前の額。通貨は `currencyOf`。小数 4 桁まで */
  readonly amount: number;
  /** 入るころの月 */
  readonly month: number;
  /** いつまで持っていればもらえるか。年は持たない。「03-29」 */
  readonly holdUntil?: string;
  /** `holdUntil` の何日前に知らせるか。[] は知らせない。なければ初めの値 */
  readonly notice?: readonly number[];
  /** いつ確かめたか (ミリ秒) */
  readonly checkedAt: number;
}

/** 実際に入った配当 */
export interface DividendRecord {
  /** `careId` で作る、短い ID */
  readonly id: string;
  readonly on: CalendarDate;
  /** 1 株 (投資信託は `per` 口) あたりの、税を引く前の額。通貨は `currencyOf`。小数 4 桁まで */
  readonly amount: number;
  /** 手取りの合計。通貨は `amount` と同じ */
  readonly received?: number;
}

/** 株主優待。範囲を外れた値の扱いは `benefit.ts` */
export interface Benefit {
  /** `careId` で作る、短い ID */
  readonly id: string;
  /** 「買い物券」「割引券」など */
  readonly name: string;
  /** `BENEFIT_KINDS` の値。`steps` の `value` の意味が変わる。知らない値も読む */
  readonly kind: string;
  /** 権利が決まる月 */
  readonly months: readonly number[];
  /** 必要な株数の少ない順 */
  readonly steps: readonly BenefitStep[];
  /** 割引の優待を、1 年でいくら使う前提か (円)。家で 1 つ */
  readonly spend?: number;
  /** 1 年に引かれる額の上限 (円) */
  readonly cap?: number;
  /** 使わないので、利回りに入れない */
  readonly unused?: boolean;
  readonly note?: string;
}

/** 株数ごとの段階 */
export interface BenefitStep {
  /** これだけ持っていれば、もらえる */
  readonly quantity: number;
  /** `amount` は 1 回の円、`percent` は引かれる %、`yearly` は 1 年に引かれる円。なければ、まだ決めていない */
  readonly value?: number;
}

/** 解約のしかた */
export interface Cancellation {
  readonly web?: boolean;
  /** `isLinkUrl` に合うもの */
  readonly url?: string;
  readonly phone?: string;
  /** 違約金。「2 年以内は 1 万円」のような文 */
  readonly fee?: string;
  readonly note?: string;
}

/** 手放した記録。契約なら解約した記録。日は `disposedOn` に置き、それがなければ、ないものとして扱う */
export interface Disposal {
  /** `sold`・`given`・`discarded`。知らない値も読む */
  readonly how?: string;
  readonly amount?: number;
  readonly to?: string;
  /** 契約を解約したときのメモ */
  readonly note?: string;
}

/** 製品の写真。元の大きさのものは書類に置き、一覧はこの小さな絵だけで描く */
export interface Picture {
  /** 元の大きさの写真が入った書類の ID */
  readonly documentId: string;
  /** 小さな JPEG (base64url)。ここでは長さだけを見る。描く前に、中身を確かめる */
  readonly thumbnail: string;
}

/** エージェントが最後に書いたこと */
export interface AgentMark {
  /** トークンに付けた名前 */
  readonly name: string;
  /** サーバーの時計での日時 (ミリ秒) */
  readonly at: number;
  readonly action: 'added' | 'edited';
  /**
   * エージェントが入れて、まだ人が確かめていない項目。`name`、`warranty:<ID>`、`link:<ID>` など。
   * 印を出すためのもので、書ける項目を決めるものではない。知らない名前も読む
   */
  readonly unchecked: readonly string[];
  /** トークンの持ち主のアカウントの ID。共有の保管庫だけ */
  readonly by?: string;
  /**
   * 確かめてもらう項目の、前の内容。形は `agent-before.ts` が確かめる。合わなくても、記録は読む。
   * エージェントの道具の答えには出さない
   */
  readonly before?: unknown;
}

/** 説明書の状態。説明書が付いたら消す */
export interface ManualState {
  /**
   * 後の段階で足すかもしれないので、知らない値も読む
   * - `not-found`: エージェントが、説明書を付けずに登録した
   * - `found`: PDF の URL がある。次に開いた端末が取ってきて、書類にする
   * - `failed`: 取ってこられなかった
   */
  readonly status: string;
  /** PDF の URL */
  readonly url?: string;
  /** これから作る書類の ID。2 台が同時に取ってきても、1 つにまとめるために先に決める */
  readonly documentId?: string;
  /** `failed` の理由。知らない値も読む */
  readonly reason?: string;
  /** 取ってきた書類を、どの保証のものにするか */
  readonly warrantyId?: string;
}

/**
 * エージェントが公式サイトを渡し、写真がなかったときに、次に開いた端末が画像を取ってくるための状態。
 * 写真が付くか、公式サイトが変わったら消す
 */
export interface SitePictureState {
  /**
   * 知らない値も読む
   * - `found`: まだ取りに行っていない
   * - `failed`: 取ってこられなかった。同じ公式サイトには、もう勝手に行かない
   */
  readonly status: string;
  /** 渡されたときの公式サイト */
  readonly url?: string;
  /** これから作る、写真の書類の ID。2 台が同時に取ってきても、1 つにまとめるために先に決める */
  readonly documentId?: string;
  /** 取得元の失敗で、試した回数。開き直しても、続きから数える */
  readonly tries?: number;
  /** `failed` の理由。知らない値も読む */
  readonly reason?: string;
}

/** リマインダーの、いつ・だれに・何回。使える値かは、`readSignalSchedule` が確かめる (docs/stage-8.md) */
export interface Schedule {
  /** `once`・`daily`・`weekly`・`monthly`。知らない値も読む */
  readonly repeat: string;
  /** 日本の時刻。`07:15` の形で、15 分刻み */
  readonly time: string;
  /** 1 回だけのときの日 */
  readonly date?: CalendarDate;
  /** 曜日。0 が日曜 */
  readonly weekdays?: readonly number[];
  /** 毎月の日 */
  readonly day?: number;
  /** 決めた日時。これより前の回は、ないものとする */
  readonly from: number;
  /** 知らせ直す回数 */
  readonly again: number;
  /** `all` か、アカウントの ID の並び */
  readonly to: string | readonly string[];
  /** 通知に文を出さない */
  readonly hidesText?: boolean;
}

/**
 * 製品の記録。車・家・契約・人・消耗品・資産・リマインダーも、同じ形で持つ。JSON にして暗号化する。
 * 知らない項目も、どの深さでもそのまま持っている。直すときは `{ ...product, name }` のように写し、消さない。
 */
export interface Product {
  /** ドル建ての資産だけ 2、ドルの支払いがあるものだけ 4、現金・預金だけ 5、MMF だけ 6。`formatOf` で決める */
  readonly format: 1 | 2 | 4 | 5 | 6;
  /** `car`・`home`・`contract`・`person`・`supply`・`asset`・`todo`。なければ製品。入れた後は変えない。知らない値も読む */
  readonly kind?: string;
  readonly name: string;
  /** 「寝室のエアコン」のように、本人が付けた呼び方。あれば、名前より大きく出す */
  readonly nickname?: string;
  readonly maker?: string;
  readonly model?: string;
  /** 設置場所。「キッチン」「2 階の寝室」など。製品だけに入れる */
  readonly place?: string;
  readonly purchasedOn?: CalendarDate;
  /** 購入価格。税込みの円 */
  readonly price?: number;
  /** 購入先。製品と車だけ。買った記録などの、1 回ごとの `shop` とは別 */
  readonly shop?: string;
  /** 注文番号。製品と車だけ */
  readonly orderNumber?: string;
  /** 改行も入る */
  readonly note?: string;
  /** 製品の公式サイト。リンクと同じく `isLinkUrl` に合うもの */
  readonly siteUrl?: string;
  /** 手放した日。契約なら解約した日。`deletedAt` とは違い、30 日たっても消えない */
  readonly disposedOn?: CalendarDate;
  readonly warranties: readonly Warranty[];
  readonly documents: readonly ProductDocument[];
  readonly links?: readonly ProductLink[];
  readonly deadlines?: readonly Deadline[];
  readonly payments?: readonly Payment[];
  readonly history?: readonly HistoryEntry[];
  readonly standard?: Standard;
  readonly purchases?: readonly Purchase[];
  readonly stocks?: readonly Stock[];
  readonly care?: readonly CareTask[];
  readonly careLog?: readonly CareRecord[];
  readonly vehicle?: Vehicle;
  readonly vehicleNumbers?: VehicleNumbers;
  readonly fuel?: readonly Fill[];
  readonly fuelYears?: readonly FuelYear[];
  readonly fuelFolded?: readonly FoldedFill[];
  readonly asset?: Asset;
  readonly lots?: readonly Lot[];
  readonly quotes?: readonly Quote[];
  /** 40 まで。超えたら、先に消したものから外す */
  readonly quotesGone?: readonly GoneQuote[];
  /** 現金・預金と MMF だけ */
  readonly balances?: readonly Balance[];
  readonly dividends?: readonly Dividend[];
  readonly dividendLog?: readonly DividendRecord[];
  readonly benefits?: readonly Benefit[];
  readonly trades?: readonly Trade[];
  readonly tradeSums?: readonly TradeSum[];
  readonly stockSplits?: readonly StockSplit[];
  readonly tradeFolded?: readonly FoldedTrade[];
  /** `tradeFolded` から外れた、その前の ID。古い順 */
  readonly tradeFoldedIds?: readonly string[];
  readonly rounds?: readonly LotRounds[];
  /** 契約と消耗品だけ */
  readonly targets?: readonly ContractTarget[];
  readonly cancellation?: Cancellation;
  readonly disposal?: Disposal;
  readonly schedule?: Schedule;
  readonly picture?: Picture;
  readonly agent?: AgentMark;
  readonly manual?: ManualState;
  readonly sitePicture?: SitePictureState;
  /** 端末の時計での日時 (ミリ秒) */
  readonly editedAt: number;
  readonly deletedAt?: number;
}

/** 新しい画面が書いた記録。`format` の型が違うので、直す関数や、まとめる関数には渡せない */
export type NewerProduct = Omit<Product, 'format'> & { readonly format: number };

export type ParsedProduct =
  | { readonly status: 'editable'; readonly product: Product }
  /** 知らない `format` か通貨。読むだけにして、更新を促す。いまの形として読めなければ product はない */
  | { readonly status: 'newer'; readonly product: NewerProduct | undefined }
  | { readonly status: 'invalid' };

type Fields = Readonly<Record<string, unknown>>;
type Check = (value: unknown) => boolean;

const MAX_PAGES = 100_000;
export const MAX_TIME = 8.64e15;
/** 知らない項目も、たどる処理があふれない深さまでにする */
const MAX_DEPTH = 32;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** メンテの短い ID。前の画面が読めるように、ほかと同じ長い ID も読む */
const CARE_ID = /^[0-9a-f-]{12,36}$/;
/** 大きな整数。長すぎる数は、計算に時間がかかるので読まない */
const WHOLE = /^[0-9]{1,40}$/;
/** 記録に置ける、文字で持つ大きな整数か */
export const isWhole = (value: string): boolean => WHOLE.test(value);
/** そのうち、いちばん大きいもの */
export const MAX_WHOLE = '9'.repeat(40);
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const oneOf =
  (names: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && names.includes(value);
const integer =
  (min: number, max: number): Check =>
  (value) =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const fieldsOf = (checks: Record<string, Check>): Check => {
  const list = Object.entries(checks);
  return (value) => isFields(value) && conforms(value, list);
};
/** ID (か `key` の項目) で 1 つに決まる、checks に合うものの並び */
const listOf = (
  checks: Record<string, Check>,
  also: (fields: Fields) => boolean = () => true,
  key = 'id',
): Check => {
  const list = Object.entries(checks);
  return (value) =>
    Array.isArray(value) &&
    value.every((item) => isFields(item) && conforms(item, list) && also(item)) &&
    new Set(value.map((item: Fields) => item[key])).size === value.length;
};

const isId = matches(ID);
const isTime = integer(0, MAX_TIME);
const isDate: Check = (value) =>
  typeof value === 'string' && parseCalendarDate(value) !== undefined;
const isMonth: Check = (value) => typeof value === 'string' && isDate(`${value}-01`);
const textWithin =
  (length: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length <= length &&
    value.trim() !== '' &&
    value.isWellFormed();
const isText = textWithin(MAX_TEXT_LENGTH);
/** 長さと範囲は、足すときに確かめる。後で上限を変えても、前の画面が読めるように、ここでは断らない */
const isAnyText = textWithin(Infinity);
const isNumber: Check = (value) => Number.isFinite(value);
const isBoolean: Check = (value) => typeof value === 'boolean';
const isNotice: Check = (value) => Array.isArray(value) && value.every(isNumber);

const FILE = {
  id: isId,
  key: matches(KEY),
  type: oneOf(['pdf', 'jpeg'] satisfies FileType[]),
  size: integer(1, MAX_FILE_BYTES),
  pages: integer(1, MAX_PAGES),
} satisfies Record<keyof ProductFile, Check>;

const WARRANTY = {
  id: isId,
  type: oneOf(['maker', 'extended'] satisfies WarrantyType[]),
  name: optional(isAnyText),
  maker: optional(isAnyText),
  model: optional(isAnyText),
  covers: optional(isAnyText),
  contact: optional(isAnyText),
  startsOn: optional(isDate),
  months: optional(integer(1, MAX_WARRANTY_MONTHS)),
  endsOn: optional(isDate),
  notice: optional(isNotice),
} satisfies Record<keyof Warranty, Check>;

const DOCUMENT = {
  id: isId,
  type: oneOf(DOCUMENT_TYPES),
  name: isText,
  files: listOf(FILE),
  deletedAt: optional(isTime),
  sourceUrl: optional(isLinkUrl),
  warrantyId: optional(isId),
} satisfies Record<keyof ProductDocument, Check>;

const LINK = {
  id: isId,
  type: oneOf(DOCUMENT_TYPES),
  name: isText,
  url: isLinkUrl,
  warrantyId: optional(isId),
} satisfies Record<keyof ProductLink, Check>;

const DEADLINE = {
  id: isId,
  name: isAnyText,
  action: isAnyText,
  dueOn: isDate,
  months: optional(isNumber),
  notice: optional(isNotice),
} satisfies Record<keyof Deadline, Check>;

const LOAN = {
  balance: isNumber,
  on: isDate,
  rate: isNumber,
} satisfies Record<keyof Loan, Check>;

const PAYMENT = {
  id: isId,
  name: isAnyText,
  deadlineId: optional(isId),
  stoppedOn: optional(isDate),
  loan: optional(fieldsOf(LOAN)),
} satisfies Record<keyof Payment, Check>;

const HISTORY = {
  id: isId,
  on: isDate,
  deadlineId: optional(isId),
  previousDueOn: optional(isDate),
  paymentId: optional(isId),
  amount: optional(isNumber),
  currency: optional(isAnyText),
  every: optional(isNumber),
  note: optional(isAnyText),
} satisfies Record<keyof HistoryEntry, Check>;

const TARGET = { id: isId, kind: optional(isAnyText) } satisfies Record<
  keyof ContractTarget,
  Check
>;

const STANDARD = {
  quantity: isNumber,
  unit: optional(isAnyText),
} satisfies Record<keyof Standard, Check>;

const PURCHASE = {
  id: isId,
  on: isDate,
  price: optional(isNumber),
  quantity: optional(isNumber),
  unit: optional(isAnyText),
  shop: optional(isAnyText),
  note: optional(isAnyText),
} satisfies Record<keyof Purchase, Check>;

const STOCK = {
  id: matches(CARE_ID),
  on: isDate,
  quantity: isNumber,
  unit: optional(isAnyText),
  extra: optional(isNumber),
} satisfies Record<keyof Stock, Check>;

const CARE = {
  id: matches(CARE_ID),
  name: isAnyText,
  every: optional(isNumber),
  unit: optional(isAnyText),
  distance: optional(isNumber),
  notice: optional(isNotice),
} satisfies Record<keyof CareTask, Check>;

const CARE_LOG = {
  id: matches(CARE_ID),
  taskId: matches(CARE_ID),
  on: isDate,
  price: optional(isNumber),
  shop: optional(isAnyText),
  odometer: optional(isNumber),
  note: optional(isAnyText),
} satisfies Record<keyof CareRecord, Check>;

const VEHICLE = {
  firstRegistered: optional(isMonth),
  grade: optional(isAnyText),
  color: optional(isAnyText),
  odometer: optional(isNumber),
  fuel: optional(isAnyText),
  tank: optional(isNumber),
  tire: optional(isAnyText),
  oil: optional(isAnyText),
  oilQuantity: optional(isNumber),
  battery: optional(isAnyText),
  wiper: optional(isAnyText),
} satisfies Record<keyof Vehicle, Check>;

const VEHICLE_NUMBERS = {
  plate: optional(isAnyText),
  chassis: optional(isAnyText),
} satisfies Record<keyof VehicleNumbers, Check>;

const FUEL = {
  id: matches(CARE_ID),
  on: isDate,
  price: optional(isNumber),
  quantity: optional(isNumber),
  odometer: optional(isNumber),
  partial: optional(isBoolean),
  shop: optional(isAnyText),
  note: optional(isAnyText),
  edited: optional(isBoolean),
} satisfies Record<keyof Fill, Check>;

const FUEL_YEAR = {
  year: isNumber,
  count: isNumber,
  price: isNumber,
  quantity: isNumber,
  from: optional(isNumber),
  to: optional(isNumber),
} satisfies Record<keyof FuelYear, Check>;

const FUEL_FOLDED = {
  id: matches(CARE_ID),
  year: optional(isNumber),
  price: optional(isNumber),
  quantity: optional(isNumber),
} satisfies Record<keyof FoldedFill, Check>;

const PROFILE = {
  text: isAnyText,
  on: isDate,
} satisfies Record<keyof AssetProfile, Check>;

const DISTRIBUTION = {
  day: isNumber,
  months: (value) => Array.isArray(value) && value.every(isNumber),
} satisfies Record<keyof Distribution, Check>;

const BOND = {
  rate: isNumber,
  months: (value) => Array.isArray(value) && value.every(isNumber),
  maturesOn: isDate,
  retail: optional(isBoolean),
  floating: optional(isBoolean),
  notice: optional(isNotice),
} satisfies Record<keyof Bond, Check>;

const PAID_FOR_MMF = {
  yen: isNumber,
  on: isDate,
  balance: isNumber,
} satisfies Record<keyof PaidForMmf, Check>;

const ASSET = {
  type: isAnyText,
  typeChosen: optional(isBoolean),
  holder: optional(isAnyText),
  currency: optional(isAnyText),
  code: optional(isAnyText),
  sector: optional(isAnyText),
  region: optional(isAnyText),
  per: optional(isNumber),
  purity: optional(isAnyText),
  highDividend: optional(isBoolean),
  payoutRatio: optional(isNumber),
  dividendsCheckedAt: optional(isTime),
  benefitsCheckedAt: optional(isTime),
  earningsOn: optional(isDate),
  earningsCheckedAt: optional(isTime),
  profile: optional(fieldsOf(PROFILE)),
  settlesNextDay: optional(isBoolean),
  distribution: optional(fieldsOf(DISTRIBUTION)),
  bond: optional(fieldsOf(BOND)),
  rateCheckedAt: optional(isTime),
  yieldRate: optional(isNumber),
  paid: optional(fieldsOf(PAID_FOR_MMF)),
} satisfies Record<keyof Asset, Check>;

const SPLIT = {
  on: isDate,
  shop: optional(isAnyText),
  fee: optional(isNumber),
  weight: isNumber,
  quantity: isNumber,
  into: optional(isNumber),
  paid: optional(isNumber),
} satisfies Record<keyof Split, Check>;

const TERM = {
  from: isMonth,
  until: optional(isMonth),
} satisfies Record<keyof RoundTerm, Check>;

const PLAN = {
  ...TERM,
  amount: isNumber,
  day: isNumber,
} satisfies Record<keyof PlanTerm, Check>;

const MOVED = {
  month: isMonth,
  on: isDate,
  tries: optional(isNumber),
} satisfies Record<keyof MovedRound, Check>;

const TRACK = {
  until: optional(isMonth),
  done: optional((value) => Array.isArray(value) && value.every(isMonth)),
  moved: optional(listOf(MOVED, undefined, 'month')),
  again: optional((value) => Array.isArray(value) && value.every(isMonth)),
} satisfies Record<keyof RoundTrack, Check>;

const ROUNDS = {
  id: matches(CARE_ID),
  plan: optional(fieldsOf(TRACK)),
  reinvest: optional(fieldsOf(TRACK)),
} satisfies Record<keyof LotRounds, Check>;

const LOT = {
  id: matches(CARE_ID),
  holder: optional(isAnyText),
  account: optional(isAnyText),
  wrapper: optional(isAnyText),
  quantity: isNumber,
  weight: optional(isNumber),
  cost: optional(isNumber),
  usdSen: optional(isNumber),
  boughtOn: optional(isDate),
  shop: optional(isAnyText),
  split: optional(fieldsOf(SPLIT)),
  plans: optional(listOf(PLAN, undefined, 'from')),
  reinvests: optional(listOf(TERM, undefined, 'from')),
} satisfies Record<keyof Lot, Check>;

const CARRIED = { on: isDate, at: isTime } satisfies Record<keyof CarriedFrom, Check>;

const QUOTE = {
  on: isDate,
  price: isNumber,
  checkedAt: isTime,
  carried: optional(fieldsOf(CARRIED)),
} satisfies Record<keyof Quote, Check>;

const GONE_QUOTE = { on: isDate, at: isTime } satisfies Record<keyof GoneQuote, Check>;

const BALANCE = {
  on: isDate,
  amount: isNumber,
  checkedAt: isTime,
} satisfies Record<keyof Balance, Check>;

const DIVIDEND = {
  id: matches(CARE_ID),
  amount: isNumber,
  month: isNumber,
  holdUntil: optional(isAnyText),
  notice: optional(isNotice),
  checkedAt: isTime,
} satisfies Record<keyof Dividend, Check>;

const DIVIDEND_LOG = {
  id: matches(CARE_ID),
  on: isDate,
  amount: isNumber,
  received: optional(isNumber),
} satisfies Record<keyof DividendRecord, Check>;

const BENEFIT_STEP = {
  quantity: isNumber,
  value: optional(isNumber),
} satisfies Record<keyof BenefitStep, Check>;

const BENEFIT = {
  id: matches(CARE_ID),
  name: isAnyText,
  kind: isAnyText,
  months: (value) => Array.isArray(value) && value.every(isNumber),
  steps: (value) => Array.isArray(value) && value.every(fieldsOf(BENEFIT_STEP)),
  spend: optional(isNumber),
  cap: optional(isNumber),
  unused: optional(isBoolean),
  note: optional(isAnyText),
} satisfies Record<keyof Benefit, Check>;

const TRADE = {
  id: matches(CARE_ID),
  lotId: matches(CARE_ID),
  on: isDate,
  kind: isAnyText,
  quantity: isNumber,
  price: optional(isNumber),
  cost: optional(isNumber),
  usdSen: optional(isNumber),
  weight: optional(isNumber),
  from: optional(isAnyText),
} satisfies Record<keyof Trade, Check>;

const TRADE_SUM = {
  id: matches(CARE_ID),
  lotId: matches(CARE_ID),
  kind: isAnyText,
  from: isDate,
  to: isDate,
  count: isNumber,
  quantity: matches(WHOLE),
  amount: matches(WHOLE),
  unpriced: optional(isNumber),
  yen: optional(matches(WHOLE)),
  unrated: optional(isNumber),
  weight: optional(isNumber),
} satisfies Record<keyof TradeSum, Check>;

const TRADE_FOLDED = {
  id: matches(CARE_ID),
  sum: matches(CARE_ID),
  quantity: isNumber,
  price: optional(isNumber),
  usdSen: optional(isNumber),
} satisfies Record<keyof FoldedTrade, Check>;

const SPLIT_LOT = {
  id: matches(CARE_ID),
  held: optional(isNumber),
  quantity: optional(isNumber),
} satisfies Record<keyof SplitLot, Check>;

const SPLIT_DIVIDEND = {
  id: matches(CARE_ID),
  before: isNumber,
  after: isNumber,
} satisfies Record<keyof SplitDividend, Check>;

const STOCK_SPLIT = {
  id: matches(CARE_ID),
  on: isDate,
  from: integer(1, MAX_SPLIT_RATIO),
  to: integer(1, MAX_SPLIT_RATIO),
  done: optional(isBoolean),
  lots: optional(listOf(SPLIT_LOT)),
  dividends: optional(listOf(SPLIT_DIVIDEND)),
  keepsDividends: optional(isBoolean),
  benefitsSeen: optional(isBoolean),
} satisfies Record<keyof StockSplit, Check>;

const CANCELLATION = {
  web: optional((value) => typeof value === 'boolean'),
  url: optional(isLinkUrl),
  phone: optional(isAnyText),
  fee: optional(isAnyText),
  note: optional(isAnyText),
} satisfies Record<keyof Cancellation, Check>;

const DISPOSAL = {
  how: optional(isAnyText),
  amount: optional(isNumber),
  to: optional(isAnyText),
  note: optional(isAnyText),
} satisfies Record<keyof Disposal, Check>;

const SCHEDULE = {
  repeat: isAnyText,
  time: isAnyText,
  date: optional(isDate),
  weekdays: optional((value) => Array.isArray(value) && value.every(isNumber)),
  day: optional(isNumber),
  from: isTime,
  again: isNumber,
  to: (value) => isAnyText(value) || (Array.isArray(value) && value.every(isAnyText)),
  hidesText: optional(isBoolean),
} satisfies Record<keyof Schedule, Check>;

const PICTURE = {
  documentId: isId,
  thumbnail: (value) =>
    matches(BASE64URL)(value) &&
    (value as string).length <= Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3),
} satisfies Record<keyof Picture, Check>;

const AGENT = {
  name: textWithin(MAX_AGENT_NAME_LENGTH),
  at: isTime,
  action: oneOf(['added', 'edited'] satisfies AgentMark['action'][]),
  unchecked: (value) =>
    Array.isArray(value) && value.every(isText) && new Set(value).size === value.length,
  by: optional(isText),
  before: () => true,
} satisfies Record<keyof AgentMark, Check>;

const MANUAL = {
  status: isText,
  url: optional(isLinkUrl),
  documentId: optional(isId),
  reason: optional(isText),
  warrantyId: optional(isId),
} satisfies Record<keyof ManualState, Check>;

const SITE_PICTURE = {
  status: isText,
  url: optional(isLinkUrl),
  documentId: optional(isId),
  tries: optional((value) => Number.isSafeInteger(value) && Number(value) >= 0),
  reason: optional(isText),
} satisfies Record<keyof SitePictureState, Check>;

const PRODUCT = {
  format: integer(1, Number.MAX_SAFE_INTEGER),
  kind: optional(isAnyText),
  name: isText,
  nickname: optional(isText),
  maker: optional(isText),
  model: optional(isText),
  place: optional(isText),
  purchasedOn: optional(isDate),
  price: optional(integer(0, MAX_PRICE)),
  shop: optional(isAnyText),
  orderNumber: optional(isAnyText),
  note: optional(textWithin(MAX_NOTE_LENGTH)),
  siteUrl: optional(isLinkUrl),
  disposedOn: optional(isDate),
  warranties: listOf(
    WARRANTY,
    ({ months, endsOn }) => (months === undefined) !== (endsOn === undefined),
  ),
  documents: listOf(DOCUMENT),
  links: optional(listOf(LINK)),
  deadlines: optional(listOf(DEADLINE)),
  payments: optional(listOf(PAYMENT)),
  history: optional(listOf(HISTORY)),
  standard: optional(fieldsOf(STANDARD)),
  purchases: optional(listOf(PURCHASE)),
  stocks: optional(listOf(STOCK)),
  care: optional(listOf(CARE)),
  careLog: optional(listOf(CARE_LOG)),
  vehicle: optional(fieldsOf(VEHICLE)),
  vehicleNumbers: optional(fieldsOf(VEHICLE_NUMBERS)),
  fuel: optional(listOf(FUEL)),
  fuelYears: optional(listOf(FUEL_YEAR, undefined, 'year')),
  fuelFolded: optional(listOf(FUEL_FOLDED)),
  asset: optional(fieldsOf(ASSET)),
  lots: optional(listOf(LOT)),
  quotes: optional(listOf(QUOTE, undefined, 'on')),
  quotesGone: optional(listOf(GONE_QUOTE, undefined, 'on')),
  balances: optional(listOf(BALANCE, undefined, 'on')),
  dividends: optional(listOf(DIVIDEND)),
  dividendLog: optional(listOf(DIVIDEND_LOG)),
  benefits: optional(listOf(BENEFIT)),
  trades: optional(listOf(TRADE)),
  tradeSums: optional(listOf(TRADE_SUM)),
  stockSplits: optional(listOf(STOCK_SPLIT)),
  tradeFolded: optional(listOf(TRADE_FOLDED)),
  tradeFoldedIds: optional((value) => Array.isArray(value) && value.every(matches(CARE_ID))),
  rounds: optional(listOf(ROUNDS)),
  targets: optional(listOf(TARGET)),
  cancellation: optional(fieldsOf(CANCELLATION)),
  disposal: optional(fieldsOf(DISPOSAL)),
  schedule: optional(fieldsOf(SCHEDULE)),
  picture: optional(fieldsOf(PICTURE)),
  agent: optional(fieldsOf(AGENT)),
  manual: optional(fieldsOf(MANUAL)),
  sitePicture: optional(fieldsOf(SITE_PICTURE)),
  editedAt: isTime,
  deletedAt: optional(isTime),
} satisfies Record<keyof Product, Check>;

const PRODUCT_CHECKS = Object.entries(PRODUCT);

/** 記録の項目 1 つの値として、形が合うか */
export const isFieldValue = (name: keyof Product, value: unknown): boolean => PRODUCT[name](value);

/** この版が知っている項目の名前。これ以外は、知らない項目として残す */
export const KNOWN_FIELDS = {
  product: Object.keys(PRODUCT),
  warranty: Object.keys(WARRANTY),
  document: Object.keys(DOCUMENT),
  file: Object.keys(FILE),
  link: Object.keys(LINK),
  deadline: Object.keys(DEADLINE),
  payment: Object.keys(PAYMENT),
  loan: Object.keys(LOAN),
  history: Object.keys(HISTORY),
  target: Object.keys(TARGET),
  standard: Object.keys(STANDARD),
  purchase: Object.keys(PURCHASE),
  stock: Object.keys(STOCK),
  care: Object.keys(CARE),
  careLog: Object.keys(CARE_LOG),
  vehicle: Object.keys(VEHICLE),
  vehicleNumbers: Object.keys(VEHICLE_NUMBERS),
  fuel: Object.keys(FUEL),
  fuelYear: Object.keys(FUEL_YEAR),
  asset: Object.keys(ASSET),
  profile: Object.keys(PROFILE),
  lot: Object.keys(LOT),
  split: Object.keys(SPLIT),
  plan: Object.keys(PLAN),
  term: Object.keys(TERM),
  distribution: Object.keys(DISTRIBUTION),
  bond: Object.keys(BOND),
  paidForMmf: Object.keys(PAID_FOR_MMF),
  dividend: Object.keys(DIVIDEND),
  dividendLog: Object.keys(DIVIDEND_LOG),
  benefit: Object.keys(BENEFIT),
  benefitStep: Object.keys(BENEFIT_STEP),
  trade: Object.keys(TRADE),
  tradeSum: Object.keys(TRADE_SUM),
  stockSplit: Object.keys(STOCK_SPLIT),
  splitLot: Object.keys(SPLIT_LOT),
  splitDividend: Object.keys(SPLIT_DIVIDEND),
  cancellation: Object.keys(CANCELLATION),
  disposal: Object.keys(DISPOSAL),
  schedule: Object.keys(SCHEDULE),
} as const;

/** 復号した JSON を読む。形と長さを確かめ、値は作り変えない */
export function parseProduct(json: string): ParsedProduct {
  const value = parseJson(json);
  if (!isFields(value) || !PRODUCT.format(value.format)) return { status: 'invalid' };
  const readable = isWithin(value, MAX_DEPTH) && conforms(value, PRODUCT_CHECKS);
  if (!readable) {
    return value.format === PRODUCT_FORMAT
      ? { status: 'invalid' }
      : { status: 'newer', product: undefined };
  }
  const product = value as unknown as NewerProduct;
  return isKnownFormat(product) ? { status: 'editable', product } : { status: 'newer', product };
}

/**
 * 製品が使っているファイル。消した書類の分は入れない。サーバーに送る並びと、数の上限に使う。
 * ファイルは書類の間で移さない。それでも 2 つの書類が同じファイルを指していたら、1 つと数える。
 */
export function filesInUse(product: Product): ProductFile[] {
  const files = product.documents.flatMap((document) =>
    document.deletedAt === undefined ? document.files : [],
  );
  return [...new Map(files.map((file) => [file.id, file])).values()];
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 一覧を出すたびに、すべての記録のすべての項目を通るので、並びを作り直さない
function conforms(fields: Fields, checks: readonly (readonly [string, Check])[]): boolean {
  for (const [name, check] of checks) if (!check(fields[name])) return false;
  return true;
}

/** 入れ子が、決めた深さまでか */
export function isWithin(value: unknown, depth: number): boolean {
  if (typeof value !== 'object' || value === null) return true;
  if (depth === 0) return false;
  // 文字と数は、呼び出さずに飛ばす。買った記録が多いと、ここで時間がかかる
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    if (typeof child === 'object' && !isWithin(child, depth - 1)) return false;
  }
  return true;
}
