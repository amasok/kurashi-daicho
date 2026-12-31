import {
  type Balance,
  balanceDifference,
  type CalendarDate,
  latestBalance,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { useState } from 'react';
import { currencyIn } from '../application/asset-input.ts';
import {
  type BalanceFields,
  balanceFields,
  readBalance,
  toBalance,
} from '../application/balance-input.ts';
import type { WriteProblem } from '../application/state.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { BalanceInYen, BalanceRate } from './balance.tsx';
import { Confirm } from './confirm.tsx';
import { Moved } from './editing.tsx';
import { AmountField, DateField, EntryScreen, type FieldState, useEntryForm } from './fields.tsx';
import { calledName, dateText, HIDDEN_AMOUNT, HIDDEN_DOLLARS, problemTextFor } from './messages.ts';

// 現金・預金の残高を、1 つずつ入れて直す画面 (docs/assets.md の「現金・預金」)

export const balanceMistakes = (currency: Currency) =>
  ({
    on: 'いつの残高かを、今日までの日付で入れてください。',
    amount:
      currency === 'usd'
        ? '残高は、「1250」か「1250.50」のように、小数 2 桁までのドルの数字で入れてください。なければ 0 にします。'
        : '残高は、「350000」のように、円の数字だけで入れてください。なければ 0 にします。',
  }) satisfies Record<keyof BalanceFields, string>;

/** 残高の 2 つの欄。登録の画面と、残高の画面で使う */
export function BalanceInputs({
  value,
  field,
  currency,
  today,
  latest,
  onChange,
}: {
  value: BalanceFields;
  field: (name: keyof BalanceFields) => FieldState;
  /** 口座の通貨 */
  currency: Currency;
  today: CalendarDate;
  /** 選べる、いちばん後の日 */
  latest: string;
  onChange: (part: Partial<BalanceFields>) => void;
}) {
  const set = (name: keyof BalanceFields) => ({
    ...field(name),
    value: value[name],
    onChange: (entered: string) => {
      onChange({ [name]: entered });
    },
  });
  const isUsd = currency === 'usd';
  const amount = isUsd ? readBalance(value.amount, currency) : undefined;
  return (
    <>
      <AmountField
        {...set('amount')}
        label={`残高（${isUsd ? 'ドル' : '円'}）`}
        inputMode={isUsd ? 'decimal' : 'numeric'}
        hiddenText={isUsd ? HIDDEN_DOLLARS : HIDDEN_AMOUNT}
      />
      {/* 桁や通貨の間違いに気づけるようにする */}
      {amount !== undefined && (
        <>
          <p className="aside">
            <BalanceInYen amount={amount} today={today} />
          </p>
          <BalanceRate today={today} />
        </>
      )}
      <DateField {...set('on')} label="いつの残高か" max={latest} />
    </>
  );
}

/** 残高を入れるか、直す。画面では、日付で見分ける */
export function BalanceScreen({ on, ...props }: ScreenOf & { on: string | null }) {
  const found = props.entry?.product.balances?.find((balance) => balance.on === on);
  return (
    <AssetScreen
      {...props}
      holds="balance"
      found={found}
      missing={on !== null && !found ? 'この残高は見つかりません' : null}
    >
      {({ key, ...form }) => <BalanceForm key={key} {...form} />}
    </AssetScreen>
  );
}

function BalanceForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Balance | undefined>) {
  const currency = currencyIn(product.asset);
  const [input, setInput] = useState(() => balanceFields(seen, today));
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: balanceMistakes(currency),
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const balance = toBalance(input, today, currency, seen);
      return typeof balance === 'string' ? balance : null;
    },
    save: () =>
      saveBy(async () => {
        const balance = toBalance(input, today, currency, seen);
        if (typeof balance === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editBalance(id, seen, balance, currency)
            : await library.entries.addBalance(id, balance, currency),
        );
      }),
  });
  const last = latestBalance(product, today);
  const same = product.balances?.find(({ on }) => on === input.on && on !== seen?.on);
  const amount = readBalance(input.amount, currency);
  return (
    <EntryScreen
      title={seen ? '残高の記録' : '残高を入れる'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この残高を消す"
            question="この残高を消しますか。元に戻せません。"
            answer="消す"
            disabled={!writable}
            action={() => saveBy(async () => finish(await library.entries.removeBalance(id, seen)))}
          />
        )
      }
    >
      {isMoved && <Moved />}
      {!seen && (
        <p className="current-price">
          <strong>{calledName(product)}</strong>
          {last && (
            <span className="aside">
              前は <Amount value={last.amount} currency={currency} />（{dateText(last.on)}）
            </span>
          )}
        </p>
      )}
      <BalanceInputs
        value={input}
        field={form.field}
        {...{ currency, today }}
        latest={seen && seen.on > today ? seen.on : today}
        onChange={(part) => {
          setInput((all) => ({ ...all, ...part }));
        }}
      />
      {!seen && last && amount !== undefined && (
        <Difference amount={balanceDifference(amount, last.amount)} currency={currency} />
      )}
      {same && (
        <p className="aside">
          この日の残高は、もう <Amount value={same.amount} currency={currency} />{' '}
          が入っています。保存すると、置き換えます。
        </p>
      )}
    </EntryScreen>
  );
}

/** 打っている間に出す、前の残高との差。桁の間違いに気づけるようにする */
function Difference({ amount, currency }: { amount: number; currency: Currency }) {
  // 前の残高も差も見えないので、出さない
  if (useAmountsHidden()) return null;
  return (
    <p className="aside">
      前との差は <Amount value={amount} currency={currency} isSigned />
    </p>
  );
}
