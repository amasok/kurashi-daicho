import {
  type CalendarDate,
  currentPriceEntry,
  hasDollars,
  inYen,
  isInUsd,
  type Payment,
  type Price,
  takesDollarPayments,
  toYen,
} from '@torisetsu/domain/library';
import { type Currency, latestRate } from '@torisetsu/domain/rates';
import { parsePayment } from '../application/price.ts';
import type { ProductEntry } from '../application/state.ts';
import { AboutYen } from './amount.tsx';
import { AmountField, Radios } from './fields.tsx';
import { HIDDEN_AMOUNT, HIDDEN_DOLLARS } from './messages.ts';
import { RateNote, useUsdRates } from './rates.tsx';

// ドルの支払いの、入力の欄と、いまのレートでの円 (docs/usd-contracts.md)

const OPTIONS = [
  ['jpy', '円'],
  ['usd', 'ドル'],
] as const;

/** 引き落とされる額とは違うことを、円を出す所に必ず添える */
export const CARD_NOTE =
  'ドルの支払いの円は目安です。実際の引き落としは、カード会社のレートと手数料で変わります。';

/** `Amount` に渡す形 */
export const priceShown = ({ amount: value, currency, every }: Price) => ({
  ...{ value, currency, every },
});

/** 通貨を選ぶ欄を出すか。契約だけで、ローンの返済は円だけ。もうドルが入っていれば、円に直せるように出す */
export const choosesDollars = (
  product: ProductEntry['product'],
  payment: Payment | undefined,
): boolean =>
  payment === undefined
    ? takesDollarPayments(product)
    : hasDollars(product, payment.id) || (takesDollarPayments(product) && !payment.loan);

/** 金額の打ち間違いの文 */
export const amountMistake = (currency: Currency | undefined, example: string): string =>
  currency === 'usd'
    ? '金額は、「20」か「12.50」のように、小数 2 桁までのドルで入れてください。'
    : `金額は、「${example}」のように数字だけで入れてください。`;

/** いまの、1 ドルの銭。読み終わるまでと、読めなければ undefined */
export function useUsdSen(isNeeded: boolean, today: CalendarDate): number | undefined {
  const { rates } = useUsdRates(isNeeded);
  return isNeeded ? latestRate(rates, today)?.sen : undefined;
}

/** 円かドルか。金額ごとに選ぶ */
export const CurrencyField = ({
  value,
  onChange,
}: {
  value: Currency | undefined;
  onChange: (currency: Currency) => void;
}) => <Radios legend="金額の通貨" value={value ?? 'jpy'} options={OPTIONS} onChange={onChange} />;

/** 続く支払いの金額。ドルなら、小数も入れられる */
export const PaymentAmountField = ({
  label = '金額',
  currency,
  ...props
}: Omit<React.ComponentProps<typeof AmountField>, 'label' | 'inputMode' | 'hiddenText'> & {
  label?: string;
  currency: Currency | undefined;
}) => (
  <AmountField
    {...props}
    label={currency === 'usd' ? `${label}（ドル）` : label}
    inputMode={currency === 'usd' ? 'decimal' : 'numeric'}
    hiddenText={currency === 'usd' ? HIDDEN_DOLLARS : HIDDEN_AMOUNT}
  />
);

/** ドルを入れているときに、桁の間違いに気づけるように、円を添える */
export function EnteredYen({
  amount: text,
  currency,
  today,
}: {
  amount: string;
  currency: Currency | undefined;
  today: CalendarDate;
}) {
  const usdSen = useUsdSen(currency === 'usd', today);
  if (currency !== 'usd') return null;
  const amount = parsePayment(text, currency);
  const yen = amount === undefined ? undefined : inYen(amount, { currency }, usdSen);
  return (
    <p className="aside">
      {yen !== undefined && (
        <>
          いまのレートで <AboutYen value={toYen(yen)} />。
        </>
      )}
      {CARD_NOTE}
    </p>
  );
}

/** ドルの額に添える円。レートを読めていなければ、何も出さない */
export function PriceInYen({ price, today }: { price: Price; today: CalendarDate }) {
  const isDollars = isInUsd(price);
  const usdSen = useUsdSen(isDollars, today);
  const yen = isDollars ? inYen(price.amount, price, usdSen) : undefined;
  return yen === undefined ? null : <AboutYen value={toYen(yen)} />;
}

/** 詳細の「お金」に、いまドルの支払いがあれば、レートと出典を出す */
export function PaymentRateNote({
  product,
  today,
}: Pick<ProductEntry, 'product'> & { today: CalendarDate }) {
  const isNeeded = (product.payments ?? []).some(({ id }) => {
    const price = currentPriceEntry(product, id, today);
    return price !== undefined && isInUsd(price);
  });
  const { status, rates } = useUsdRates(isNeeded);
  if (!isNeeded || status === 'waiting') return null;
  const rate = latestRate(rates, today);
  return rate ? (
    <RateNote rate={rate} today={today}>
      {CARD_NOTE}
    </RateNote>
  ) : (
    <p className="aside">ドル円のレートを読めなかったので、円の目安を出せません。</p>
  );
}
