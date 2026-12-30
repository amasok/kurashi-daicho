import {
  accepts,
  type CalendarDate,
  type HistoryEntry,
  historyOf,
  kindOf,
  MAX_SHORT_NOTE_LENGTH,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  hasCycle,
  type HistoryEdit,
  historyInput,
  historyMistake,
  isPriceOnly,
  toHistory,
} from '../application/entry-input.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import {
  DateField,
  EntryScreen,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import {
  amountMistake,
  choosesDollars,
  CurrencyField,
  EnteredYen,
  PaymentAmountField,
} from './payment-currency.tsx';
import { cycleOptions } from './payment-form.tsx';
import { Missing } from './missing.tsx';

const MISTAKES = {
  on: '日付を入れてください。',
  note: `メモは ${String(MAX_SHORT_NOTE_LENGTH)} 文字までです。`,
};

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  entryId: string;
  today: CalendarDate;
};

/** 更新か、金額の記録を、直すか消す */
export function HistoryScreen(props: Props) {
  const { entry, state, navigation, entryId } = props;
  const shown = useShown();
  // 2 台で重なって隠れているものは出さない
  const found = entry ? historyOf(entry.product).find(({ id }) => id === entryId) : undefined;
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!found) return <NotFound text="この記録は見つかりません" onBack={back} />;
  return (
    <HistoryForm
      {...props}
      key={JSON.stringify(found)}
      entry={entry}
      seen={found}
      isMoved={isMoved}
      saveBy={saveBy}
      onBack={back}
      onDone={() => {
        if (shown()) back();
      }}
    />
  );
}

function HistoryForm({
  library,
  writable,
  entry: { id, product },
  seen,
  isMoved,
  saveBy,
  today,
  onBack,
  onDone,
}: Props & {
  entry: ProductEntry;
  seen: HistoryEntry;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState<HistoryEdit>(() => historyInput(seen));
  const set = (part: Partial<HistoryEdit>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const isPrice = isPriceOnly(seen);
  const kind = kindOf(product);
  const paid = product.payments?.find((payment) => payment.id === seen.paymentId);
  // 支払いを消して残ったドルの額も、円に直せるようにする
  const choosesCurrency =
    seen.currency === 'usd' || (hasCycle(seen) && choosesDollars(product, paid));
  const form = useEntryForm({
    mistakes: { ...MISTAKES, amount: amountMistake(input.currency, '12800') },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => historyMistake(input, seen),
    save: () =>
      saveBy(async () => {
        const entry = toHistory(seen, input);
        return entry ? finish(await library.entries.editHistory(id, seen, entry)) : 'invalid';
      }),
  });
  const { field } = form;
  const amount = (
    <PaymentAmountField
      {...field('amount')}
      currency={input.currency}
      hint={input.currency === 'usd' ? '税込みのドルで入れます。' : '税込みの円で入れます。'}
      required={isPrice}
      value={input.amount}
      onChange={(amount) => {
        set({ amount });
      }}
    />
  );
  return (
    <EntryScreen
      title={isPrice ? '金額の記録を直す' : '更新の記録を直す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        <Confirm
          label="この記録を消す"
          question={`この記録を消しますか。${isPrice ? '' : '次の期限の日付は変わりません。'}元に戻せません。`}
          answer="消す"
          disabled={!writable}
          action={async () => finish(await library.entries.removeHistory(id, seen))}
        />
      }
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      {isPrice && (
        <p className="aside">
          入れ間違いを直す画面です。値上げや値下げがあったときは、ここではなく、詳細の「金額が変わった」で足してください。
        </p>
      )}
      <DateField
        {...field('on')}
        label={isPrice ? 'いつから' : '更新した日'}
        required
        value={input.on}
        onChange={(on) => {
          set({ on });
        }}
      />
      {seen.previousDueOn !== undefined && (
        <p className="aside">前の期限は {dateText(seen.previousDueOn)} でした。</p>
      )}
      {choosesCurrency && (
        <CurrencyField
          value={input.currency}
          onChange={(currency) => {
            set({ currency });
          }}
        />
      )}
      {accepts(kind, 'payments') &&
        (hasCycle(seen) && input.every !== undefined ? (
          <div className="field-pair">
            {amount}
            <SelectField
              label="払う間隔"
              value={String(input.every)}
              options={cycleOptions(input.every)}
              onChange={(every) => {
                set({ every: Number(every) });
              }}
            />
          </div>
        ) : (
          amount
        ))}
      <EnteredYen amount={input.amount} currency={input.currency} today={today} />
      {accepts(kind, 'note') && (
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
    </EntryScreen>
  );
}
