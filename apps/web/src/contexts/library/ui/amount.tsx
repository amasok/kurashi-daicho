import { createContext, use } from 'react';
import { type Asset, priceDecimals, shownPrice } from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { currencyIn } from '../application/asset-input.ts';
import {
  dollarText,
  everyText,
  HIDDEN_AMOUNT,
  HIDDEN_COUNT,
  HIDDEN_DOLLARS,
  priceText,
  signedDollarText,
  signedPriceText,
} from './messages.ts';

const TEXTS = {
  jpy: {
    plain: (value: number) => priceText(value),
    signed: signedPriceText,
    hidden: HIDDEN_AMOUNT,
  },
  usd: { plain: dollarText, signed: signedDollarText, hidden: HIDDEN_DOLLARS },
} satisfies Record<Currency, unknown>;

const Hidden = createContext(false);

/** この下の画面で、金額を隠すかどうか。app/ が、端末の設定から渡す */
export const HiddenAmountsProvider = Hidden.Provider;
export const useAmountsHidden = (): boolean => use(Hidden);

/** 株数・口数・重さの文。値段が公開されているものは、数からも額が分かるので、同じスイッチで隠す */
export function useCountText(): (text: string) => string {
  const hidden = useAmountsHidden();
  return (text) => (hidden ? HIDDEN_COUNT : text);
}

/** 金額。画面に出すときは、必ずこれを使う。隠すスイッチは、ここで効く */
export function Amount({
  value,
  every,
  isSigned = false,
  currency = 'jpy',
}: {
  value: number;
  /** `value` の通貨。ドルにしたり、円にしたりはしない */
  currency?: Currency | undefined;
  /** 何か月ごとに払うか。続く支払いのときだけ */
  every?: number | undefined;
  /** 差なので、増えたら「+」を付ける */
  isSigned?: boolean;
}) {
  const hidden = useAmountsHidden();
  const { plain, signed, hidden: masked } = TEXTS[currency];
  return (
    <>
      {every !== undefined && `${everyText(every)} `}
      {hidden ? masked : (isSigned ? signed : plain)(value)}
    </>
  );
}

/** 資産の、いまの値段か買値。いくつ分かは、`pricedUnitText` で別に書く */
export function UnitPrice({ asset, price }: { asset: Asset | undefined; price: number }) {
  const hidden = useAmountsHidden();
  const value = shownPrice(asset, price);
  const digits = priceDecimals(asset);
  // 1 枚の値段がとても安い暗号資産だけは、小数 4 桁より細かく出す
  return digits > 4 && !hidden ? (
    <>{priceText(value, digits)}</>
  ) : (
    <Amount value={value} currency={currencyIn(asset)} />
  );
}

/** ドルの額。計算の結果はセントなので、ドルにして出す */
export const Dollars = ({ cents, isSigned = false }: { cents: number; isSigned?: boolean }) => (
  <Amount value={cents / 100} currency="usd" isSigned={isSigned} />
);

/** ドルに添える、いまのレートでの円 */
export const AboutYen = ({ value }: { value: number }) => (
  <>
    約{'\u00a0'}
    <Amount value={value} />
  </>
);
