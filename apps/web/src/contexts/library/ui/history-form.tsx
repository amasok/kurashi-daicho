import {
  accepts,
  type HistoryEntry,
  historyOf,
  kindOf,
  MAX_SHORT_NOTE_LENGTH,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  historyInput,
  type HistoryInput,
  historyMistake,
  isPriceOnly,
  toHistory,
} from '../application/entry-input.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryScreen,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, everyText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

const MISTAKES = {
  on: '日付を入れてください。',
  amount: '金額は、「12800」のように数字だけで入れてください。',
  note: `メモは ${String(MAX_SHORT_NOTE_LENGTH)} 文字までです。`,
};

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  entryId: string;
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
  const [input, setInput] = useState<HistoryInput>(() => historyInput(seen));
  const set = (part: Partial<HistoryInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const isPrice = isPriceOnly(seen);
  const kind = kindOf(product);
  const form = useEntryForm({
    mistakes: MISTAKES,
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
  return (
    <EntryScreen
      title={isPrice ? '金額の記録' : '更新の記録'}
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
      {accepts(kind, 'payments') && (
        <AmountField
          {...field('amount')}
          label={seen.every === undefined ? '金額' : `金額（${everyText(seen.every)}）`}
          hint="税込みの円で入れます。"
          required={isPrice}
          value={input.amount}
          onChange={(amount) => {
            set({ amount });
          }}
        />
      )}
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
