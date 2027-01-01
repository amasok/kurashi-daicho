import { looksLikeWord } from '@torisetsu/domain/household';
import {
  type Schedule,
  dateInJapan,
  addDays,
  type AgentMark,
  type Benefit,
  type Dividend,
  type DividendRecord,
  type Asset,
  assetTypeName,
  type CalendarDate,
  type Cancellation,
  type CareRecord,
  type CareTask,
  type Conflict,
  type Deadline,
  type DeadlineAction,
  type Disposal,
  type Fill,
  DISPOSAL_NAMES,
  fillsOf,
  type DocumentType,
  type HistoryEntry,
  type ImageProblem,
  isKnownAction,
  isKnownWrapper,
  isKnownHow,
  isDollar,
  keepsBalance,
  isTraded,
  type Kind,
  kindOf,
  isInUsd,
  type ListedDeadline,
  type Lot,
  MAX_CARE_RECORDS,
  MAX_CARE_TASKS,
  MAX_DEADLINES,
  MAX_FILES,
  MAX_HISTORY,
  MAX_LINKS,
  MAX_DIVIDEND_RECORDS,
  MAX_BENEFITS,
  MAX_DIVIDENDS,
  MAX_LOTS,
  MAX_PAYMENTS,
  MAX_PURCHASES,
  MAX_QUOTES,
  lotsLeftOut,
  MAX_STOCK_SPLITS,
  MAX_STOCKS,
  MAX_URL_LENGTH,
  MIN_FILLS,
  type Product,
  type ProductDocument,
  itemValue,
  lotOfPlanKey,
  MANUAL_ITEM,
  roundOfKey,
  type ManualFailure,
  oneLine,
  type NewerProduct,
  type Payment,
  type ProductLink,
  type Purchase,
  type Stock,
  type StockInput,
  type StockSplit,
  type Trade,
  type Side,
  isCheapCoin,
  isCrypto,
  priceDecimals,
  quantityDecimals,
  shownPrice,
  askedKeyOf,
  itemsToCheck,
  uncheckedItems,
  type UrlProblem,
  type Warranty,
  WARRANTY_NAMES,
  warrantyLabel,
  warrantyName,
  warrantyOf,
  WRAPPER_NAMES,
  type UndoProblem,
} from '@torisetsu/domain/library';
import { bondTexts, holdingText, pricedUnitText } from '../application/asset-input.ts';
import { benefitName, benefitTexts, benefitMonths } from '../application/benefit-input.ts';
import { holdText } from '../application/dividend-input.ts';
import { intervalTexts, distanceText } from '../application/care-input.ts';
import { PICTURE_NAME } from '../application/documents.ts';
import type { PdfProblem } from '../application/pdf.ts';
import type { PhotoProblem } from '../application/photo.ts';
import type { ListOrder, RefusedCode } from '../application/ports.ts';
import { rateText, usdRateText } from '../application/price.ts';
import type { Repeat } from '../application/schedule-input.ts';
import type { Progress } from '../application/sender.ts';
import type { SiteImageProblem } from '../application/site-images.ts';
import type { VaultPerson } from '../application/profile.ts';
import {
  type MovedHow,
  type MoveResult,
  creatorOf,
  type LibraryState,
  type ProductEntry,
  type VaultChoice,
  type Waiting,
  type WriteProblem,
} from '../application/state.ts';
import { planTexts, settlementTexts } from '../application/plan-input.ts';
import { splitName, splitUnitText } from '../application/stock-split-input.ts';
import { tradeName } from '../application/trade-input.ts';
import { numberRows, vehicleRows } from '../application/vehicle-input.ts';

/** 失敗の文。入力した値は入れない */
const PROBLEMS: Record<WriteProblem, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も送ったので、少し止めています。1 分ほど待ってください。',
  'daily-limit':
    '今日は、書き込める回数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。消すことはできます。',
  closed: 'いまは使えません。',
  unauthenticated: 'ログインが切れました。もう一度ログインしてください。',
  'read-only': 'このアカウントは、見ることだけができます。',
  'view-only': 'この保管庫では「見るだけ」になりました。直したいときは、オーナーに頼んでください。',
  'version-conflict': 'ほかの端末で変わっていました。もう一度押してください。',
  'generation-changed': 'サーバーのデータが入れ替わりました。もう一度押してください。',
  'vault-key-changed': 'うまくいきませんでした。少し待って、もう一度押してください。',
  'too-many-reminders': 'リマインダーの数が上限に達しました。済んだものを消すと、足せます。',
  'signal-unavailable': 'いまは、リマインダーを使えません。',
  'too-many-products':
    '登録できる数に達しました。使わないものを消してから、設定の「消したもの」で完全に消すと、また登録できます。',
  'storage-full':
    '保存できる量に達しました。使わないものを消してから、設定の「消したもの」で完全に消すと、また保存できます。',
  'file-storage-full':
    '書類を置ける量に達しました。使わない書類を消してから、設定の「消したもの」で完全に消すと、次の日に空いて、また足せます。',
  'file-daily-limit':
    '今日は、書類を送ったり開いたりできる回数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  'uploads-paused': 'いまは、新しい書類の受け付けを止めています。端末に置いたまま、後で送ります。',
  'file-missing': 'このファイルは、もう残っていません。',
  'file-id-taken': '書類を送れませんでした。もう一度押してください。',
  'file-in-use': 'この書類は、ほかの端末で戻されていました。',
  'not-creator':
    'ほかの人が入れたものなので、すぐに完全に消せるのは、入れた人とオーナーだけです。消してから 30 日たつと、消えます。',
  'others-files':
    'ほかの人が入れた書類が付いているので、すぐに完全に消せるのは、オーナーだけです。消してから 30 日たつと、消えます。',
  'destination-unavailable':
    '移す先の保管庫に、いまは入れられません。入っているか、「編集できる」かを確かめてください。',
  'files-missing': '書類を送れませんでした。もう一度押してください。',
  'files-incomplete': '書類を送り終わっていません。もう一度押してください。',
  'too-many-files': `1 つの記録に付けられるのは、写真の枚数と PDF の数を合わせて ${String(MAX_FILES)} までです。`,
  'too-many-links': `1 つの記録に貼れるリンクは ${String(MAX_LINKS)} までです。使わないものを外してください。`,
  'too-many-deadlines': `1 つの記録に入れられる期限は ${String(MAX_DEADLINES)} までです。使わないものを消してください。`,
  'too-many-payments': `1 つの記録に入れられる支払いは ${String(MAX_PAYMENTS)} までです。使わないものを消してください。`,
  'too-many-history': `更新と金額の記録は、合わせて ${String(MAX_HISTORY)} までです。古いものを消してから、もう一度押してください。`,
  'dollar-loan':
    'ローンの計算は円だけなので、返済の金額はドルで入れられません。円で入れるか、「支払いを直す」でローンの欄を空にしてください。',
  'not-undone': '前の内容には戻せませんでした。「編集」か、それぞれの欄で直してください。',
  'same-history': '直すと、同じ中身の記録が 2 つになります。要らないほうを、先に消してください。',
  'too-old': `買った記録は ${String(MAX_PURCHASES)} 回分までで、残っているどれよりも古い日付のものは足せません。`,
  'too-old-stock': `家にある量は ${String(MAX_STOCKS)} 回分までで、残っているどれよりも古い日付のものは足せません。`,
  'too-many-care': `1 つの記録に入れられる「やること」は ${String(MAX_CARE_TASKS)} までです。使わないものを消してください。`,
  'too-old-care': `メンテの記録は、合わせて ${String(MAX_CARE_RECORDS)} 回分までです。いっぱいなので、古い日付のものは足せません。`,
  'too-many-lots': `1 つの資産に入れられる持ち分は ${String(MAX_LOTS)} までです。使わないものを消してください。`,
  'not-enough':
    '持っている数より多く売ることになります。数と日付を確かめてください。数がずれているなら、「実際の数に合わせる」で直せます。',
  'before-start':
    '持ち分を買った日か、精錬分割した日より前の日付です。日付か、持ち分の「買った日」を直してください。',
  'in-folded':
    'この日付のあたりの売買は、古いので、もう合計にまとめてあります。間には入れられません。',
  'too-many-terms':
    'まだ値段を待っている、前の積立の設定が多すぎます。「資産の更新」で、待っている日の値段を入れてから、もう一度押してください。',
  'earlier-first':
    '再投資の口数は、その前の買い増しで決まります。「資産の更新」で、前の日の値段を先に入れてください。',
  'needs-distribution': '分配金を入れてください。出なかったときは 0 です。',
  'no-units':
    'この値段では、積立の額で 1 口も買えません。値段の桁を確かめてください。買われなかった月なら、下の「日付が違う・買われなかった」で飛ばせます。',
  'split-later':
    '後で精錬分割した分の、取得額が変わります。先に、分割した持ち分の画面で、精錬分割を取り消してください。',
  'adjusted-later':
    '分割の日より後に「実際の数に合わせる」の記録があるので、本数が合わなくなります。先に、その記録を消してください。',
  'split-lot': '精錬分割した持ち分には、買い足せません。別の持ち分として足してください。',
  'other-weight': '1 本の重さが、この持ち分と違います。別の持ち分として足してください。',
  'traded-weight':
    '売買の記録があるので、1 本の重さは変えられません。違う重さのバーは、別の持ち分にしてください。',
  'traded-before':
    'その日より前の売買の記録があります。「買った日」には、いちばん初めに買った日を入れてください。',
  'split-exists': 'この日の分割か併合は、もう入っています。前の画面で、その記録を選ぶと直せます。',
  'split-close':
    '1 か月以内の日付で、別の分割か併合が入っています。同じものなら、前の画面で、その記録を選んで直してください。',
  'too-many-splits': `分割と併合は、1 つの銘柄に ${String(MAX_STOCK_SPLITS)} 回までです。`,
  'far-count':
    '入れた数が、比率から求めた数と 1 より離れています。比率と数を確かめてください。前から数がずれているなら、持ち分の「実際の数に合わせる」で直せます。',
  'split-not-enough':
    '分割の後に売った数が、持っている数より多くなります。比率と日付と、売買の記録を確かめてください。',
  'split-in-folded':
    'この日付のあたりの売買は、古いので、もう合計にまとめてあります。その持ち分は「もう分割の後の数なので、直さない」にして、「実際の数に合わせる」で直してください。',
  'too-old-quote': `値段の記録は ${String(MAX_QUOTES)} までです。いっぱいなので、この古い日付のものは足せません。`,
  'too-old-balance': `残高の記録は ${String(MAX_QUOTES)} までです。いっぱいなので、この古い日付のものは足せません。`,
  'too-many-dividends': `1 年の配当の予定は ${String(MAX_DIVIDENDS)} 回分までです。`,
  'too-old-dividend': `入った配当は ${String(MAX_DIVIDEND_RECORDS)} 回分までで、残っているどれよりも古い日付のものは足せません。`,
  'too-many-benefits': `株主優待は、1 つの銘柄に ${String(MAX_BENEFITS)} つまでです。`,
  'not-later': '次の期限は、いまの期限より後の日付にしてください。',
  'broken-file': 'このファイルは、壊れているので開けません。',
  unreadable:
    '保存していません。このままでは、開けない記録になります。入れた内容を控えてから、この記録を開き直して、もう一度直してください。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
  rejected: 'この記録は、いまのアプリからは送れません。アプリを新しくしてください。',
  changed: 'ほかで変わっていました。新しい内容を確かめてから、もう一度押してください。',
  'not-kept':
    '保存できていません。この端末に書き込めませんでした。空き容量を確かめて、もう一度押してください。',
  undecided: '先に、まだ送っていない変更を残すかどうかを決めてください。',
  unsent: '先に送る変更が残っています。つながっているときに、もう一度押してください。',
  locked: 'この画面では、この記録を変えられません。アプリを新しくしてください。',
  'too-large': '入れた内容が多すぎて、保存できません。',
  invalid: '入れた内容を確かめてください。',
};

/** 移せない理由。ほかの理由は、ほかの操作と同じ */
const MOVE_PROBLEMS: Partial<Record<WriteProblem, string>> = {
  'view-only': 'この保管庫では「見るだけ」なので、移せません。',
  'not-creator': '移せるのは、入れた人とオーナーだけです。',
  'others-files': 'ほかの人の書類が付いているので、移せるのはオーナーだけです。',
  unreachable: 'つながらないので、移せませんでした。つながっているときに、もう一度押してください。',
  unreadable:
    'このままでは、開けない記録になるので、移せません。記録を直してから、もう一度移してください。',
  'too-many-products': '移す先は、登録できる数に達しています。',
  'storage-full': '保存できる量を超えるので、移せません。移したものは、あなたの分に数えます。',
  'file-storage-full':
    '書類を置ける量を超えるので、移せません。移した書類は、あなたの分に数えます。',
};

export const moveProblemText = (problem: WriteProblem): string =>
  MOVE_PROBLEMS[problem] ?? PROBLEMS[problem];

/** 重なった所を選ぶ画面で出す。選び直せば、送れることがある */
export const overlapProblemText =
  (product: Sized) =>
  (problem: WriteProblem): string =>
    problem === 'unreadable'
      ? 'この選び方では、開けない記録になるので、保存していません。前の画面に戻って、残すほうを選び直してください。'
      : problemTextFor(product)(problem);

/** エージェントの変更を、前の内容に戻せないわけ */
export const UNDO_PROBLEMS: Record<UndoProblem, string> = {
  lost: '前の内容が残っていないので、戻せません。',
  unknown: '前の内容が残っていないので、戻せません。',
  unreadable: 'この版では読めないので、戻せません。',
  manual: 'ここでは戻せません。「書類」で直してください。',
  moved:
    '持ち分・売買・分割・残高のどれかが、前の内容のときから変わっているかもしれません。戻すと数が合わなくなるので、戻せません。',
  unit: 'いまの種類か通貨で入れた数や値段があるので、戻せません。',
  linked: 'ほかの項目とつながっているので、これだけでは戻せません。',
  short: '戻すと、持っている数より多く売ったことになるので、戻せません。',
  invalid: '前の内容が、いまの入れ方の決まりに合わないので、戻せません。',
  'too-large': '戻すと、1 つの記録に入る量を超えるので、戻せません。',
  past: 'もう過ぎた日時なので、戻せません。',
  rest: '1 度に戻せる数を超えています。ほかを戻してから、もう一度「元に戻す」を押してください。',
};

export const problemText = (problem: WriteProblem): string => PROBLEMS[problem];

/** 大きすぎて保存できないときは、どの欄を短くすればよいかも伝える */
export const problemTextFor =
  (product: Sized) =>
  (problem: WriteProblem): string =>
    problem === 'too-large' ? PROBLEMS[problem] + shorteningText(product) : PROBLEMS[problem];

/** 日付の欄で選べる範囲。domain の CalendarDate と同じ */
export const FIRST_DAY = '1900-01-01';
export const LAST_DAY = '2999-12-31';

/** 端末の時差で日がずれないように、文字列のまま直す */
export function dateText(date: CalendarDate): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${String(year)}年${String(month)}月${String(day)}日`;
}

/** 「2050年3月」 */
export const monthText = (date: CalendarDate): string =>
  `${String(Number(date.slice(0, 4)))}年${String(Number(date.slice(5, 7)))}月`;

export { WARRANTY_NAMES };
/** 保証のまとまりの見出し。名前がなければ、種類 */
export const warrantyTitle = (warranty: Warranty): string =>
  warrantyLabel(warranty) ?? WARRANTY_NAMES[warranty.type];

export const ACTION_NAMES: Record<DeadlineAction, string> = {
  renew: '手続きして更新する',
  auto: '自動で続く',
  end: '終わるだけ',
};

/** 「あと 26 日」。遠いものは、月と年で出す */
export function daysLeftText(days: number): string {
  if (days < 0) return `${String(-days)} 日過ぎ`;
  if (days === 0) return '今日';
  if (days <= 90) return `あと ${String(days)} 日`;
  return days < 700
    ? `あと ${String(Math.round(days / 30.4))} か月`
    : `あと ${String(Math.floor(days / 365))} 年`;
}

/**
 * 知らせを届けられるか。app/ が渡す
 * - `unavailable`: 機能が切
 * - `unknown`: まだ聞けていない
 * - `off`: この端末には入れていない
 */
export type Delivers = 'unavailable' | 'unknown' | 'off' | 'on';

/** 知らせる日を選ぶところに出す文 */
export const NOTICE_TEXTS: Record<Delivers, string> = {
  unavailable: 'いまは、お知らせを届けられません。選んだ日は、覚えておきます。',
  unknown: '期限の近いものがあることだけを、朝に知らせます。名前は出ません。',
  off: '期限の近いものがあることだけを、朝に知らせます。この端末には、まだ届きません。設定の「お知らせ」で入れられます。',
  on: '期限の近いものがあることだけを、朝に知らせます。名前は出ません。',
};

export const noticeDayText = (days: number): string =>
  days === 365 ? '1 年前' : days === 1 ? '前日' : days === 0 ? '当日' : `${String(days)} 日前`;

/** 期限の下に出す、これからどうなるか */
export function deadlineDetail(
  { action }: Pick<ListedDeadline, 'action'>,
  days: readonly number[],
): string {
  const next = {
    renew: '',
    auto: '自動で更新されます。何もしなくて大丈夫です。',
    end: '期限が来たら、記録だけ残ります。',
  }[action];
  return `${next}${days.length > 0 ? `お知らせ：${days.map(noticeDayText).join('、')}` : 'お知らせしません'}`;
}

/** 払う間隔。「毎月」「2 年ごと」 */
export const everyText = (months: number): string =>
  months === 1 ? '毎月' : months === 12 ? '毎年' : `${monthsText(months)}ごと`;

/** 画面では、`Amount` を使う。隠すスイッチを 1 か所にするため */
export const priceText = (price: number, digits = 4): string =>
  `${price.toLocaleString('ja-JP', { maximumFractionDigits: digits })}円`;
/**
 * 狭い所に出す、およその円。「980」「0.3万」「1.2万」「35万」「1.2億」。数字は 3 つまで。正確な額は、必ず別に出す
 * @returns 数と、その単位
 */
export function shortYen(yen: number): readonly [value: string, unit: '' | '万' | '億'] {
  if (yen < 1000) return [String(yen), ''];
  // 四捨五入して 1000 万になるものも、億にする
  const [size, unit] = yen < 9_995_000 ? ([1e4, '万'] as const) : ([1e8, '億'] as const);
  const value = yen / size;
  return [String(Number(value.toFixed(value < 9.95 ? 1 : 0))), unit];
}
/** 差。増えたら「+」を付ける */
export const signedPriceText = (price: number): string =>
  `${price.toLocaleString('ja-JP', { signDisplay: 'exceptZero' })}円`;
/** ドル。セントがあれば 2 桁、単価なら 4 桁まで */
const inDollars = (amount: number, options: Intl.NumberFormatOptions = {}): string =>
  `${amount.toLocaleString('ja-JP', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 4, ...options })}ドル`;
export const dollarText = (amount: number): string => inDollars(amount);
export const signedDollarText = (amount: number): string =>
  inDollars(amount, { signDisplay: 'exceptZero' });
/** 単価。小さな額は、丸めると値上がりが見えなくなるので、100 円より下は 3 桁まで出す */
export const roundedUnitPrice = (amount: number): number =>
  amount < 100 ? Number(amount.toPrecision(3)) : Math.round(amount);
/** 隠した金額。桁の数も分からないように、いつも同じにする */
export const HIDDEN_AMOUNT = '•••円';
export const HIDDEN_DOLLARS = '•••ドル';
/** 隠した株数・口数・重さ。値段が公開されているので、数からも額が分かる */
export const HIDDEN_COUNT = '•••';

export const ORDER_NAMES: Record<ListOrder, string> = {
  deadline: '期限が近い順',
  purchase: '買った順',
};

export const ITEM_NAMES = {
  name: '製品の名前',
  nickname: '呼び名',
  maker: 'メーカー',
  model: '型番',
  place: '設置場所',
  purchasedOn: '購入日',
  price: '購入価格',
  note: 'メモ',
  siteUrl: '公式サイト',
  disposedOn: '手放した日',
  cancellation: '解約のしかた',
  disposal: '手放した記録',
  standard: '標準の量',
  vehicle: '車両情報',
  vehicleNumbers: 'ナンバーと車台番号',
  asset: '銘柄のこと',
  schedule: 'いつ知らせるか',
};
export { PICTURE_NAME };
/** 手放したことの言い方。同じ `disposedOn` を、消耗品と契約では、違う言葉で出す */
interface Parting {
  /** 押すボタン */
  readonly act: string;
  /** 日付の名前 */
  readonly on: string;
  /** 記録の名前 */
  readonly record: string;
  /** 日付に続けて、短く書く */
  readonly short: string;
  /** 日付に続けて、詳細に書く */
  readonly done: string;
  /** 変更の重なりで、日付がないほう */
  readonly notYet: string;
  /** 一覧でまとめる所の見出し */
  readonly group: string;
  /** 押した結果 */
  readonly moved: string;
  /** 詳細の下に出す説明 */
  readonly about: string;
}

const PARTING: Parting = {
  act: '手放した',
  on: ITEM_NAMES.disposedOn,
  record: ITEM_NAMES.disposal,
  short: 'に手放した',
  done: 'に手放しました',
  notYet: '手放していない',
  group: '手放したもの',
  moved: '手放したものに移しました。',
  about: '手放したものです。一覧の下にまとめてあります。期限には出しません。',
};
const KIND_PARTINGS: Partial<Record<Kind, Parting>> = {
  supply: {
    ...PARTING,
    act: 'もう買わない',
    on: '買うのをやめた日',
    short: 'に買うのをやめた',
    done: 'に、買うのをやめました',
    notYet: 'また買う',
    moved: 'もう買わないものにしました。',
    about: 'もう買わないものです。一覧の下にまとめてあります。目安は出しません。',
  },
  contract: {
    act: '解約した',
    on: '解約した日',
    record: '解約したときのメモ',
    short: 'に解約',
    done: 'に解約しました',
    notYet: '解約していない',
    group: '解約済みの契約',
    moved: '解約済みの契約に移しました。',
    about: '解約済みの契約です。一覧の下にまとめてあります。期限と、お金の合計には出しません。',
  },
};

export const partingOf = (product: Parameters<typeof kindOf>[0]): Parting =>
  KIND_PARTINGS[kindOf(product)] ?? PARTING;

/** 種類に合わせた、項目の名前 */
export const itemName = (item: keyof typeof CONFLICT_NAMES, kind: Kind): string =>
  kind === 'product'
    ? CONFLICT_NAMES[item]
    : item === 'name'
      ? kind === 'todo'
        ? 'やること'
        : '名前'
      : item === 'disposedOn' || item === 'disposal'
        ? partingOf({ kind })[item === 'disposal' ? 'record' : 'on']
        : item === 'picture'
          ? '写真'
          : CONFLICT_NAMES[item];

/** 「この製品」「この記録」のように、画面で指すときの言い方。「この人を消す」とは書かない */
export const nounOf = (product: Pick<Product, 'kind'>): string =>
  kindOf(product) === 'product' ? '製品' : '記録';

export const CONFLICT_NAMES = {
  ...ITEM_NAMES,
  warranty: '保証',
  document: '書類',
  link: 'リンク',
  deadline: '期限',
  payment: '支払い',
  history: '更新と金額の記録',
  purchase: '買った記録',
  stock: '家にある量',
  care: 'メンテ',
  careLog: 'メンテの記録',
  fuel: '給油',
  lot: '持ち分',
  trade: '売買の記録',
  stockSplit: '株式分割・併合',
  quote: '値段',
  balance: '残高',
  dividend: '配当の予定',
  dividendLog: '入った配当',
  benefit: '株主優待',
  picture: PICTURE_NAME,
};

export const DOCUMENT_NAMES: Record<DocumentType, string> = {
  manual: '説明書',
  warranty: '保証書',
  receipt: 'レシート',
  other: 'その他',
};

/** 貼った URL を受け付けられない理由 */
export const URL_PROBLEMS: Record<UrlProblem, string> = {
  'not-https': '「https://」で始まる URL を貼ってください。',
  credentials: 'ユーザー名やパスワードの入った URL は貼れません。',
  'too-long': `URL が長すぎます。${MAX_URL_LENGTH.toLocaleString('ja-JP')} 文字までです。`,
  broken: 'この URL は使えません。もう一度コピーして、貼ってください。',
};

/** 写真を受け付けられない理由 */
export const PHOTO_PROBLEMS: Record<PhotoProblem, string> = {
  unsupported: 'この形式は使えません。JPEG か PNG の写真を選んでください。',
  heic: 'このブラウザでは HEIC の写真を開けません。JPEG で撮るか、JPEG に直してから選んでください。',
  'too-large': '写真が大きすぎます。5,000 万画素までの写真を選んでください。',
  broken: '写真を開けませんでした。ほかの写真を選んでください。',
};

const SITE_IMAGE_REFUSALS: Record<ImageProblem, string> = {
  not_found: '公式サイトに、ページか画像がもうありませんでした。',
  no_image: '公式サイトのページに、使える画像がありませんでした。',
  not_image: '公式サイトの画像は、使えない形式でした。',
  too_large: '公式サイトの画像は、10 MB を超えていました。',
  unknown_size: '公式サイトが、画像の大きさを伝えてきませんでした。',
  unreachable: '公式サイトにつながらないか、断られました。',
};

/** 公式サイトの画像を取ってこられなかった理由と、次にできること */
export function siteImageText(problem: SiteImageProblem): string {
  const instead = '写真を撮るか、選んでください。';
  if ('source' in problem) return SITE_IMAGE_REFUSALS[problem.source] + instead;
  if ('photo' in problem) return `公式サイトの画像を開けませんでした。${instead}`;
  switch (problem.code) {
    case 'daily-limit':
      return `今日は、公式サイトから取ってこられる回数に達しました。日本時間の朝 9 時を過ぎると、また使えます。いまは、${instead}`;
    case 'unreachable':
      return `つながらないので、公式サイトの画像を取ってこられませんでした。${instead}`;
    case 'trouble':
    case 'closed':
      return `公式サイトの画像を取ってこられませんでした。${instead}`;
    default:
      return PROBLEMS[problem.code];
  }
}

/** PDF を受け付けられない理由 */
export const PDF_PROBLEMS: Record<PdfProblem, string> = {
  'not-pdf': 'PDF ではないので、足せません。PDF のファイルを選んでください。',
  'too-large': 'PDF が大きすぎます。30 MB までの PDF を選んでください。',
  password: 'パスワードの付いた PDF は足せません。パスワードを外してから選んでください。',
  broken: 'PDF を開けませんでした。ファイルが壊れているかもしれません。',
  stalled: 'PDF を確かめるのに、時間がかかりすぎました。ほかの PDF を選んでください。',
  unavailable:
    'PDF を確かめる準備ができませんでした。つながっているときに、もう一度選んでください。',
};

/** 「写真 2 枚と PDF 1 つ」 */
export function filesText(
  { documents }: Pick<Product, 'documents'>,
  fileIds: readonly string[],
): string {
  const files = documents.flatMap((document) => document.files);
  const pdfs = files.filter(({ id, type }) => type === 'pdf' && fileIds.includes(id)).length;
  const photos = fileIds.length - pdfs;
  return [photos > 0 && `写真 ${String(photos)} 枚`, pdfs > 0 && `PDF ${String(pdfs)} つ`]
    .filter(Boolean)
    .join('と ');
}

/** 端末に置くと選んだ書類が、まだそろっていないとき */
export const placingText = (problem: LibraryState['placeProblem']): string =>
  problem === 'not-kept'
    ? 'この端末の空きが足りないので、置けない書類があります。空きを増やしてから、選び直してください。'
    : problem === 'file-daily-limit'
      ? '今日は、書類を取り込める回数に達しました。日本時間の朝 9 時を過ぎてから、続けます。'
      : problem === 'given-up'
        ? '取り込めない書類があります。選び直すと、もう一度試します。'
        : problem
          ? '取り込めない書類がありました。しばらくして、また試します。'
          : '取り込んでいます。';

/** エージェントが渡した URL の説明書を、保存できなかった理由 */
const MANUAL_FAILURES: Record<ManualFailure, string> = {
  not_found: '取得元に、もうありませんでした。',
  not_pdf: '取得元にあったのは、PDF ではありませんでした。',
  too_large: '30 MB を超えていました。',
  unknown_size: '取得元が、大きさを伝えてきませんでした。',
  unreachable: '取得元につながらないか、断られたか、途中で切れました。',
  password: 'パスワードが付いていました。',
  broken: 'PDF を開けませんでした。ファイルが壊れているかもしれません。',
};

/** @param reason 新しい画面が書いた、知らない理由のこともある */
export const manualFailureText = (reason: string | undefined): string =>
  Object.entries(MANUAL_FAILURES).find(([known]) => known === reason)?.[1] ?? '';

/** 説明書を取ってくるのを待っているとき */
export function manualWaitText(
  problem: WriteProblem | null,
  { isFetching, online }: { isFetching: boolean; online: boolean },
): string {
  if (isFetching) return 'エージェントが見つけた PDF を、確かめてから保存します。';
  if (!online) return 'つながると、エージェントが見つけた PDF を取ってきます。';
  switch (problem) {
    case null:
      return 'エージェントが見つけた PDF を、アプリを開いている間に取ってきます。';
    case 'file-storage-full':
      return `まだ取ってきていません。${PROBLEMS[problem]}`;
    case 'daily-limit':
    case 'file-daily-limit':
      return '今日は、説明書を取ってこられる回数に達しました。日本時間の朝 9 時を過ぎてから、続けます。';
    case 'not-kept':
      return 'この端末の空きが足りないので、まだ取ってきていません。空きを増やしてから、開き直してください。';
    case 'read-only':
    case 'uploads-paused':
      return `まだ取ってきていません。${PROBLEMS[problem]}`;
    case 'too-many-files':
    case 'too-large':
      return '書類かメモが多すぎて、説明書を足せない製品があります。減らしてから、開き直してください。';
    case 'unreadable':
      return '説明書を足すと、記録を読めなくなる製品があります。取ってきた説明書は入れていません。';
    default:
      return 'まだ取ってこられていません。しばらくして、また試します。';
  }
}

/** 書類を開けなかったとき */
export const openProblemText = (problem: WriteProblem): string =>
  problem === 'unreachable'
    ? 'この端末には、まだありません。つながると見られます。'
    : problem === 'trouble'
      ? '開けませんでした。少し待って、もう一度開いてください。'
      : PROBLEMS[problem];

/** 送っている途中の進み具合 */
export const progressText = ({ files, done }: Progress): string =>
  `書類を送っています (${String(done + 1)} / ${String(files)})`;

export const pagesOf = ({ files }: ProductDocument): number =>
  files.reduce((total, { pages }) => total + pages, 0);

export function bytesText(bytes: number): string {
  const [value, unit] =
    bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e3, 'KB'];
  // 使っていないとき以外は、0 と書かない
  const digits = unit === 'KB' ? 0 : 1;
  const rounded = Math.max(bytes > 0 ? 10 ** -digits : 0, Number(value.toFixed(digits)));
  return `${String(rounded)} ${unit}`;
}

/**
 * まだ送っていない変更を、いつ送れるか
 * - `check`: つながるかを確かめている
 * - `connect`: つながったら
 * - `login`: ログインしたら
 * - `never`: 見ることだけのアカウントなので、送れない
 */
export type Delivery = 'now' | 'check' | 'connect' | 'login' | 'never';

const SENDING: Record<Delivery, string> = {
  now: '送っています',
  check: 'つながりを確かめています',
  connect: 'つながったら送ります',
  login: 'ログインすると送ります',
  never: '送れません',
};

/** 移された記録の、送っていない変更の様子 */
const MOVED_WAITS: Record<MovedHow, string> = {
  follow: '移した先へ送ります',
  wait: '移した先を確かめています',
  confirm: '別の保管庫へ移されています',
  open: '共有の保管庫を開くと送れます',
  lost: 'ほかの保管庫に移されました',
};

/** 移された記録の変更を、どうするか */
export function movedNoteText({ how, vault }: Extract<Waiting, { step: 'moved' }>): string {
  switch (how) {
    case 'follow':
    case 'wait':
      return 'この記録は、別の保管庫へ移されました。まだ送っていない変更は、移した先を受け取ってから送ります。';
    case 'confirm':
      return vault
        ? `この記録は「${vaultName(vault)}」へ移されました。まだ送っていない変更も、そこへ入れますか。入れると、${seenAfterText(vault)}`
        : MOVED_WAITS.confirm;
    case 'open':
      return 'この記録は、共有の保管庫へ移されました。設定から共有の保管庫を開くと、まだ送っていない変更も送れます。';
    case 'lost':
      return 'ほかの保管庫に移されました。まだ送っていない変更を、自分だけの保管庫に入れるか、捨てるかを選んでください。この端末にない書類は入りません。';
  }
}

/** いま進んでいて、待てば終わる */
export const isSending = (waiting: Waiting, delivery: Delivery): boolean =>
  waiting.step === 'send' && (delivery === 'now' || delivery === 'check');

export function waitingText(waiting: Waiting, delivery: Delivery): string {
  switch (waiting.step) {
    case 'send':
      return SENDING[delivery];
    case 'choose':
      return '変更が重なりました';
    case 'moved':
      return MOVED_WAITS[waiting.how];
    case 'gone':
      return 'サーバーからなくなっています';
    case 'update-required':
      return 'アプリを新しくすると送れます';
    case 'refused':
      return '送れませんでした';
  }
}

/** 脇に置いた理由と、どうすれば送れるか */
const REFUSALS: Record<Exclude<RefusedCode, 'too-large'>, string> = {
  'too-many-reminders':
    'リマインダーの数が上限に達したので、送れませんでした。済んだものを消すと、足せます。',
  'too-many-products':
    '登録できる数に達したので、送れませんでした。使わないものを消してから、設定の「消したもの」で完全に消すと、また送れます。',
  'storage-full':
    '保存できる量に達したので、送れませんでした。使わないものを消してから、設定の「消したもの」で完全に消すと、また送れます。',
  'too-many-files': `まとめた結果、写真と PDF が ${String(MAX_FILES)} を超えました。書類を消すと、送れるようになります。`,
  'file-storage-full':
    '書類を置ける量に達したので、送れませんでした。使わない書類を消してから、設定の「消したもの」で完全に消すと、次の日に空きます。',
  'view-only':
    'この保管庫では「見るだけ」になったので、送れませんでした。自分だけの保管庫に入れるか、捨てるかを選んでください。オーナーが「編集できる」に戻したら、もう一度送れます。',
  'file-lost': '送る前の書類が、この端末から消えていました。消えた分を外すと、残りを送れます。',
  unreadable:
    'ほかの端末の変更とまとめると、開けない記録になるので、送っていません。この端末の変更は残っています。アプリを新しくしてから、もう一度送ってください。送れなければ、内容を控えてから、変更を捨てて入れ直してください。',
  rejected: 'この変更は受け付けられませんでした。アプリを新しくしてから、もう一度送ってください。',
};

interface Sized {
  readonly note?: string;
  readonly warranties: readonly object[];
  readonly documents?: readonly object[];
  readonly links?: readonly object[];
  readonly history?: readonly object[];
  readonly purchases?: readonly object[];
  readonly stocks?: readonly object[];
  readonly care?: readonly object[];
  readonly careLog?: readonly object[];
  readonly fuel?: readonly Fill[];
  readonly lots?: readonly object[];
  readonly trades?: readonly object[];
  readonly dividendLog?: readonly object[];
  readonly benefits?: readonly object[];
}

/** 大きすぎて保存できないときに、どの欄を短くすればよいか。いちばん場所を取っている欄を示す */
export function shorteningText(product: Sized): string {
  const { note, warranties, documents = [], links = [], history = [], purchases = [] } = product;
  const { stocks = [], care = [], careLog = [] } = product;
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  // 保証が 1 つだけなら、減らしても足しにならない
  const spare = warranties.length > 1 ? bytes(warranties) : 0;
  const long = note ? bytes(note) : 0;
  const files = documents.length > 0 ? bytes(documents) : 0;
  const pasted = links.length > 0 ? bytes(links) : 0;
  const past = history.length > 0 ? bytes(history) : 0;
  // 家にある量は 12 回までで小さいので、買った記録と合わせて数える
  const bought = purchases.length > 0 ? bytes([purchases, stocks]) : 0;
  const cared = care.length + careLog.length > 0 ? bytes([care, careLog]) : 0;
  // 古い給油は、断る前にまとめてある。残る分だけを数え、消すことは勧めない
  const fuel = fillsOf(product).slice(-MIN_FILLS);
  const filled = fuel.length > 0 ? bytes(fuel) : 0;
  const { lots = [], trades = [], dividendLog = [], benefits = [] } = product;
  const owned = lots.length > 0 ? bytes(lots) : 0;
  if (owned >= 1024 && owned > Math.max(long, spare, files, pasted)) {
    return '持ち分の口座や店の名前を短くするか、使わない持ち分を消してください。';
  }
  const given = benefits.length > 0 ? bytes(benefits) : 0;
  if (given >= 1024 && given > Math.max(long, spare, files, pasted, owned)) {
    return '株主優待のメモを短くするか、使わない優待を消してください。';
  }
  const paid = dividendLog.length > 0 ? bytes(dividendLog) : 0;
  if (paid >= 1024 && paid > Math.max(long, spare, files, pasted, owned)) {
    return '入った配当の、古い記録を消してください。';
  }
  // 古い売買は、断る前にまとめてある。まとめられないものだけが残っている
  const traded = trades.length > 0 ? bytes(trades) : 0;
  if (traded >= 2048 && traded > Math.max(long, spare, files, pasted, owned, paid)) {
    return '売買の記録の、「実際の数に合わせる」より前の、古いものを消してください。';
  }
  if (filled >= 1024 && filled > Math.max(long, spare, files, pasted, past, bought, cared)) {
    return '給油の店とメモを短くしてください。';
  }
  if (cared >= 1024 && cared > Math.max(long, spare, files, pasted, past, bought)) {
    return 'メンテの店とメモを短くするか、古い記録を消してください。';
  }
  if (bought >= 1024 && bought > Math.max(long, spare, files, pasted, past)) {
    return '買った記録の店とメモを短くするか、古い記録を消してください。';
  }
  if (past >= 1024 && past > Math.max(long, spare, files, pasted)) {
    return '更新と金額の記録を減らしてください。';
  }
  if (pasted >= 1024 && pasted > Math.max(long, spare, files)) {
    return 'リンクを減らすか、短い URL にしてください。';
  }
  if (files >= 1024 && files > Math.max(long, spare)) return '書類を減らしてください。';
  // ほかの項目が場所を取っている
  if (long + spare < 1024) return '入れた内容を短くしてください。';
  return long >= spare
    ? '「メモ」を短くしてください。'
    : '保証を減らすか、保証の名前を短くしてください。';
}

/** 消すときは、空きがあっても断られることがある */
export function refusalText(reason: RefusedCode, removing: boolean, product: Sized): string {
  if (removing && reason === 'storage-full') {
    return '消した印を付ける場所がありません。設定の「消したもの」からほかの何かを完全に消すと、送れるようになります。';
  }
  return reason === 'too-large'
    ? `まとめた内容が多すぎて、送れませんでした。編集して、${shorteningText(product)}`
    : REFUSALS[reason];
}

export function monthsText(months: number): string {
  const [years, rest] = [Math.floor(months / 12), months % 12];
  return [years > 0 && `${String(years)} 年`, rest > 0 && `${String(rest)} か月`]
    .filter(Boolean)
    .join(' ');
}

function warrantyText(warranty: Warranty): string {
  const starts = warranty.startsOn ? `${dateText(warranty.startsOn)}から ` : '';
  const ends =
    warranty.endsOn === undefined
      ? monthsText(warranty.months)
      : `${dateText(warranty.endsOn)}まで`;
  const { name, maker, model } = warranty;
  const device = name === undefined ? [] : [maker, model].filter((text) => text !== undefined);
  return (
    linesOf(
      `${warrantyName(warranty)} ${starts}${ends}`,
      device.length > 0 && oneLine(device.join(' ')),
    ) + noticeText(warranty.notice)
  );
}

/** 初めの値のままなら、何も出さない */
const noticeText = (notice: readonly number[] | undefined): string =>
  notice === undefined
    ? ''
    : notice.length === 0
      ? '\n知らせない'
      : `\n${notice.map(String).join('・')} 日前に知らせる`;

const linesOf = (...lines: readonly (string | false | undefined)[]): string =>
  lines.filter((line) => line !== undefined && line !== false && line !== '').join('\n');

const deadlineText = (deadline: Deadline): string =>
  linesOf(
    `${oneLine(deadline.name)} ${dateText(deadline.dueOn)}`,
    // 長さのない「自動で続く」を、手続きが要るものと見分けられるように、記録のとおりに出す
    ACTION_NAMES[isKnownAction(deadline.action) ? deadline.action : 'end'] +
      (deadline.months === undefined ? '' : `、${String(deadline.months)} か月ごと`),
  ) + noticeText(deadline.notice);

type Named = Pick<
  Product,
  | 'deadlines'
  | 'payments'
  | 'care'
  | 'kind'
  | 'asset'
  | 'lots'
  | 'trades'
  | 'tradeSums'
  | 'stockSplits'
> &
  Partial<Pick<Product, 'warranties'>>;

/** 重なりの片方の記録と、もう片方の記録 */
interface Sides {
  readonly own: Named;
  readonly other: Named;
  readonly side: Side;
}

/** 両方で違うときだけ、どの保証の書類かを書く。片方で消した保証は、もう片方の名前を出す */
function itsWarrantyText(
  item: { readonly warrantyId?: string },
  { own, other }: Sides,
  opposite: { readonly warrantyId?: string } | undefined,
): string | undefined {
  if (!opposite || item.warrantyId === opposite.warrantyId) return undefined;
  const { warranties = [] } = own;
  const all = [...warranties, ...(other.warranties ?? [])];
  const found = warrantyOf(
    { ...(own.kind !== undefined && { kind: own.kind }), warranties: all },
    item,
  );
  return `保証：${found ? warrantyName(found) : 'なし'}`;
}

/**
 * 記録が指す、期限か支払いかメンテの名前。片方で消していても、もう片方に残っていれば、その名前を出す
 * @param otherId もう片方の値が指すもの。どちらも名前が分からなくて違うものなら、見分けられるようにする
 */
function nameIn(
  list: 'deadlines' | 'payments' | 'care',
  id: string,
  { own, other, side }: Sides,
  otherId?: string,
): string {
  const find = (target: string) =>
    [...(own[list] ?? []), ...(other[list] ?? [])].find((item) => item.id === target)?.name;
  const name = find(id);
  if (name !== undefined) return oneLine(name);
  const isDouble = otherId !== undefined && otherId !== id && find(otherId) === undefined;
  return side === 'theirs' && isDouble ? '別の消したもの' : '消したもの';
}

const paymentText = (
  { name, deadlineId, stoppedOn, loan }: Payment,
  sides: Sides,
  other: Payment | undefined,
  amountText: AmountText,
): string =>
  linesOf(
    oneLine(name),
    deadlineId !== undefined &&
      `「${nameIn('deadlines', deadlineId, sides, other?.deadlineId)}」の更新と一緒に払う`,
    stoppedOn !== undefined && `${dateText(stoppedOn)}に止めた`,
    loan &&
      `ローンの残高 ${amountText(loan.balance)}（${dateText(loan.on)}）、金利 年 ${rateText(loan.rate)}%`,
  );

function historyText(
  entry: HistoryEntry,
  sides: Sides,
  other: HistoryEntry | undefined,
  amountText: AmountText,
): string {
  const { on, deadlineId, previousDueOn, paymentId, amount, every, note } = entry;
  const price = [
    paymentId !== undefined && nameIn('payments', paymentId, sides, other?.paymentId),
    amount !== undefined && amountText(amount),
    every !== undefined && `${String(every)} か月ごと`,
  ];
  return linesOf(
    dateText(on),
    deadlineId !== undefined &&
      `「${nameIn('deadlines', deadlineId, sides, other?.deadlineId)}」を更新`,
    previousDueOn !== undefined && `前の期限 ${dateText(previousDueOn)}`,
    price.filter(Boolean).join(' '),
    note,
  );
}

const cancellationText = ({ web, url, phone, fee, note }: Cancellation): string =>
  linesOf(
    web !== undefined && (web ? 'Web でできる' : 'Web ではできない'),
    url,
    phone !== undefined && `電話 ${oneLine(phone)}`,
    fee !== undefined && `違約金 ${oneLine(fee)}`,
    note,
  );

/** どう手放したか。新しい画面が足した値は、名前が分からない */
export const howText = (how: string): string =>
  isKnownHow(how) ? DISPOSAL_NAMES[how] : 'ほかの手放し方';

const disposalText = ({ how, amount, to, note }: Disposal, amountText: AmountText): string =>
  linesOf(
    how !== undefined && howText(how),
    amount !== undefined && amountText(amount),
    to !== undefined && `相手 ${oneLine(to)}`,
    note,
  );

export const quantityText = ({
  quantity,
  unit = '',
}: {
  readonly quantity: number;
  readonly unit?: string | undefined;
}): string => `${String(quantity)} ${oneLine(unit)}`.trimEnd();

/** 量に、文の続きをつなぐ。「3 本です」「1.5 kg です」のように、英数字の後だけ空ける */
export function quantityWith(
  quantity: Parameters<typeof quantityText>[0],
  following: string,
): string {
  const text = quantityText(quantity);
  return `${text}${/[a-z\d]$/i.test(text) ? ' ' : ''}${following}`;
}

/** 「買った」と一緒に、数えた量にも足したとき */
export const recountedText = (after: Pick<StockInput, 'quantity' | 'unit'>): string =>
  `家にある量は ${quantityWith(after, 'になりました。')}`;

/** 「1 kg あたり」「1 本あたり」。量が入っていなければ「1 回あたり」 */
export function perUnitText({ quantity, unit }: Pick<Purchase, 'quantity' | 'unit'>): string {
  if (quantity === undefined) return '1 回あたり';
  const one = quantityText({ quantity: 1, unit: unit ?? 'つ' });
  return `${one}${/[a-z]$/i.test(one) ? ' ' : ''}あたり`;
}

const purchaseText = (
  { on, price, quantity, unit, shop, note }: Purchase,
  amountText: AmountText,
): string =>
  linesOf(
    `${dateText(on)}に買った`,
    price !== undefined && amountText(price),
    quantity !== undefined && quantityText({ quantity, unit }),
    shop !== undefined && oneLine(shop),
    note,
  );

const stockText = ({ on, quantity, unit, extra }: Stock): string =>
  linesOf(
    `${dateText(on)}に、家に ${quantityText({ quantity, unit })}`,
    extra !== undefined &&
      `買った記録より ${quantityWith({ quantity: extra, unit }, '多いのを、そのままにした')}`,
  );

/** 1 行ずつ「項目 値」にする */
const rowsText = (rows: readonly (readonly [string, string])[]): string =>
  linesOf(...rows.map((row) => row.join(' ')));

const careTaskText = (task: CareTask): string =>
  linesOf(oneLine(task.name), ...intervalTexts(task)) + noticeText(task.notice);

const careRecordText = (
  { on, taskId, price, shop, odometer, note }: CareRecord,
  sides: Sides,
  other: CareRecord | undefined,
  amountText: AmountText,
): string =>
  linesOf(
    `${dateText(on)}に「${nameIn('care', taskId, sides, other?.taskId)}」をやった`,
    price !== undefined && amountText(price),
    shop !== undefined && oneLine(shop),
    odometer !== undefined && distanceText(odometer),
    note,
  );

const fillText = (
  { on, price, quantity, odometer, partial, shop, note }: Fill,
  amountText: AmountText,
): string =>
  linesOf(
    `${dateText(on)}に給油`,
    price !== undefined && amountText(price),
    quantity !== undefined && `${quantity.toLocaleString('ja-JP')} L`,
    partial && '満タンではない',
    odometer !== undefined && distanceText(odometer),
    shop !== undefined && oneLine(shop),
    note,
  );

const linkText = ({ type, name, url }: ProductLink): string =>
  `${name === DOCUMENT_NAMES[type] ? name : `${DOCUMENT_NAMES[type]} ${oneLine(name)}`}\n${url}`;

type AmountText = (amount: number, digits?: number) => string;
/** 値段か買値と、それがいくつ分か */
export const unitPriceText = (
  asset: Asset | undefined,
  price: number,
  amountText: AmountText,
): string =>
  `${pricedUnitText(asset)} ${amountText(shownPrice(asset, price), priceDecimals(asset))}`;

const assetText = (
  {
    type,
    typeChosen,
    code,
    sector,
    region,
    purity,
    holder,
    profile,
    highDividend,
    payoutRatio,
    yieldRate,
    paid,
    ...others
  }: Asset,
  showsCurrency: boolean,
  amountText: AmountText,
): string =>
  linesOf(
    assetTypeName({ type, ...(typeChosen && { typeChosen }) }),
    showsCurrency && (isDollar({ type, ...others }) ? 'ドル建て' : '円建て'),
    isCrypto({ type }) && `枚数は小数 ${String(quantityDecimals({ type, ...others }))} 桁まで`,
    isCheapCoin({ type, ...others }) && '1 枚の値段は 1 円未満',
    keepsBalance({ type }) && (holder === undefined ? '持ち主なし' : `${oneLine(holder)}の分`),
    ...[code, sector, region, purity].map((text) => text !== undefined && oneLine(text)),
    highDividend && '高配当の銘柄',
    payoutRatio !== undefined && `配当性向 ${String(payoutRatio)}%`,
    yieldRate !== undefined && `年の利回り ${rateText(yieldRate)}%`,
    paid && `円で払った額 ${amountText(paid.yen)}（${dateText(paid.on)}の残高の分）`,
    ...settlementTexts({ type, ...others }),
    ...bondTexts({ type, ...others }, dateText),
    profile?.text,
  );

const dividendText = (
  { amount, month, holdUntil, notice }: Dividend,
  asset: Asset | undefined,
  amountText: AmountText,
): string =>
  linesOf(
    `${String(month)}月ごろ`,
    `${pricedUnitText(asset)} ${amountText(amount)}`,
    holdUntil !== undefined && `${oneLine(holdText(holdUntil))}まで持つ（目安）`,
  ) + (holdUntil === undefined ? '' : noticeText(notice));

const dividendRecordText = (
  { on, amount, received }: DividendRecord,
  asset: Asset | undefined,
  amountText: AmountText,
): string =>
  linesOf(
    `${dateText(on)}に入った`,
    `${pricedUnitText(asset)} ${amountText(amount)}`,
    received !== undefined && `手取りの合計 ${amountText(received)}`,
  );

const benefitText = (
  benefit: Benefit,
  asset: Asset | undefined,
  amountText: AmountText,
  countText: (text: string) => string,
): string =>
  linesOf(
    benefitName(benefit),
    benefit.months.length > 0 && `${benefitMonths(benefit.months)}に権利が決まる`,
    ...benefitTexts(benefit, asset, amountText, countText),
    benefit.unused && '使わない（利回りに入れない）',
    benefit.note,
  );

const lotText = (
  lot: Lot,
  asset: Asset | undefined,
  amountText: AmountText,
  countText: (text: string) => string,
  isStart: boolean,
): string => {
  // 売買の記録があれば、いまの数ではない
  const start = isStart ? '始まりは ' : '';
  const { holder, account, wrapper, cost, boughtOn, shop, split } = lot;
  return linesOf(
    holder !== undefined && `${oneLine(holder)}の分`,
    account !== undefined && oneLine(account),
    wrapper !== undefined &&
      !isCrypto(asset) &&
      (isKnownWrapper(wrapper) ? WRAPPER_NAMES[wrapper] : oneLine(wrapper)),
    `${start}${countText(holdingText(asset, lot))}`,
    cost !== undefined && `買値 ${unitPriceText(asset, cost, amountText)}`,
    boughtOn !== undefined && `${dateText(boughtOn)}に買った`,
    rateTextIn(asset, lot),
    shop !== undefined && oneLine(shop),
    split && `${dateText(split.on)}に ${countText(holdingText(asset, split))}から精錬分割`,
    split?.into !== undefined && `受け取ったのは ${countText(`${String(split.into)} 本`)}`,
    split?.shop !== undefined && oneLine(split.shop),
    split?.fee !== undefined && `手数料 ${amountText(split.fee)}`,
    ...planTexts(lot, amountText),
  );
};

/** レートだけが違うこともあるので、選ぶ所に出す */
const rateTextIn = (
  asset: Asset | undefined,
  { usdSen }: Pick<Lot, 'usdSen'>,
): string | undefined =>
  isDollar(asset) && usdSen !== undefined
    ? `その日のレート 1 ドル ${usdRateText(usdSen)}円`
    : undefined;

const tradeText = (
  { on, kind, quantity, weight, price, cost, usdSen, from }: Trade,
  asset: Asset | undefined,
  amountText: AmountText,
  countText: (text: string) => string,
): string =>
  linesOf(
    `${dateText(on)}に${tradeName({ kind, from })}`,
    countText(holdingText(asset, { quantity, ...(weight !== undefined && { weight }) })),
    price !== undefined && unitPriceText(asset, price, amountText),
    cost !== undefined && `平均の買値 ${unitPriceText(asset, cost, amountText)}`,
    rateTextIn(asset, { ...(usdSen !== undefined && { usdSen }) }),
  );

const stockSplitText = (
  split: StockSplit,
  asset: Asset | undefined,
  lots: readonly Lot[] = [],
  countText: (text: string) => string,
): string =>
  linesOf(
    `${dateText(split.on)}に ${splitUnitText(asset, split)}の${splitName(asset, split)}`,
    !split.done && '予定',
    split.done && `当てた持ち分は ${String(split.lots?.length ?? 0)} つ`,
    ...(split.lots ?? []).map(({ id, quantity }) => {
      const holder = lots.find((lot) => lot.id === id)?.holder;
      return (
        quantity !== undefined &&
        `${holder === undefined ? '持ち分' : `${oneLine(holder)}の分`}は、分割の直後に ${countText(holdingText(asset, { quantity }))}`
      );
    }),
    ...lotsLeftOut({ ...(asset && { asset }), lots }, split).map(
      ({ holder }) => `${holder === undefined ? '持ち分' : `${oneLine(holder)}の分`}は、直さない`,
    ),
    split.keepsDividends && '配当の予定は直さない',
  );

/** 重なった所に、金額が出る */
export function showsAmount(conflict: Conflict): boolean {
  switch (conflict.item) {
    case 'price':
      return true;
    case 'purchase':
    case 'careLog':
    case 'fuel':
      return [conflict.mine, conflict.theirs].some((value) => value?.price !== undefined);
    case 'history':
    case 'disposal':
      return [conflict.mine, conflict.theirs].some((value) => value?.amount !== undefined);
    case 'lot':
    case 'trade':
    case 'stockSplit':
    case 'dividend':
    case 'dividendLog':
    case 'benefit':
      // 持っている数からも、額が分かる
      return true;
    case 'payment':
      return [conflict.mine, conflict.theirs].some((value) => value?.loan !== undefined);
    case 'asset':
      return [conflict.mine, conflict.theirs].some((value) => value?.paid !== undefined);
    default:
      return false;
  }
}

/**
 * 重なった所の、片方の値
 * @param own その側の記録。支払いと更新の記録が指す、期限と支払いの名前を出すのに使う
 * @param other もう片方の記録
 * @param hidesAmounts 金額を隠す
 */
export function sideText(
  conflict: Conflict,
  side: Side,
  own: Named = {},
  other: Named = {},
  hidesAmounts = false,
): string {
  const amountText = hidesAmounts ? () => HIDDEN_AMOUNT : priceText;
  const countText = (text: string) => (hidesAmounts ? HIDDEN_COUNT : text);
  // 持ち分・売買・配当の額は、その側の銘柄の通貨で読む
  const inDollars = isDollar(own.asset ?? other.asset);
  const quotedText = !inDollars ? amountText : hidesAmounts ? () => HIDDEN_DOLLARS : dollarText;
  const sides = { own, other, side };
  const opposite = side === 'mine' ? 'theirs' : 'mine';
  switch (conflict.item) {
    case 'deletion':
      return conflict.deletedBy === side ? '消す' : '残す';
    case 'warranty': {
      const warranty = conflict[side];
      return warranty ? warrantyText(warranty) : 'なし';
    }
    case 'document': {
      const document = conflict[side];
      return document && document.deletedAt === undefined
        ? linesOf(document.name, itsWarrantyText(document, sides, conflict[opposite]))
        : 'なし';
    }
    case 'link': {
      const link = conflict[side];
      return link
        ? linesOf(linkText(link), itsWarrantyText(link, sides, conflict[opposite]))
        : 'なし';
    }
    case 'deadline': {
      const deadline = conflict[side];
      return deadline ? deadlineText(deadline) : 'なし';
    }
    case 'payment': {
      const payment = conflict[side];
      return payment ? paymentText(payment, sides, conflict[opposite], amountText) : 'なし';
    }
    case 'history': {
      const entry = conflict[side];
      const textOf =
        !entry || !isInUsd(entry) ? amountText : hidesAmounts ? () => HIDDEN_DOLLARS : dollarText;
      return entry ? historyText(entry, sides, conflict[opposite], textOf) : 'なし';
    }
    case 'cancellation': {
      const cancellation = conflict[side];
      return (cancellation && cancellationText(cancellation)) || 'なし';
    }
    case 'disposal': {
      const disposal = conflict[side];
      return (disposal && disposalText(disposal, amountText)) || 'なし';
    }
    case 'standard': {
      const standard = conflict[side];
      return standard ? quantityText(standard) : 'なし';
    }
    case 'purchase': {
      const purchase = conflict[side];
      return purchase ? purchaseText(purchase, amountText) : 'なし';
    }
    case 'stock': {
      const stock = conflict[side];
      return stock ? stockText(stock) : 'なし';
    }
    case 'care': {
      const task = conflict[side];
      return task ? careTaskText(task) : 'なし';
    }
    case 'careLog': {
      const record = conflict[side];
      return record ? careRecordText(record, sides, conflict[opposite], amountText) : 'なし';
    }
    case 'fuel': {
      const fill = conflict[side];
      return fill ? fillText(fill, amountText) : 'なし';
    }
    case 'vehicle': {
      const vehicle = conflict[side];
      return rowsText(vehicleRows(vehicle)) || 'なし';
    }
    case 'vehicleNumbers': {
      const numbers = conflict[side];
      return rowsText(numberRows(numbers)) || 'なし';
    }
    case 'asset': {
      const asset = conflict[side];
      const showsCurrency = isDollar(asset) || isDollar(conflict[opposite]);
      return asset ? assetText(asset, showsCurrency, amountText) : 'なし';
    }
    case 'lot': {
      const lot = conflict[side];
      const isStart = lot !== undefined && [own, other].some((each) => isTraded(each, lot.id));
      return lot ? lotText(lot, own.asset ?? other.asset, quotedText, countText, isStart) : 'なし';
    }
    case 'trade': {
      const trade = conflict[side];
      return trade ? tradeText(trade, own.asset ?? other.asset, quotedText, countText) : 'なし';
    }
    case 'stockSplit': {
      const split = conflict[side];
      return split ? stockSplitText(split, own.asset ?? other.asset, own.lots, countText) : 'なし';
    }
    case 'dividend': {
      const dividend = conflict[side];
      return dividend ? dividendText(dividend, own.asset ?? other.asset, quotedText) : 'なし';
    }
    case 'dividendLog': {
      const record = conflict[side];
      return record ? dividendRecordText(record, own.asset ?? other.asset, quotedText) : 'なし';
    }
    case 'benefit': {
      const benefit = conflict[side];
      return benefit
        ? benefitText(benefit, own.asset ?? other.asset, amountText, countText)
        : 'なし';
    }
    case 'schedule':
      return scheduleSummary(conflict[side]);
    case 'picture':
      return conflict[side] ? 'この写真' : '写真なし';
    case 'purchasedOn': {
      const date = conflict[side];
      return date === undefined ? 'なし' : dateText(date as CalendarDate);
    }
    case 'disposedOn': {
      const date = conflict[side];
      const { short, notYet } = partingOf(own);
      return date === undefined ? notYet : `${dateText(date as CalendarDate)}${short}`;
    }
    case 'price': {
      const price = conflict[side];
      return price === undefined ? 'なし' : amountText(price);
    }
    default:
      return conflict[side] ?? 'なし';
  }
}

/** エージェントに付けた名前。改行などで、ほかの文に見せかけられないようにする */
export const agentName = ({ name }: AgentMark): string => oneLine(name);

/** 「(名前) が登録」。いまある製品を書き換えたら「(名前) が直した」 */
export const agentDeed = (agent: AgentMark): string =>
  `${agentName(agent)} が${agent.action === 'added' ? '登録' : '直した'}`;

/**
 * 「製品の名前、型番（空にした）、保証 2 つ、消した保証 1 つ、説明書」
 * @param only 渡せば、この項目だけ
 */
export function uncheckedText(product: Product | NewerProduct, only?: readonly string[]): string {
  // 足したばかりなら、入れた値段と残高も並べる
  const isAdded = product.agent?.action === 'added';
  const shown = only ?? (isAdded ? uncheckedItems(product) : itemsToCheck(product));
  const keys = [...new Set(shown.map((key) => askedKeyOf(key) ?? key))];
  const isGone = (key: string) => itemValue(product, key).value === undefined;
  const kind = kindOf(product);
  const names = (Object.keys(ITEM_NAMES) as (keyof typeof ITEM_NAMES)[]).flatMap((key) => {
    const name = itemName(key, kind);
    return keys.includes(key) ? [isGone(key) ? `${name}（空にした）` : name] : [];
  });
  const counts = (
    [
      'warranty',
      'link',
      'deadline',
      'payment',
      'history',
      'purchase',
      'stock',
      'care',
      'careLog',
      'fuel',
      'lot',
      'trade',
      'stockSplit',
      'quote',
      'balance',
      'dividend',
      'dividendLog',
      'benefit',
    ] as const
  ).flatMap((item) => {
    const marked = keys.filter((key) => key.startsWith(`${item}:`));
    const gone = marked.filter(isGone).length;
    const left = marked.length - gone;
    return [
      left > 0 && `${CONFLICT_NAMES[item]} ${String(left)} つ`,
      gone > 0 &&
        `${item === 'link' ? '外した' : '消した'}${CONFLICT_NAMES[item]} ${String(gone)} つ`,
    ];
  });
  const rounds = keys.filter((key) => roundOfKey(key) !== undefined).length;
  const plans = keys.filter((key) => lotOfPlanKey(key) !== undefined).length;
  const manual = keys.includes(MANUAL_ITEM) && DOCUMENT_NAMES.manual;
  // 新しい画面が足した項目は、名前が分からない
  return (
    [
      ...names,
      ...counts,
      plans > 0 && `積立・再投資の設定 ${String(plans)} つ`,
      rounds > 0 && `買い増さなかった再投資 ${String(rounds)} 回`,
      manual,
    ]
      .filter(Boolean)
      .join('、') || 'ほかの項目'
  );
}

/** いつの変更か。今日と昨日は、そう書く */
export function dateTimeText(time: number, now = new Date()): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at.toDateString() === now.toDateString()) return `今日 ${clock}`;
  if (at.toDateString() === yesterday.toDateString()) return `昨日 ${clock}`;
  const date = at.toLocaleDateString('ja-JP', {
    ...(at.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
  });
  return `${date} ${clock}`;
}

/** 呼び名。なければ、製品の名前 */
export const calledName = ({ nickname, name }: Pick<Product, 'nickname' | 'name'>): string =>
  nickname ?? name;

/** そろそろ買うものを、端末の「共有」で送るところ */
export const SHARE_TEXTS = {
  about: '送るのは、印を付けたものの名前だけです。',
  empty: '送るものに、1 つ以上印を付けてください。',
  unshared: '共有できませんでした。「コピー」を押して、送りたい所に貼り付けてください。',
  copied: 'コピーしました。送りたい所に貼り付けてください。',
  uncopied: 'コピーできませんでした。下の欄を長く押して、コピーしてください。',
} as const;

const PERSONAL_VAULT = '自分';
const UNKNOWN_PERSON = '名前を開けない人';

/** 保管庫の名前。どの画面でも、これで出す。共有の保管庫も「自分」と名付けられるので、見分けられるようにする */
export const vaultName = ({
  isPersonal,
  name,
}: Pick<VaultChoice, 'isPersonal' | 'name'>): string =>
  isPersonal
    ? PERSONAL_VAULT
    : name === null
      ? '共有の保管庫'
      : looksLikeWord(name, PERSONAL_VAULT)
        ? `${name}（共有）`
        : name;

/** 入れ先を選ぶときの名前。だれかに見えるかを添える */
export const vaultChoiceText = (vault: VaultChoice): string =>
  vault.isPersonal
    ? `${PERSONAL_VAULT}（あなただけ）`
    : vault.name === null || looksLikeWord(vault.name, PERSONAL_VAULT)
      ? vaultName(vault)
      : `${vault.name}（共有）`;

/** 「ふたりの保管庫」 */
export function vaultTitle(vault: VaultChoice): string {
  const name = vaultName(vault);
  return name.endsWith('保管庫') ? name : `${name}の保管庫`;
}

const SELF = 'あなた';

/** リマインダーを知らせる相手 */
export function peopleText(to: Schedule['to'], { people }: VaultChoice, accountId: string): string {
  if (typeof to === 'string') return '全員';
  return to
    .map((id) => {
      if (id === accountId) return SELF;
      const person = people.find((each) => each.accountId === id);
      return person
        ? personText(person, people)
        : people.length > 0
          ? 'もういない人'
          : UNKNOWN_PERSON;
    })
    .join('、');
}

/** 人の名前。同じ名前の人がいるか、自分に見える名前なら、参加した日を添える */
export function personText(person: VaultPerson, people: readonly VaultPerson[]): string {
  if (person.isSelf) return SELF;
  const name = person.name ?? UNKNOWN_PERSON;
  const isSame = people.some(
    (other) => other.accountId !== person.accountId && other.name === person.name,
  );
  if (!isSame && !looksLikeWord(name, SELF)) return name;
  const joined = new Date(person.joinedAt).toLocaleDateString('ja-JP', { dateStyle: 'long' });
  return `${name}（${joined}に参加）`;
}

/** 「見られる人：あなた、はるか、あおい」。自分、オーナー、ほかの人の順 */
export function viewersText({ isPersonal, people }: VaultChoice): string {
  if (isPersonal) return '見られる人：あなただけ';
  if (people.length === 0) return '見られる人は、つながると出ます';
  const rank = ({ isSelf, isOwner }: VaultPerson) => (isSelf ? 0 : isOwner ? 1 : 2);
  const names = [...people]
    .sort((a, b) => rank(a) - rank(b))
    .map((person) => personText(person, people));
  return `見られる人：${names.join('、')}`;
}

/** 入れた人。まだ分からなければ null */
export function creatorText(
  entry: Pick<ProductEntry, 'createdBy'>,
  vault: VaultChoice,
): string | null {
  const creator = creatorOf(entry, vault);
  return creator && personText(creator, vault.people);
}

/** 移した後に、見られなくなる人 */
export const unseenAfterText = (from: readonly VaultChoice[]): string => {
  const shared = from.filter(({ isPersonal }) => !isPersonal);
  return shared.length === 1 && from.length === 1
    ? 'この保管庫の人には見えなくなります。'
    : `${shared.map((vault) => `「${vaultName(vault)}」`).join('と')}の人には見えなくなります。`;
};

/** 移した後に、見られるようになる人 */
export const seenAfterText = (to: VaultChoice): string =>
  to.isPersonal
    ? '見られるのは、あなただけになります。'
    : `「${vaultName(to)}」の全員が見られるようになります。${viewersText(to)}。`;

export const arrivedText = (to: VaultChoice): string => `「${vaultName(to)}」へ移しました。`;

/** まとめて移した結果 */
export function movedText({ moved, left, problem }: MoveResult, to: VaultChoice): string {
  const done = `${String(moved)} 件を「${vaultName(to)}」へ移しました。`;
  if (left.length === 0) return done;
  return `${done}残りの ${String(left.length)} 件は、移せませんでした。${problem ? moveProblemText(problem) : ''}`;
}

/** 「見るだけ」の人に出す文 */
export function viewOnlyText({ people }: Pick<VaultChoice, 'people'>): string {
  const owner = people.find(({ isOwner }) => isOwner);
  const asking = owner
    ? `直したいときは、オーナーの${
        owner.name === null ? UNKNOWN_PERSON : `${owner.name}さん`
      }に頼んでください。`
    : '';
  return `この保管庫は「見るだけ」です。${asking}`;
}

/** 製品の名前と型番 */
export const modelTitle = ({ name, model }: Pick<Product, 'name' | 'model'>): string =>
  model === undefined ? name : `${name} ${model}`;

/** 一覧などで、1 つの製品を表す文 */
export const productTitle = (product: Pick<Product, 'nickname' | 'name' | 'model'>): string =>
  product.nickname ?? modelTitle(product);

/** 直せない理由 */
export const LOCKED = {
  newer:
    '新しい版のアプリで書かれています。見ることはできます。直すときは、アプリを新しくしてください。',
  unread: 'この記録には、まだ読めない変更があります。いま出ているのは、その前の内容です。',
};

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;
export const REPEAT_NAMES: Record<Repeat, string> = {
  once: '1 回だけ',
  daily: '毎日',
  weekly: '曜日',
  monthly: '毎月',
};

/** 「07:15」を「7:15」に */
const clockText = (time: string): string => time.replace(/^0/, '');

/** 「毎週 月・木 7:15」。この版が知らない繰り返しなら、時刻だけ */
export function scheduleText({ repeat, time, date, weekdays = [], day }: Schedule): string {
  const on =
    repeat === 'once' && date !== undefined
      ? dateText(date)
      : repeat === 'daily'
        ? '毎日'
        : repeat === 'weekly'
          ? `毎週 ${[...weekdays]
              .sort((a, b) => a - b)
              .map((each) => WEEKDAYS[each] ?? '')
              .join('・')}`
          : repeat === 'monthly' && day !== undefined
            ? `毎月 ${String(day)} 日`
            : '';
  return [on, clockText(time)].filter(Boolean).join(' ');
}

export const againText = (again: number): string =>
  again === 0 ? 'しない' : `1 時間おきに ${String(again)} 回`;

/** 重なったときに、どちらを残すかを選べるだけの中身 */
const scheduleSummary = (schedule: Schedule | undefined): string =>
  schedule === undefined
    ? 'なし'
    : [
        scheduleText(schedule),
        `知らせる相手 ${typeof schedule.to === 'string' ? '全員' : `${String(schedule.to.length)} 人`}`,
        `知らせ直す ${againText(schedule.again)}`,
        ...(schedule.hidesText ? ['文を出さない'] : []),
      ].join('、');

/** リマインダーの回の日時。端末がどこにあっても、日本の時刻で出す */
export function roundText(at: number, now: number): string {
  const [date, today] = [dateInJapan(at), dateInJapan(now)];
  const clock = new Date(at).toLocaleTimeString('ja-JP', {
    ...{ timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' },
  });
  if (date === today) return `今日 ${clock}`;
  if (date === addDays(today, 1)) return `明日 ${clock}`;
  if (date === addDays(today, -1)) return `昨日 ${clock}`;
  const [year, month, day] = date.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(date).getUTCDay()] ?? '';
  const isSameYear = date.slice(0, 4) === today.slice(0, 4);
  return `${isSameYear ? '' : `${String(year)}年`}${String(month)}月${String(day)}日（${weekday}）${clock}`;
}
