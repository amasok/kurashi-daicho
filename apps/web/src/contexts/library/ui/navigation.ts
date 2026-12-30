import type { Kind } from '@torisetsu/domain/library';
import type { ComponentType, ReactNode } from 'react';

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

export const DEADLINES_PATH = '/';
export const LIST_PATH = '/list';
export const MONEY_PATH = '/money';
/** 資産の値段の、古いものだけを並べて更新する画面 */
export const STALE_ASSETS_PATH = '/money/update';
/** 配当の予定・利回りの一覧・高配当の銘柄を選ぶ画面 */
export const DIVIDENDS_PATH = '/money/dividends';
export const YIELDS_PATH = '/money/yields';
export const HIGH_DIVIDENDS_PATH = '/money/high-dividends';
/** 下のメニューから開く、記録の画面。記録を開いている間も、その前に見ていたものを横に残す */
const TOP_SCREENS = {
  [DEADLINES_PATH]: 'deadlines',
  [LIST_PATH]: 'list',
  [MONEY_PATH]: 'money',
} as const;
export type TopPath = keyof typeof TOP_SCREENS;
type TopScreen = (typeof TOP_SCREENS)[TopPath];
export const isTopPath = (path: string): path is TopPath => Object.hasOwn(TOP_SCREENS, path);
export const topScreen = (path: TopPath): TopScreen => TOP_SCREENS[path];
/** 登録。スマホの幅では、種類を選ぶ間は、前の画面の上にシートで出す */
export const NEW_RECORD_PATH = '/products/new';
/** 資産の登録。種類は選ばせない */
export const NEW_ASSET_PATH = '/products/new/asset';
/** 古いブラウザには `showModal` がない。そのときは、シートにせず、画面で選んでもらう */
export const HAS_MODAL = 'HTMLDialogElement' in globalThis;
export const DELETED_PATH = '/settings/deleted';
export const EXPORT_PATH = '/settings/export';
export const UNSENT_PATH = '/unsent';
export const overlapPath = (id: string): string => `/products/${id}/overlap`;
/** @param warrantyId はじめに選んでおく、結び付ける保証 */
export const newDocumentPath = (id: string, warrantyId?: string): string =>
  `/products/${id}/documents/new${warrantyId === undefined ? '' : `/${warrantyId}`}`;
export const documentPath = (id: string, documentId: string): string =>
  `/products/${id}/documents/${documentId}`;
export const linkPath = (id: string, linkId: string): string => `/products/${id}/links/${linkId}`;
export const picturePath = (id: string): string => `/products/${id}/picture`;
/** 期限・支払い・記録を 1 つずつ直す画面。`new` なら足す */
export const deadlinePath = (id: string, deadlineId = 'new'): string =>
  `/products/${id}/deadlines/${deadlineId}`;
export const paymentPath = (id: string, paymentId = 'new'): string =>
  `/products/${id}/payments/${paymentId}`;
export const historyPath = (id: string, entryId: string): string =>
  `/products/${id}/history/${entryId}`;
/** 買った記録を 1 つずつ直す画面。足すのは、詳細と期限の画面の中で行う */
export const purchasePath = (id: string, purchaseId: string): string =>
  `/products/${id}/purchases/${purchaseId}`;
/** 家にある量を 1 つずつ直す画面。ID は短い (`careId`) */
export const stockPath = (id: string, stockId: string): string =>
  `/products/${id}/stocks/${stockId}`;
/** メンテのやることを、1 つずつ足すか直す画面。ID は短い (`careId`) */
export const carePath = (id: string, taskId = 'new'): string => `/products/${id}/care/${taskId}`;
/** やった記録を 1 つずつ直す画面。足すのは、詳細と期限の画面の中で行う */
export const careRecordPath = (id: string, recordId: string): string =>
  `/products/${id}/care-log/${recordId}`;
/** 給油を 1 つずつ直す画面。足すのは、詳細の中で行う。ID は短い (`careId`) */
export const fillPath = (id: string, fillId: string): string => `/products/${id}/fuel/${fillId}`;
/** 車の給油とメンテを、合わせて眺める画面 */
export const carLogPath = (id: string): string => `/products/${id}/car-log`;
/** 車両情報と、ナンバーと車台番号 */
export const vehiclePath = (id: string): string => `/products/${id}/vehicle`;
/** 資産の持ち分を、1 つずつ足すか直す画面。ID は短い (`careId`) */
export const lotPath = (id: string, lotId = 'new'): string => `/products/${id}/lots/${lotId}`;
/** 持ち分に、買い増したか、一部を売ったことを足す画面 */
export const newTradePath = (id: string, lotId: string): string =>
  `/products/${id}/lots/${lotId}/trade`;
/** 持ち分の、積立と再投資を決める画面 */
export const planPath = (id: string, lotId: string): string => `/products/${id}/lots/${lotId}/plan`;
/** 積立か再投資で足りない、1 日分の値段を入れる画面 */
export const askedPath = (id: string, on: string): string => `/products/${id}/asked/${on}`;
/** 売買を 1 つずつ直す画面 */
export const tradePath = (id: string, tradeId: string): string =>
  `/products/${id}/trades/${tradeId}`;
/** 金の精錬分割を足す画面 */
export const splitPath = (id: string): string => `/products/${id}/split`;
/** 株式分割か併合を、入れるか直す画面 */
export const stockSplitPath = (id: string, splitId = 'new'): string =>
  `/products/${id}/stock-splits/${splitId}`;
/** 資産の値段を、1 つずつ入れるか直す画面。値段は、日付で 1 つに決まる */
export const quotePath = (id: string, on = 'new'): string => `/products/${id}/quotes/${on}`;
/** 1 年分の配当の予定を直すときの `dividendPath` の 2 つ目。予定は、まとめて直す */
export const DIVIDEND_PLAN = 'plan';
/** 配当を足すか、直す画面。入った額は 1 つずつで、ID は短い (`careId`) */
export const dividendPath = (id: string, recordId = 'new'): string =>
  `/products/${id}/dividends/${recordId}`;
/** 株主優待を足すか、直す画面 */
export const benefitPath = (id: string, benefitId = 'new'): string =>
  `/products/${id}/benefits/${benefitId}`;
/** 変動金利の債券の、利率だけを替える画面 */
export const bondRatePath = (id: string): string => `/products/${id}/rate`;
/** 会社のことを書く画面 */
export const profilePath = (id: string): string => `/products/${id}/profile`;
export const productPath = (id: string): string => `/products/${id}`;

type PartScreen =
  'product' | 'edit' | 'overlap' | 'picture' | 'vehicle' | 'car-log' | 'split' | 'profile' | 'rate';

export type Route =
  | {
      readonly screen:
        | TopScreen
        | 'deleted'
        | 'export'
        | 'unsent'
        | 'stale-assets'
        | 'dividends'
        | 'yields'
        | 'high-dividends';
    }
  /** `kind` は、もう決まっている種類 */
  | { readonly screen: 'new'; readonly kind?: Kind }
  | {
      readonly screen: PartScreen;
      readonly id: string;
    }
  | { readonly screen: 'new-document'; readonly id: string; readonly warrantyId?: string }
  | { readonly screen: 'document'; readonly id: string; readonly documentId: string }
  | { readonly screen: 'link'; readonly id: string; readonly linkId: string }
  | { readonly screen: 'new-trade' | 'plan'; readonly id: string; readonly lotId: string }
  | { readonly screen: 'asked'; readonly id: string; readonly on: string }
  /** `entryId` が null なら、新しく足す */
  | {
      readonly screen:
        'deadline' | 'payment' | 'care' | 'lot' | 'quote' | 'dividend' | 'benefit' | 'stock-split';
      readonly id: string;
      readonly entryId: string | null;
    }
  | {
      readonly screen: 'history' | 'purchase' | 'stock' | 'care-record' | 'fill' | 'trade';
      readonly id: string;
      readonly entryId: string;
    };

const ROUTES: Partial<Record<string, Route>> = {
  [NEW_RECORD_PATH]: { screen: 'new' },
  [NEW_ASSET_PATH]: { screen: 'new', kind: 'asset' },
  [STALE_ASSETS_PATH]: { screen: 'stale-assets' },
  [DIVIDENDS_PATH]: { screen: 'dividends' },
  [YIELDS_PATH]: { screen: 'yields' },
  [HIGH_DIVIDENDS_PATH]: { screen: 'high-dividends' },
  [DELETED_PATH]: { screen: 'deleted' },
  [EXPORT_PATH]: { screen: 'export' },
  [UNSENT_PATH]: { screen: 'unsent' },
};

/** 製品の画面でなければ null */
export function routeOf(path: string): Route | null {
  if (isTopPath(path)) return { screen: topScreen(path) };
  const [, id, part = 'product'] =
    /^\/products\/([0-9a-f-]{36})(?:\/(edit|overlap|picture|vehicle|car-log|split|profile|rate))?$/.exec(
      path,
    ) ?? [];
  if (id !== undefined) {
    return { screen: part as PartScreen, id };
  }
  const [, owner, documentId] =
    /^\/products\/([0-9a-f-]{36})\/documents\/(new|[0-9a-f-]{36})$/.exec(path) ?? [];
  if (owner !== undefined && documentId !== undefined) {
    return documentId === 'new'
      ? { screen: 'new-document', id: owner }
      : { screen: 'document', id: owner, documentId };
  }
  const [, adding, warrantyId] =
    /^\/products\/([0-9a-f-]{36})\/documents\/new\/([0-9a-f-]{36})$/.exec(path) ?? [];
  if (adding !== undefined && warrantyId !== undefined) {
    return { screen: 'new-document', id: adding, warrantyId };
  }
  const [, pasted, linkId] =
    /^\/products\/([0-9a-f-]{36})\/links\/([0-9a-f-]{36})$/.exec(path) ?? [];
  if (pasted !== undefined && linkId !== undefined) return { screen: 'link', id: pasted, linkId };
  const [, holder, list, entryId] =
    /^\/products\/([0-9a-f-]{36})\/(deadlines|payments|history|purchases)\/(new|[0-9a-f-]{36})$/.exec(
      path,
    ) ?? [];
  if (holder !== undefined && entryId !== undefined) {
    if (list === 'deadlines' || list === 'payments') {
      const screen = list === 'deadlines' ? 'deadline' : 'payment';
      return { screen, id: holder, entryId: entryId === 'new' ? null : entryId };
    }
    if (entryId !== 'new') {
      return { screen: list === 'history' ? 'history' : 'purchase', id: holder, entryId };
    }
  }
  const [, cared, careList, careEntry] =
    /^\/products\/([0-9a-f-]{36})\/(care|care-log|stocks)\/(new|[0-9a-f-]{12,36})$/.exec(path) ??
    [];
  if (cared !== undefined && careEntry !== undefined) {
    if (careList === 'care') {
      return { screen: 'care', id: cared, entryId: careEntry === 'new' ? null : careEntry };
    }
    if (careEntry !== 'new') {
      const screen = careList === 'stocks' ? 'stock' : 'care-record';
      return { screen, id: cared, entryId: careEntry };
    }
  }
  const [, fueled, fillId] =
    /^\/products\/([0-9a-f-]{36})\/fuel\/([0-9a-f-]{12,36})$/.exec(path) ?? [];
  if (fueled !== undefined && fillId !== undefined) {
    return { screen: 'fill', id: fueled, entryId: fillId };
  }
  const [, owned, ownedList, ownedEntry] =
    /^\/products\/([0-9a-f-]{36})\/(lots|quotes)\/(new|[0-9a-f-]{10,36})$/.exec(path) ?? [];
  if (owned !== undefined && ownedEntry !== undefined) {
    const screen = ownedList === 'lots' ? 'lot' : 'quote';
    return { screen, id: owned, entryId: ownedEntry === 'new' ? null : ownedEntry };
  }
  const [, traded, tradedList, tradedEntry, added] =
    /^\/products\/([0-9a-f-]{36})\/(lots|trades)\/([0-9a-f-]{12,36})(\/trade|\/plan)?$/.exec(
      path,
    ) ?? [];
  if (traded !== undefined && tradedEntry !== undefined) {
    if (tradedList === 'trades' && added === undefined) {
      return { screen: 'trade', id: traded, entryId: tradedEntry };
    }
    if (tradedList === 'lots' && added !== undefined) {
      const screen = added === '/plan' ? 'plan' : 'new-trade';
      return { screen, id: traded, lotId: tradedEntry };
    }
  }
  const [, asked, on] =
    /^\/products\/([0-9a-f-]{36})\/asked\/(\d{4}-\d{2}-\d{2})$/.exec(path) ?? [];
  if (asked !== undefined && on !== undefined) return { screen: 'asked', id: asked, on };
  const [, payer, dividendId] =
    /^\/products\/([0-9a-f-]{36})\/dividends\/(new|plan|[0-9a-f-]{12,36})$/.exec(path) ?? [];
  if (payer !== undefined && dividendId !== undefined) {
    return { screen: 'dividend', id: payer, entryId: dividendId === 'new' ? null : dividendId };
  }
  const [, giver, benefitId] =
    /^\/products\/([0-9a-f-]{36})\/benefits\/(new|[0-9a-f-]{12,36})$/.exec(path) ?? [];
  if (giver !== undefined && benefitId !== undefined) {
    return { screen: 'benefit', id: giver, entryId: benefitId === 'new' ? null : benefitId };
  }
  const [, divided, splitId] =
    /^\/products\/([0-9a-f-]{36})\/stock-splits\/(new|[0-9a-f-]{12,36})$/.exec(path) ?? [];
  if (divided !== undefined && splitId !== undefined) {
    return { screen: 'stock-split', id: divided, entryId: splitId === 'new' ? null : splitId };
  }
  return ROUTES[path] ?? null;
}

/** 読み直すと、入力や撮った写真が消える画面か */
export const isForm = (path: string): boolean =>
  [
    ...['new', 'edit', 'new-document', 'picture', 'link'],
    ...['deadline', 'payment', 'history', 'purchase', 'stock'],
    ...['care', 'care-record', 'vehicle', 'fill'],
    ...['lot', 'trade', 'new-trade', 'split', 'quote', 'profile', 'dividend', 'high-dividends'],
    ...['benefit', 'stock-split'],
    ...['plan', 'asked', 'rate'],
  ].includes(routeOf(path)?.screen ?? '');
