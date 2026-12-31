import {
  type CalendarDate,
  isMmf,
  latestBalance,
  mmfCost,
  type Product,
} from '@torisetsu/domain/library';
import {
  type AssetFields,
  assetFields,
  currencyIn,
  type MmfFields,
} from '../application/asset-input.ts';
import { Amount } from './amount.tsx';
import { AmountField, type FieldState, TextField } from './fields.tsx';
import { dateText } from './messages.ts';

/** MMF の、年の利回りと、円で払った額。どちらも、なくてよい (docs/assets.md の「MMF」) */
export function MmfFieldset({
  value,
  field,
  before,
  today,
  onChange,
}: {
  value: AssetFields;
  field: (name: keyof MmfFields) => FieldState;
  /** 直す前の記録。新しく登録するときは null */
  before: Product | null;
  today: CalendarDate;
  onChange: (part: Partial<MmfFields>) => void;
}) {
  const paid = before && isMmf(before.asset) ? before.asset?.paid : undefined;
  const isKept = paid !== undefined && value.paidYen === assetFields(before?.asset).paidYen;
  // 合うかどうかは残高だけで決まるので、レートは要らない
  const isMoved = before !== null && mmfCost(before, today, () => undefined).state === 'moved';
  /** 保存すると、払った額を結び付ける残高 */
  const bound =
    before && value.paidYen.trim() !== '' && (!isKept || value.rebindsPaid)
      ? latestBalance(before, today)
      : undefined;
  return (
    <>
      <TextField
        {...field('yieldRate')}
        label="年の利回り（%、なくてもよい）"
        inputMode="decimal"
        placeholder="例：4.2"
        hint="税を引く前のものです。いまの残高から、毎月の分配金の見込みを計算します。"
        value={value.yieldRate}
        onChange={(yieldRate) => {
          onChange({ yieldRate });
        }}
      />
      <AmountField
        {...field('paidYen')}
        label="円で払った額（円、なくてもよい）"
        hint="いまの残高の分の、円での取得額です。再投資された分配金も入った額にします。"
        value={value.paidYen}
        onChange={(paidYen) => {
          onChange({ paidYen });
        }}
      />
      {bound && (
        <p className="aside">
          {dateText(bound.on)}の残高（
          <Amount value={bound.amount} currency={currencyIn(before?.asset)} />
          ）の分として覚えます。いまの残高と違えば、先に「残高を入れる」で直してください。
        </p>
      )}
      {isKept && !value.rebindsPaid && (
        <p className="aside">
          {dateText(paid.on)}の残高の分です。
          {isMoved
            ? 'その後に、残高が分配金の記録とは違う額だけ変わりました。いまの残高の分に直してください。'
            : '後の分配金は、記録から足すので、直さなくて構いません。'}
        </p>
      )}
      {isKept && isMoved && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={value.rebindsPaid}
            onChange={() => {
              onChange({ rebindsPaid: !value.rebindsPaid });
            }}
          />
          この額のまま、いまの残高の分にする
        </label>
      )}
    </>
  );
}
