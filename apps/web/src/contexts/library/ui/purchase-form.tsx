import {
  type CalendarDate,
  isEqual,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_QUANTITY,
  MAX_SHOP_LENGTH,
  MAX_UNIT_LENGTH,
  type Purchase,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import {
  boughtFields,
  lastPurchase,
  purchaseFields,
  type PurchaseFields,
  purchaseMistake,
  type QuantityInput,
  type SeenPurchases,
  seenPurchases,
  standardOf,
  toPurchaseInput,
  withoutLeftUnit,
} from '../application/supply-input.ts';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryPanel,
  EntryScreen,
  type FieldState,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor, quantityText } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

export const BOUGHT_MISTAKES = {
  on: '買った日を、今日までの日付で入れてください。',
  price: '払った額は、「1280」のように数字だけで入れてください。',
  quantity: `量は、「1.5」のように、0.001 から ${MAX_QUANTITY.toLocaleString('ja-JP')} までの数字で入れてください。`,
  unit: `単位は ${String(MAX_UNIT_LENGTH)} 文字までで、量と一緒に入れてください。`,
  shop: `店は ${String(MAX_SHOP_LENGTH)} 文字までです。`,
  note: `メモは ${String(MAX_PURCHASE_NOTE_LENGTH)} 文字までです。`,
} satisfies Record<keyof PurchaseFields, string>;

type FieldOf = (name: string) => FieldState;

/** 量と単位。標準の量と、買った量に使う */
export function QuantityFields({
  field,
  label = '量',
  hint,
  value: { quantity, unit },
  onChange,
}: {
  field: FieldOf;
  label?: string;
  hint?: string | undefined;
  value: QuantityInput;
  onChange: (value: QuantityInput) => void;
}) {
  return (
    <div className="stack-tight">
      <div className="field-pair">
        <TextField
          {...field('quantity')}
          label={label}
          inputMode="decimal"
          placeholder="例：1.5"
          value={quantity}
          onChange={(entered) => {
            onChange({ quantity: entered, unit });
          }}
        />
        <TextField
          {...field('unit')}
          label="単位"
          placeholder="例：kg"
          maxLength={MAX_UNIT_LENGTH}
          value={unit}
          onChange={(entered) => {
            onChange({ quantity, unit: entered });
          }}
        />
      </div>
      {hint && <p className="aside">{hint}</p>}
    </div>
  );
}

function ShopAndNote({
  field,
  value,
  onChange,
}: {
  field: FieldOf;
  value: Pick<PurchaseFields, 'shop' | 'note'>;
  onChange: (part: Partial<PurchaseFields>) => void;
}) {
  return (
    <>
      <TextField
        {...field('shop')}
        label="店"
        maxLength={MAX_SHOP_LENGTH}
        value={value.shop}
        onChange={(shop) => {
          onChange({ shop });
        }}
      />
      <TextField
        {...field('note')}
        label="メモ"
        maxLength={MAX_PURCHASE_NOTE_LENGTH}
        value={value.note}
        onChange={(note) => {
          onChange({ note });
        }}
      />
    </>
  );
}

interface BoughtProps {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly onDone: (on: CalendarDate) => void;
}

/** 「買った」。前と同じ金額と標準の量が入れてあるので、同じならそのまま押せば済む */
export function BoughtPanel(props: BoughtProps) {
  const found = seenPurchases(props.entry.product);
  const [seen, setSeen] = useState(found);
  const [saving, setSaving] = useState(false);
  /** 開いている間に、ほかで記録されたか、標準の量が変わった */
  const [isMoved, setMoved] = useState(false);
  // 自分の保存で変わったときは作り直さない。続けて押したときに、もう 1 回分にしないため
  if (!saving && !isEqual(found, seen)) {
    setSeen(found);
    setMoved(true);
  }
  return (
    <BoughtForm
      {...props}
      key={JSON.stringify(seen)}
      seen={seen}
      isMoved={isMoved}
      saveBy={async (save) => {
        setSaving(true);
        const problem = await save();
        if (problem) setSaving(false);
        return problem;
      }}
    />
  );
}

function BoughtForm({
  library,
  entry: { id, product },
  today,
  disabled,
  onClose,
  onDone,
  seen,
  isMoved,
  saveBy,
}: BoughtProps & {
  seen: SeenPurchases;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
}) {
  const [purchaseId] = useState(() => crypto.randomUUID());
  const [start] = useState(() => boughtFields(product, today));
  const [input, setInput] = useState(start);
  const given = withoutLeftUnit(input, start);
  const set = (part: Partial<PurchaseFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const form = useEntryForm({
    mistakes: BOUGHT_MISTAKES,
    disabled,
    problemText: problemTextFor(product),
    check: () => purchaseMistake(given, today),
    save: () =>
      saveBy(async () => {
        const purchase = toPurchaseInput(purchaseId, given, today);
        if (!purchase) return 'invalid';
        const problem = await library.entries.addPurchase(id, seen, purchase);
        if (!problem) onDone(purchase.on);
        return problem;
      }),
  });
  const { field } = form;
  const last = lastPurchase(product, today);
  const standard = standardOf(product);
  return (
    <EntryPanel
      label={`${calledName(product)}を買った`}
      form={form}
      disabled={disabled}
      answer="記録する"
      intro={
        last === undefined
          ? 'はじめての記録です。'
          : last.on === today
            ? '今日の分は、もう記録してあります。もう 1 つ買ったときだけ、記録してください。'
            : `前に買ったのは ${dateText(last.on)} です。`
      }
      onClose={onClose}
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      {/* 横に並べると、カードの中では年が切れる */}
      <DateField
        {...field('on')}
        label="買った日"
        required
        max={today}
        value={input.on}
        onChange={(on) => {
          set({ on });
        }}
      />
      <AmountField
        {...field('price')}
        label="払った額"
        required
        value={input.price}
        onChange={(price) => {
          set({ price });
        }}
      />
      <QuantityFields
        field={field}
        value={input}
        hint={standard && `量を空にすると、標準の量（${quantityText(standard)}）で記録します。`}
        onChange={set}
      />
      <details className="more-fields">
        <summary>店とメモを残す</summary>
        <div className="stack">
          <ShopAndNote field={field} value={input} onChange={set} />
        </div>
      </details>
    </EntryPanel>
  );
}

type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  purchaseId: string;
  today: CalendarDate;
};

/** 買った記録を、直すか消す */
export function PurchaseScreen(props: ScreenOf) {
  const { entry, state, navigation, purchaseId } = props;
  const shown = useShown();
  const found = entry?.product.purchases?.find(({ id }) => id === purchaseId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!found) return <NotFound text="この記録は見つかりません" onBack={back} />;
  return (
    <PurchaseForm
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

function PurchaseForm({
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
  seen: Purchase;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState(() => purchaseFields(seen));
  const given = withoutLeftUnit(input, purchaseFields(seen));
  const set = (part: Partial<PurchaseFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: BOUGHT_MISTAKES,
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => purchaseMistake(given, today, seen),
    save: () =>
      saveBy(async () => {
        const purchase = toPurchaseInput(seen.id, given, today, seen);
        return purchase
          ? finish(await library.entries.editPurchase(id, seen, purchase))
          : 'invalid';
      }),
  });
  const { field } = form;
  return (
    <EntryScreen
      title="買った記録"
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        <Confirm
          label="この記録を消す"
          question="この記録を消しますか。目安と値上がりは、残りの記録から計算し直します。元に戻せません。"
          answer="消す"
          disabled={!writable}
          action={async () => finish(await library.entries.removePurchase(id, seen))}
        />
      }
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      <div className="field-pair">
        <DateField
          {...field('on')}
          label="買った日"
          required
          // 先の日付が入ってしまっていても、ほかの欄だけを直せる
          max={seen.on > today ? seen.on : today}
          value={input.on}
          onChange={(on) => {
            set({ on });
          }}
        />
        <AmountField
          {...field('price')}
          label="払った額"
          required={seen.price !== undefined}
          value={input.price}
          onChange={(price) => {
            set({ price });
          }}
        />
      </div>
      <QuantityFields
        field={field}
        value={input}
        hint="空にすると、量のない記録になります。"
        onChange={set}
      />
      <ShopAndNote field={field} value={input} onChange={set} />
    </EntryScreen>
  );
}
