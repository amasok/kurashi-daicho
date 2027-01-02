import type { ComponentType, ReactNode } from 'react';
import type { LinkingKind } from '@torisetsu/domain/library';
import type { FixPlace } from '../application/missing.ts';

/** 画面の移り方。app/ が決めて渡す */
export interface Navigation {
  readonly Link: ComponentType<{
    to: string;
    className?: string;
    'aria-label'?: string;
    'aria-current'?: 'page' | undefined;
    children: ReactNode;
  }>;
  readonly goTo: (path: string, options?: { replace?: boolean }) => void;
  /** 1 つ前の画面に戻る。アプリの外から直接来たときは、`fallback` へ */
  readonly goBack: (fallback: string) => void;
  /** 場所を変えずに、先の画面へ進む */
  readonly slideTo: (change: () => void) => void;
  /** 下から出るシート */
  readonly Sheet: ComponentType<{
    title: ReactNode;
    /** 読み上げる名前。なければ「登録」 */
    label?: string;
    /** 閉じるボタンの文。なければ「やめる」 */
    closeText?: string;
    onClose: () => void;
    children: ReactNode;
  }>;
  /** 右へ払うと「やった」になる行。`at` は指を離した時刻 */
  readonly SwipeDone: ComponentType<{
    disabled: boolean;
    onDone: (at: number) => void;
    children: ReactNode;
  }>;
  /** 済んで消える行を、消す前に少しだけおおう */
  readonly Cheer: ComponentType<{ onEnd: () => void }>;
  /** ボタンで「やった」にしたことを、震えと、`row` の上の印で伝える */
  readonly cheer: (row: Element | null) => void;
  /** 動いて現れるチェック */
  readonly Tick: ComponentType;
}

/** 道の中の、記録ごとに変わる所 */
interface Part<Value> {
  readonly pattern: string;
  /** なくてもよい。なければ、手前の `/` もない */
  readonly optional?: true;
  read(text: string | undefined): Value;
  write(value: Value): string | undefined;
}

const UUID = '[0-9a-f-]{36}';
/** メンテなどの短い ID (`careId`)。前からある長いものも読む */
const SHORT_ID = '[0-9a-f-]{12,36}';
/** 持ち分と値段。値段は日付で 1 つに決まる */
const LOT_OR_DAY = '[0-9a-f-]{10,36}';
const DAY = String.raw`\d{4}-\d{2}-\d{2}`;
const MONTH = String.raw`\d{4}-(?:0[1-9]|1[0-2])`;

const text = (pattern: string): Part<string> => ({
  pattern,
  read: (found = '') => found,
  write: (value) => value,
});
/** `new` なら、新しく足す。`null` にして渡す */
const orNew = (pattern: string): Part<string | null> => ({
  pattern: `new|${pattern}`,
  read: (found = 'new') => (found === 'new' ? null : found),
  write: (value) => value ?? 'new',
});
const optional = <Value extends string>(pattern: string): Part<Value | undefined> => ({
  pattern,
  optional: true,
  // `pattern` に合ったものだけが来る
  read: (found) => found as Value | undefined,
  write: (value) => value,
});

/** その記録に付けて足せる種類 */
const LINKING: Part<LinkingKind> = {
  pattern: 'contract|supply',
  read: (found) => found as LinkingKind,
  write: (value) => value,
};

type Parts = Readonly<Record<string, Part<unknown>>>;
interface Screen<P extends Parts = Parts> {
  /** `:名前` は、`parts` の同じ名前のもの */
  readonly path: string;
  /** 読み直すと、入力や撮った写真や、選んだものが消える */
  readonly isForm: boolean;
  readonly parts: P;
}

const view = <P extends Parts>(path: string, parts: P): Screen<P> => ({
  ...{ path, parts },
  isForm: false,
});
const form = <P extends Parts>(path: string, parts: P): Screen<P> => ({
  ...{ path, parts },
  isForm: true,
});
/** どの記録か */
const ID = { id: text(UUID) };
/** 1 つの記録の画面 */
const RECORD = '/products/:id';

/** 1 年分の配当の予定を直すときの `dividendPath` の 2 つ目。予定は、まとめて直す */
export const DIVIDEND_PLAN = 'plan';

/**
 * すべての画面。道・道から読むもの・入力の画面かを、ここだけに書く。画面を足すときは、ここに 1 行と、
 * record-screens.tsx の表に描くものを足す。お金の画面なら、`MONEY_SCREENS` と money-screens.tsx の表に足す。
 * どれかを忘れると、型エラーになる
 */
const SCREENS = {
  deadlines: view('/', {}),
  list: view('/list', {}),
  money: view('/money', {}),
  /** 資産の値段の、古いものだけを並べて更新する画面 */
  'stale-assets': view('/money/update', {}),
  /** 配当の予定・利回りの一覧・高配当の銘柄を選ぶ画面 */
  dividends: view('/money/dividends', {}),
  yields: view('/money/yields', {}),
  'high-dividends': form('/money/high-dividends', {}),
  /** 積立と再投資の設定の一覧 */
  plans: view('/money/plans', {}),
  /** 資産の合計の、月ごとの移り変わり */
  trend: view('/money/trend', {}),
  /** 1 か月のまとめ。`month` がなければ、いまの月 */
  month: view('/money/month/:month', { month: optional(MONTH) }),
  deleted: view('/settings/deleted', {}),
  export: view('/settings/export', {}),
  unsent: view('/unsent', {}),
  /** 登録。`kind` は、もう決まっている種類 */
  new: form('/products/new/:kind', { kind: optional<'asset'>('asset') }),
  product: view(RECORD, ID),
  edit: form(`${RECORD}/edit`, ID),
  /** この記録を対象にした、契約か消耗品の登録 */
  'new-linked': form(`${RECORD}/add/:kind`, { ...ID, kind: LINKING }),
  /** 重なった変更の、残すほうを選ぶ画面 */
  overlap: form(`${RECORD}/overlap`, ID),
  picture: form(`${RECORD}/picture`, ID),
  /** `warrantyId` は、はじめに選んでおく、結び付ける保証 */
  'new-document': form(`${RECORD}/documents/new/:warrantyId`, {
    ...ID,
    warrantyId: optional(UUID),
  }),
  document: view(`${RECORD}/documents/:documentId`, { ...ID, documentId: text(UUID) }),
  link: form(`${RECORD}/links/:linkId`, { ...ID, linkId: text(UUID) }),
  deadline: form(`${RECORD}/deadlines/:entryId`, { ...ID, entryId: orNew(UUID) }),
  payment: form(`${RECORD}/payments/:entryId`, { ...ID, entryId: orNew(UUID) }),
  history: form(`${RECORD}/history/:entryId`, { ...ID, entryId: text(UUID) }),
  /** 買った記録を 1 つずつ直す画面。足すのは、詳細と期限の画面の中で行う */
  purchase: form(`${RECORD}/purchases/:entryId`, { ...ID, entryId: text(UUID) }),
  /** 家にある量を 1 つずつ直す画面 */
  stock: form(`${RECORD}/stocks/:entryId`, { ...ID, entryId: text(SHORT_ID) }),
  /** メンテのやることを、1 つずつ足すか直す画面 */
  care: form(`${RECORD}/care/:entryId`, { ...ID, entryId: orNew(SHORT_ID) }),
  /** やった記録を 1 つずつ直す画面。足すのは、詳細と期限の画面の中で行う */
  'care-record': form(`${RECORD}/care-log/:entryId`, { ...ID, entryId: text(SHORT_ID) }),
  /** 給油を 1 つずつ直す画面。足すのは、詳細の中で行う */
  fill: form(`${RECORD}/fuel/:entryId`, { ...ID, entryId: text(SHORT_ID) }),
  /** 車の給油とメンテを、合わせて眺める画面 */
  'car-log': view(`${RECORD}/car-log`, ID),
  /** 車両情報と、ナンバーと車台番号 */
  vehicle: form(`${RECORD}/vehicle`, ID),
  /** 資産の持ち分を、1 つずつ足すか直す画面 */
  lot: form(`${RECORD}/lots/:entryId`, { ...ID, entryId: orNew(LOT_OR_DAY) }),
  /** 持ち分に、買い増したか、一部を売ったことを足す画面 */
  'new-trade': form(`${RECORD}/lots/:lotId/trade`, { ...ID, lotId: text(SHORT_ID) }),
  /** 持ち分の、積立と再投資を決める画面 */
  plan: form(`${RECORD}/lots/:lotId/plan`, { ...ID, lotId: text(SHORT_ID) }),
  /** 積立か再投資で足りない、1 日分の値段を入れる画面 */
  asked: form(`${RECORD}/asked/:on`, { ...ID, on: text(DAY) }),
  /** 売買を 1 つずつ直す画面 */
  trade: form(`${RECORD}/trades/:entryId`, { ...ID, entryId: text(SHORT_ID) }),
  /** 金の精錬分割を足す画面 */
  split: form(`${RECORD}/split`, ID),
  /** 株式分割か併合を、入れるか直す画面 */
  'stock-split': form(`${RECORD}/stock-splits/:entryId`, { ...ID, entryId: orNew(SHORT_ID) }),
  /** 資産の値段を、1 つずつ入れるか直す画面 */
  quote: form(`${RECORD}/quotes/:entryId`, { ...ID, entryId: orNew(LOT_OR_DAY) }),
  /** 現金・預金の残高を、1 つずつ入れるか直す画面 */
  balance: form(`${RECORD}/balances/:entryId`, { ...ID, entryId: orNew(DAY) }),
  /** 配当を足すか、直す画面。入った額は 1 つずつ */
  dividend: form(`${RECORD}/dividends/:entryId`, {
    ...ID,
    entryId: orNew(`${DIVIDEND_PLAN}|${SHORT_ID}`),
  }),
  /** 株主優待を足すか、直す画面 */
  benefit: form(`${RECORD}/benefits/:entryId`, { ...ID, entryId: orNew(SHORT_ID) }),
  /** 変動金利の債券の、利率だけを替える画面 */
  rate: form(`${RECORD}/rate`, ID),
  /** 会社のことを書く画面 */
  profile: form(`${RECORD}/profile`, ID),
} as const;

type Screens = typeof SCREENS;
export type ScreenName = keyof Screens;
type Values<P> = { readonly [Name in keyof P]: P[Name] extends Part<infer Value> ? Value : never };
/** 画面ごとの、道から読んだもの */
export type Routes = {
  readonly [Name in ScreenName]: { readonly screen: Name } & Values<Screens[Name]['parts']>;
};
export type Route = Routes[ScreenName];

/** お金から開いて、一覧の横か上に出す画面。コードは、記録の画面とは別の塊にある */
const MONEY_SCREENS = [
  'stale-assets',
  'dividends',
  'yields',
  'high-dividends',
  'plans',
  'trend',
  'month',
] as const;
export type MoneyScreen = (typeof MONEY_SCREENS)[number];
export const isMoneyRoute = (route: Route): route is Routes[MoneyScreen] =>
  MONEY_SCREENS.some((name) => name === route.screen);

/** 画面の道を作る */
function pathTo<Name extends ScreenName>(screen: Name, values: Values<Screens[Name]['parts']>) {
  const { path, parts }: Screen = SCREENS[screen];
  const given = values as Readonly<Record<string, unknown>>;
  return path.replace(/\/:(\w+)/g, (_, name: string) => {
    const written = parts[name]?.write(given[name]);
    return written === undefined ? '' : `/${written}`;
  });
}

const MATCHERS = Object.entries<Screen>(SCREENS).map(([screen, { path, parts }]) => {
  const source = path.replace(/\/:(\w+)/g, (_, name: string) => {
    const { pattern = '', optional: isOptional } = parts[name] ?? {};
    return isOptional ? `(?:/(?<${name}>${pattern}))?` : `/(?<${name}>${pattern})`;
  });
  return { screen, parts, pattern: new RegExp(`^${source}$`) };
});

/** 記録の画面でなければ null */
export function routeOf(path: string): Route | null {
  for (const { screen, parts, pattern } of MATCHERS) {
    const found = pattern.exec(path);
    if (!found) continue;
    const values = Object.entries(parts).map(([name, part]) => [
      name,
      part.read(found.groups?.[name]),
    ]);
    // 表の `parts` で読んだので、`Routes` の形になっている
    return { screen, ...Object.fromEntries(values) } as Route;
  }
  return null;
}

/** 読み直すと、入力や撮った写真や、選んだものが消える画面か */
export function isForm(path: string): boolean {
  const route = routeOf(path);
  return route !== null && SCREENS[route.screen].isForm;
}

export const DEADLINES_PATH = '/';
export const LIST_PATH = '/list';
export const MONEY_PATH = '/money';
export const STALE_ASSETS_PATH = pathTo('stale-assets', {});
export const DIVIDENDS_PATH = pathTo('dividends', {});
export const YIELDS_PATH = pathTo('yields', {});
export const HIGH_DIVIDENDS_PATH = pathTo('high-dividends', {});
export const PLANS_PATH = pathTo('plans', {});
export const TREND_PATH = pathTo('trend', {});
/** @param month `2027-02` の形。なければ、いまの月 */
export const monthPath = (month?: string): string => pathTo('month', { month });
/** 下のメニューから開く、記録の画面。記録を開いている間も、その前に見ていたものを横に残す */
const TOP_SCREENS = {
  [DEADLINES_PATH]: 'deadlines',
  [LIST_PATH]: 'list',
  [MONEY_PATH]: 'money',
} as const;
export type TopPath = keyof typeof TOP_SCREENS;
export type TopScreen = (typeof TOP_SCREENS)[TopPath];
export const isTopPath = (path: string): path is TopPath => Object.hasOwn(TOP_SCREENS, path);
export const topScreen = (path: TopPath): TopScreen => TOP_SCREENS[path];
/** 登録。スマホの幅では、種類を選ぶ間は、前の画面の上にシートで出す */
export const NEW_RECORD_PATH = pathTo('new', { kind: undefined });
/** 資産の登録。種類は選ばせない */
export const NEW_ASSET_PATH = pathTo('new', { kind: 'asset' });
/** 古いブラウザには `showModal` がない。そのときは、シートにせず、画面で選んでもらう */
export const HAS_MODAL = 'HTMLDialogElement' in globalThis;
export const DELETED_PATH = pathTo('deleted', {});
export const EXPORT_PATH = pathTo('export', {});
export const UNSENT_PATH = pathTo('unsent', {});

export const productPath = (id: string): string => pathTo('product', { id });
export const editPath = (id: string): string => pathTo('edit', { id });
/** 契約か消耗品を、この記録を対象にして登録する画面 */
export const newLinkedPath = (id: string, kind: LinkingKind): string =>
  pathTo('new-linked', { id, kind });
export const overlapPath = (id: string): string => pathTo('overlap', { id });
export const picturePath = (id: string): string => pathTo('picture', { id });
export const vehiclePath = (id: string): string => pathTo('vehicle', { id });
export const carLogPath = (id: string): string => pathTo('car-log', { id });
export const splitPath = (id: string): string => pathTo('split', { id });
export const bondRatePath = (id: string): string => pathTo('rate', { id });
export const profilePath = (id: string): string => pathTo('profile', { id });
/** @param warrantyId はじめに選んでおく、結び付ける保証 */
export const newDocumentPath = (id: string, warrantyId?: string): string =>
  pathTo('new-document', { id, warrantyId });
export const documentPath = (id: string, documentId: string): string =>
  pathTo('document', { id, documentId });
export const linkPath = (id: string, linkId: string): string => pathTo('link', { id, linkId });
export const newTradePath = (id: string, lotId: string): string =>
  pathTo('new-trade', { id, lotId });
export const planPath = (id: string, lotId: string): string => pathTo('plan', { id, lotId });
export const askedPath = (id: string, on: string): string => pathTo('asked', { id, on });
export const historyPath = (id: string, entryId: string): string =>
  pathTo('history', { id, entryId });
export const purchasePath = (id: string, entryId: string): string =>
  pathTo('purchase', { id, entryId });
export const stockPath = (id: string, entryId: string): string => pathTo('stock', { id, entryId });
export const careRecordPath = (id: string, entryId: string): string =>
  pathTo('care-record', { id, entryId });
export const fillPath = (id: string, entryId: string): string => pathTo('fill', { id, entryId });
export const tradePath = (id: string, entryId: string): string => pathTo('trade', { id, entryId });
// 2 つ目を渡さなければ、新しく足す画面
export const deadlinePath = (id: string, entryId = 'new'): string =>
  pathTo('deadline', { id, entryId });
export const paymentPath = (id: string, entryId = 'new'): string =>
  pathTo('payment', { id, entryId });
export const carePath = (id: string, entryId = 'new'): string => pathTo('care', { id, entryId });
export const lotPath = (id: string, entryId = 'new'): string => pathTo('lot', { id, entryId });
/** 足りないものを入れる所 (`FixPlace`) */
export const fixPath = (id: string, lotId: string, at: FixPlace): string =>
  at === 'lot'
    ? lotPath(id, lotId)
    : at === 'adjust'
      ? newTradePath(id, lotId)
      : at === 'quote'
        ? quotePath(id)
        : at === 'edit'
          ? editPath(id)
          : tradePath(id, at.tradeId);
export const balancePath = (id: string, entryId = 'new'): string =>
  pathTo('balance', { id, entryId });
export const quotePath = (id: string, entryId = 'new'): string => pathTo('quote', { id, entryId });
export const dividendPath = (id: string, entryId = 'new'): string =>
  pathTo('dividend', { id, entryId });
export const benefitPath = (id: string, entryId = 'new'): string =>
  pathTo('benefit', { id, entryId });
export const stockSplitPath = (id: string, entryId = 'new'): string =>
  pathTo('stock-split', { id, entryId });
