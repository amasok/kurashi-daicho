import { ASSET_WAYS, type AssetWay } from '../application/assets.ts';

/** 「お金」の中で選んでいるもの。記録を開いて戻っても、読み直しても残す */
export interface MoneyChoice {
  /** まだ選んでいなければ null。支払いがあれば支払い、なければ資産を出す */
  readonly view: 'payments' | 'assets' | null;
  /** 資産の内訳の分け方 */
  readonly way: AssetWay;
  /** 資産のヒートマップに、現金・預金を入れるか */
  readonly mapsCash: boolean;
}

const KEY = 'torisetsu-money-choice';
const FIRST: MoneyChoice = { view: null, way: 'type', mapsCash: true };

type ChoiceBrowser = Pick<Window, 'sessionStorage'>;

/** 開いているタブの間だけの控え。読めないか、知らない値なら、はじめの選び方にする */
export function loadMoneyChoice(browser: ChoiceBrowser = window): MoneyChoice {
  try {
    const kept = JSON.parse(browser.sessionStorage.getItem(KEY) ?? 'null') as Partial<
      Record<keyof MoneyChoice, unknown>
    > | null;
    const { view, way, mapsCash } = kept ?? {};
    return {
      view: view === 'payments' || view === 'assets' ? view : FIRST.view,
      way:
        typeof way === 'string' && Object.hasOwn(ASSET_WAYS, way) ? (way as AssetWay) : FIRST.way,
      mapsCash: typeof mapsCash === 'boolean' ? mapsCash : FIRST.mapsCash,
    };
  } catch {
    return FIRST;
  }
}

export function keepMoneyChoice(
  { view, way, mapsCash }: MoneyChoice,
  browser: ChoiceBrowser = window,
): void {
  try {
    browser.sessionStorage.setItem(KEY, JSON.stringify({ view, way, mapsCash }));
  } catch {
    // 控えられなければ、読み直したときに、はじめの選び方に戻る
  }
}
