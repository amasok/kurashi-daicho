import {
  type CalendarDate,
  careId,
  MAX_QUANTITY,
  MAX_UNIT_LENGTH,
  type Stock,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import {
  countedFields,
  lastStock,
  type SeenStocks,
  seenStocks,
  type StockFields,
  stockFields,
  stockMistake,
  toStockInput,
} from '../application/supply-input.ts';
import { Confirm } from './confirm.tsx';
import {
  DateField,
  EntryPanel,
  EntryScreen,
  type FieldState,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor, quantityWith } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './missing.tsx';
import { Moved, QuantityFields, useSeen } from './purchase-form.tsx';

// 消耗品の、家にある量を入れる枠と、直す画面 (docs/supplies.md の「家にある量」)

export const STOCK_MISTAKES = {
  on: '数えた日を、今日までの日付で入れてください。',
  quantity: `家にある量は、「1.5」のように、${MAX_QUANTITY.toLocaleString('ja-JP')} までの数字で入れてください。なくなっていれば 0 です。`,
  unit: `単位は ${String(MAX_UNIT_LENGTH)} 文字までです。`,
} satisfies Record<keyof StockFields, string>;

type SaveBy = ReturnType<typeof useStart>['saveBy'];

function StockFieldsInput({
  field,
  value,
  max,
  onChange,
}: {
  field: (name: string) => FieldState;
  value: StockFields;
  /** 選べる、いちばん後の日 */
  max: CalendarDate;
  onChange: (part: Partial<StockFields>) => void;
}) {
  return (
    <>
      <DateField
        {...field('on')}
        label="数えた日"
        required
        max={max}
        value={value.on}
        onChange={(on) => {
          onChange({ on });
        }}
      />
      <QuantityFields
        field={field}
        value={value}
        hint="その日に買った分も入れた量です。なくなっていれば 0 を入れます。"
        onChange={onChange}
      />
    </>
  );
}

interface CountedProps {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly onDone: (on: CalendarDate) => void;
}

/** 「家にある量」。数えて入れると、目安が合う */
export function StockPanel(props: CountedProps) {
  const { seen, ...rest } = useSeen(seenStocks(props.entry.product));
  return <CountedForm {...props} {...rest} key={JSON.stringify(seen)} seen={seen} />;
}

function CountedForm({
  library,
  entry: { id, product },
  today,
  disabled,
  onClose,
  onDone,
  seen,
  isMoved,
  saveBy,
}: CountedProps & { seen: SeenStocks; isMoved: boolean; saveBy: SaveBy }) {
  const [stockId] = useState(() => careId(crypto.randomUUID()));
  const [input, setInput] = useState(() => countedFields(product, today));
  const form = useEntryForm({
    mistakes: STOCK_MISTAKES,
    disabled,
    problemText: problemTextFor(product),
    check: () => stockMistake(input, today),
    save: () =>
      saveBy(async () => {
        const stock = toStockInput(stockId, input, today);
        if (!stock) return 'invalid';
        const problem = await library.entries.addStock(id, seen, stock);
        if (!problem) onDone(stock.on);
        return problem;
      }),
  });
  const last = lastStock(product, today);
  return (
    <EntryPanel
      label={`${calledName(product)}の家にある量`}
      form={form}
      disabled={disabled}
      answer="記録する"
      intro={
        last
          ? `前に数えたのは ${dateText(last.on)} で、${quantityWith(last, 'でした。')}`
          : 'いま家にある量を数えて入れると、目安に使います。'
      }
      onClose={onClose}
    >
      {isMoved && <Moved />}
      <StockFieldsInput
        field={form.field}
        value={input}
        max={today}
        onChange={(part) => {
          setInput((before) => ({ ...before, ...part }));
        }}
      />
    </EntryPanel>
  );
}

type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  stockId: string;
  today: CalendarDate;
};

/** 家にある量の記録を、直すか消す */
export function StockScreen(props: ScreenOf) {
  const { entry, state, navigation, stockId } = props;
  const shown = useShown();
  const found = entry?.product.stocks?.find(({ id }) => id === stockId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!found) return <NotFound text="この記録は見つかりません" onBack={back} />;
  return (
    <StockForm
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

function StockForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: ScreenOf & {
  entry: ProductEntry;
  seen: Stock;
  isMoved: boolean;
  saveBy: SaveBy;
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState(() => stockFields(seen));
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: STOCK_MISTAKES,
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => stockMistake(input, today, seen),
    save: () =>
      saveBy(async () => {
        const stock = toStockInput(seen.id, input, today, seen);
        return stock ? finish(await library.entries.editStock(id, seen, stock)) : 'invalid';
      }),
  });
  return (
    <EntryScreen
      title="家にある量"
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        <Confirm
          label="この記録を消す"
          question="この記録を消しますか。目安は、残りの記録から計算し直します。元に戻せません。"
          answer="消す"
          disabled={!writable}
          action={async () => finish(await library.entries.removeStock(id, seen))}
        />
      }
    >
      {isMoved && <Moved />}
      <StockFieldsInput
        field={form.field}
        value={input}
        // 先の日付が入ってしまっていても、ほかの欄だけを直せる
        max={seen.on > today ? seen.on : today}
        onChange={(part) => {
          setInput((before) => ({ ...before, ...part }));
        }}
      />
    </EntryScreen>
  );
}
