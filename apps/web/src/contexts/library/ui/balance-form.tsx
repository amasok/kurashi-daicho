import { type Balance, isBalance, latestBalance } from '@torisetsu/domain/library';
import { useState } from 'react';
import { type BalanceFields, balanceFields, toBalance } from '../application/balance-input.ts';
import { parseMoney } from '../application/price.ts';
import type { WriteProblem } from '../application/state.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Confirm } from './confirm.tsx';
import { Moved } from './editing.tsx';
import { AmountField, DateField, EntryScreen, type FieldState, useEntryForm } from './fields.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';

// 現金・預金の残高を、1 つずつ入れて直す画面 (docs/assets.md の「現金・預金」)

export const BALANCE_MISTAKES = {
  on: 'いつの残高かを、今日までの日付で入れてください。',
  amount: '残高は、「350000」のように、円の数字だけで入れてください。なければ 0 にします。',
} satisfies Record<keyof BalanceFields, string>;

/** 残高の 2 つの欄。登録の画面と、残高の画面で使う */
export function BalanceInputs({
  value,
  field,
  latest,
  onChange,
}: {
  value: BalanceFields;
  field: (name: keyof BalanceFields) => FieldState;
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
  return (
    <>
      <AmountField {...set('amount')} label="残高（円）" />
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
      forCash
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
  const [input, setInput] = useState(() => balanceFields(seen, today));
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: BALANCE_MISTAKES,
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const balance = toBalance(input, today, seen);
      return typeof balance === 'string' ? balance : null;
    },
    save: () =>
      saveBy(async () => {
        const balance = toBalance(input, today, seen);
        if (typeof balance === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editBalance(id, seen, balance)
            : await library.entries.addBalance(id, balance),
        );
      }),
  });
  const last = latestBalance(product, today);
  const same = product.balances?.find(({ on }) => on === input.on && on !== seen?.on);
  const amount = parseMoney(input.amount, 'jpy', 0);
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
              前は <Amount value={last.amount} />（{dateText(last.on)}）
            </span>
          )}
        </p>
      )}
      <BalanceInputs
        value={input}
        field={form.field}
        latest={seen && seen.on > today ? seen.on : today}
        onChange={(part) => {
          setInput((all) => ({ ...all, ...part }));
        }}
      />
      {!seen && last && isBalance(amount) && <Difference amount={amount - last.amount} />}
      {same && (
        <p className="aside">
          この日の残高は、もう <Amount value={same.amount} />{' '}
          が入っています。保存すると、置き換えます。
        </p>
      )}
    </EntryScreen>
  );
}

/** 打っている間に出す、前の残高との差。桁の間違いに気づけるようにする */
function Difference({ amount }: { amount: number }) {
  // 前の残高も差も見えないので、出さない
  if (useAmountsHidden()) return null;
  return (
    <p className="aside">
      前との差は <Amount value={amount} isSigned />
    </p>
  );
}
