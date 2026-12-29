import {
  type CalendarDate,
  isEqual,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_QUANTITY,
  MAX_SHOP_LENGTH,
  MAX_UNIT_LENGTH,
  type Purchase,
  type StockGap,
  stockGap,
  type StockInput,
} from '@torisetsu/domain/library';
import { type ReactNode, useId, useState } from 'react';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import {
  boughtFields,
  lastPurchase,
  purchaseFields,
  type PurchaseFields,
  purchaseMistake,
  type QuantityInput,
  type Recounted,
  recounted,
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
  NumberField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor, quantityText, quantityWith } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

export const BOUGHT_MISTAKES = {
  on: '買った日を、今日までの日付で入れてください。',
  price: '払った額は、「1280」のように数字だけで入れるか、空のままにしてください。',
  quantity: `量は、「1.5」のように、0.001 から ${MAX_QUANTITY.toLocaleString('ja-JP')} までの数字で入れてください。`,
  unit: `単位は ${String(MAX_UNIT_LENGTH)} 文字までで、量と一緒に入れてください。`,
  shop: `店は ${String(MAX_SHOP_LENGTH)} 文字までです。`,
  note: `メモは ${String(MAX_PURCHASE_NOTE_LENGTH)} 文字までです。`,
} satisfies Record<keyof PurchaseFields, string>;

type FieldOf = (name: string) => FieldState;

/** 金額の欄に添える説明 */
export const PRICE_HINT = '分からなければ、空のままで。';

/** 量と単位。標準の量と、買った量と、家にある量に使う */
export function QuantityFields({
  field,
  label = '量',
  unitLabel = '単位',
  hint,
  value: { quantity, unit },
  onChange,
}: {
  field: FieldOf;
  label?: string;
  unitLabel?: ReactNode;
  hint?: string | undefined;
  value: QuantityInput;
  onChange: (value: QuantityInput) => void;
}) {
  const hintId = useId();
  return (
    <div className="stack-tight">
      <div className="field-pair">
        <NumberField
          {...field('quantity')}
          noteId={hint && hintId}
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
          label={unitLabel}
          placeholder="例：kg"
          maxLength={MAX_UNIT_LENGTH}
          value={unit}
          onChange={(entered) => {
            onChange({ quantity, unit: entered });
          }}
        />
      </div>
      {hint && (
        <p id={hintId} className="aside">
          {hint}
        </p>
      )}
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
  /** 抜けているかもしれない分を足す。その日と量を入れておく */
  readonly fillsGap?: boolean;
  readonly onClose: () => void;
  /** @param after 数えた量にも足したなら、足した後の量 */
  readonly onDone: (on: CalendarDate, after?: StockInput) => void;
}

/**
 * 枠を開いている間に見せているもの。ほかで変わったら、新しいものに替えて `isMoved` にする。
 * 自分の保存で変わったときは替えない。続けて押したときに、もう 1 回分にしないため
 */
export function useSeen<T>(found: T) {
  const [seen, setSeen] = useState(found);
  const [saving, setSaving] = useState(false);
  const [isMoved, setMoved] = useState(false);
  if (!saving && !isEqual(found, seen)) {
    setSeen(found);
    setMoved(true);
  }
  const saveBy: ReturnType<typeof useStart>['saveBy'] = async (save) => {
    setSaving(true);
    const problem = await save();
    if (problem) setSaving(false);
    return problem;
  };
  return { seen, isMoved, saveBy };
}

/** ほかの画面か端末で変わったので、入力を作り直した */
export const Moved = () => (
  <p role="alert" className="note">
    ほかの画面か端末で変わっていました。新しい内容に替えました。
  </p>
);

/** 「買った」。前と同じ金額と標準の量が入れてあるので、同じならそのまま押せば済む */
export function BoughtPanel(props: BoughtProps) {
  const { entry, today, fillsGap = false, onClose } = props;
  const { seen: shown, ...rest } = useSeen({
    seen: seenPurchases(entry.product),
    gap: stockGap(entry.product, today),
  });
  // ふつうの「買った」に替えると、そのまま押したときに、もう 1 回分になる
  if (fillsGap && !shown.gap) {
    return (
      <div className="entry-panel">
        <p role="alert" className="note">
          ほかの画面か端末で変わり、抜けはなくなりました。
        </p>
        <button type="button" className="button" onClick={onClose}>
          閉じる
        </button>
      </div>
    );
  }
  return <BoughtForm {...props} {...shown} {...rest} key={JSON.stringify(shown)} />;
}

function BoughtForm({
  library,
  entry: { id, product },
  today,
  disabled,
  onClose,
  onDone,
  fillsGap = false,
  gap,
  seen,
  isMoved,
  saveBy,
}: BoughtProps & {
  /** いま抜けているかもしれない分 */
  gap: StockGap | undefined;
  seen: SeenPurchases;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
}) {
  const [purchaseId] = useState(() => crypto.randomUUID());
  const [start] = useState(() => boughtFields(product, today, fillsGap ? gap : undefined));
  const [input, setInput] = useState(start);
  /** 数えた量に、この分が入っていない。人が選ぶまでは、日付で決める */
  const [isApart, setApart] = useState<boolean | null>(null);
  const given = withoutLeftUnit(input, start);
  const set = (part: Partial<PurchaseFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const counted = recounted(product, given);
  const isGapDay = counted !== undefined && counted.stock.id === gap?.stockId;
  // 抜けているかもしれない分は、数えた量に入っている
  const offered = fillsGap && isGapDay ? undefined : counted;
  // 今日なら、数えた後に買ったことが多い。前の日の分と、数えた量が買った記録より多いときは、入れて数えた
  // ものとする。足すと、抜けが埋まらない
  const isAdded = isApart ?? (input.on === today && !isGapDay);
  const form = useEntryForm({
    mistakes: BOUGHT_MISTAKES,
    disabled,
    problemText: problemTextFor(product),
    check: () => purchaseMistake(given, today),
    save: () =>
      saveBy(async () => {
        const purchase = toPurchaseInput(purchaseId, given, today);
        if (!purchase) return 'invalid';
        const after = isAdded ? offered?.after : undefined;
        const problem = await library.entries.addPurchase(id, seen, purchase, after);
        if (!problem) onDone(purchase.on, after);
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
        fillsGap
          ? '抜けていた分を記録します。日と量が違えば、直してください。'
          : last === undefined
            ? 'はじめての記録です。'
            : last.on === today
              ? '今日の分は、もう記録してあります。もう 1 つ買ったときだけ、記録してください。'
              : `前に買ったのは ${dateText(last.on)} です。`
      }
      onClose={onClose}
    >
      {isMoved && <Moved />}
      {/* 横に並べると、カードの中では年が切れる */}
      <DateField
        {...field('on')}
        label="買った日"
        required
        max={today}
        value={input.on}
        onChange={(on) => {
          set({ on });
          setApart(null);
        }}
      />
      <AmountField
        {...field('price')}
        label="払った額"
        hint={PRICE_HINT}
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
      {offered && <ApartField recounted={offered} checked={isAdded} onChange={setApart} />}
      <details className="more-fields">
        <summary>店とメモを残す</summary>
        <div className="stack">
          <ShopAndNote field={field} value={input} onChange={set} />
        </div>
      </details>
    </EntryPanel>
  );
}

/** 数えた日と同じ日に買ったとき。数えた量は、その日の終わりの量なので、入っていなければ足す */
function ApartField({
  recounted: { stock, after },
  checked,
  onChange,
}: {
  recounted: Recounted;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="choice">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-describedby={`${id}-note`}
        onChange={({ target }) => {
          onChange(target.checked);
        }}
      />
      <div>
        <label htmlFor={id}>数えた {quantityWith(stock, 'に、この分は入っていない')}</label>
        <p id={`${id}-note`}>
          {checked
            ? `家にある量も ${quantityWith(after, 'にします。')}`
            : `家にある量は ${quantityWith(stock, 'のままにします。')}`}
        </p>
      </div>
    </div>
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
      {isMoved && <Moved />}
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
          hint={PRICE_HINT}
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
