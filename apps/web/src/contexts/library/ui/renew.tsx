import {
  accepts,
  addMonths,
  type CalendarDate,
  type Deadline,
  isPeriod,
  kindOf,
  MAX_SHORT_NOTE_LENGTH,
  oneLine,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  currencyPart,
  historyMistake,
  type RenewalInput,
  renewalPayment,
  toRenewal,
} from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import { paymentText } from '../application/price.ts';
import type { ProductEntry } from '../application/state.ts';
import { Amount } from './amount.tsx';
import { DateField, EntryPanel, TextField, useEntryForm } from './fields.tsx';
import { amountMistake, PaymentAmountField, priceShown } from './payment-currency.tsx';
import { dateText, everyText, monthsText, problemTextFor } from './messages.ts';

const MISTAKES = {
  dueOn: '次の期限を入れてください。',
  on: '更新した日を確かめてください。',
  note: `メモは ${String(MAX_SHORT_NOTE_LENGTH)} 文字までです。`,
};

/** 「更新した」。次の日付は入れてあるので、そのまま押せば済む */
export function RenewPanel({
  library,
  entry: { id, product },
  deadline,
  today,
  disabled,
  onClose,
  onDone,
}: {
  library: Library;
  entry: ProductEntry;
  deadline: Deadline;
  today: CalendarDate;
  disabled: boolean;
  onClose: () => void;
  onDone: (dueOn: CalendarDate) => void;
}) {
  const months = isPeriod(deadline.months) ? deadline.months : undefined;
  const [historyId] = useState(() => crypto.randomUUID());
  // 開いたときに見せたもの。変わったら、呼び出し側が key を替えて作り直す
  const [opened] = useState(today);
  const [linked] = useState(() => renewalPayment(product, deadline.id, today));
  const [input, setInput] = useState<RenewalInput>(() => ({
    dueOn: months === undefined ? '' : addMonths(deadline.dueOn, months),
    on: today,
    amount: linked ? paymentText(linked.price.amount) : '',
    // 通貨を替えるのは「金額が変わった」。ここでは、いまの通貨のまま記録する
    ...currencyPart(linked?.price.currency),
    note: '',
  }));
  const set = (part: Partial<RenewalInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const form = useEntryForm({
    mistakes: { ...MISTAKES, amount: amountMistake(input.currency, '12800') },
    disabled,
    problemText: problemTextFor(product),
    check: () => (parseCalendarDate(input.dueOn) ? historyMistake(input) : 'dueOn'),
    save: async () => {
      const renewal = toRenewal(
        historyId,
        deadline.id,
        input,
        linked && { paymentId: linked.payment.id, every: linked.price.every },
      );
      if (!renewal) return 'invalid';
      const problem = await library.entries.renew(id, deadline, renewal, { linked, today: opened });
      if (!problem) onDone(renewal.dueOn);
      return problem;
    },
  });
  const { field } = form;
  const kind = kindOf(product);
  const [takesAmount, takesNote] = [accepts(kind, 'payments'), accepts(kind, 'note')];
  const next = parseCalendarDate(input.dueOn);
  return (
    <EntryPanel
      label={`${oneLine(deadline.name)}を更新した`}
      form={form}
      disabled={disabled}
      answer="更新する"
      intro={`いまの期限は ${dateText(deadline.dueOn)} です。`}
      onClose={onClose}
    >
      <DateField
        {...field('dueOn')}
        label="次の期限"
        required
        value={input.dueOn}
        hint={
          next && next < today
            ? 'この日付も、もう過ぎています。違えば直してください。'
            : months === undefined
              ? '次からは、いまの期限との差を、同じ長さとして入れておきます。'
              : `前と同じ長さ（${monthsText(months)}）で入れてあります。違えば直してください。`
        }
        onChange={(dueOn) => {
          set({ dueOn });
        }}
      />
      {linked && (
        <p className="aside">
          {oneLine(linked.payment.name)}は、いまの金額（
          <Amount {...priceShown(linked.price)} />
          ）で記録します。変わっていれば、下を開いて直してください。
        </p>
      )}
      <details className="more-fields">
        <summary>
          {takesAmount
            ? 'かかったお金とメモを残す'
            : takesNote
              ? '更新した日とメモを残す'
              : '更新した日を直す'}
        </summary>
        <div className="stack">
          <DateField
            {...field('on')}
            label="更新した日"
            value={input.on}
            onChange={(on) => {
              set({ on });
            }}
          />
          {takesAmount && (
            <PaymentAmountField
              {...field('amount')}
              currency={input.currency}
              label={
                linked
                  ? `${oneLine(linked.payment.name)}の金額（${everyText(linked.price.every)}）`
                  : '金額'
              }
              hint={
                input.currency === 'usd' ? '税込みのドルで入れます。' : '税込みの円で入れます。'
              }
              value={input.amount}
              onChange={(amount) => {
                set({ amount });
              }}
            />
          )}
          {takesNote && (
            <TextField
              {...field('note')}
              label="メモ"
              maxLength={MAX_SHORT_NOTE_LENGTH}
              value={input.note}
              onChange={(note) => {
                set({ note });
              }}
            />
          )}
        </div>
      </details>
    </EntryPanel>
  );
}
