import {
  type CalendarDate,
  careId,
  type Fill,
  isEqual,
  MAX_LITERS,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { distanceText } from '../application/care-input.ts';
import {
  type FillFields,
  fillFields,
  fillMismatch,
  fillMistake,
  lastFill,
  newFillFields,
  seenFuel,
  shopsOf,
  toFillInput,
} from '../application/fuel-input.ts';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { type FieldOf, OdometerField, ShopAndNote } from './care-form.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryPanel,
  EntryScreen,
  Radios,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { ODOMETER_MISTAKE, useOdometerCheck } from './odometer-check.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './missing.tsx';

const MISTAKES = {
  on: '給油した日を、今日までの日付で入れてください。',
  quantity: `入れた量は、「32.5」のように、${String(MAX_LITERS)} までの数字で入れてください。`,
  price: '払った額は、「5480」のように数字だけで入れてください。',
  odometer: ODOMETER_MISTAKE,
  shop: `店は ${String(MAX_SHOP_LENGTH)} 文字までです。`,
  note: `メモは ${String(MAX_PURCHASE_NOTE_LENGTH)} 文字までです。`,
} satisfies Record<Exclude<keyof FillFields, 'isFull'>, string>;

/** 店とメモのほかの欄。スタンドで続けて入れられるように、レシートとメーターで見るものを並べる */
function MainFields({
  field,
  value,
  max,
  needsQuantity,
  onChange,
}: {
  field: FieldOf;
  value: FillFields;
  max: CalendarDate;
  needsQuantity: boolean;
  onChange: (part: Partial<FillFields>) => void;
}) {
  return (
    <>
      <DateField
        {...field('on')}
        label="給油した日"
        required
        max={max}
        value={value.on}
        onChange={(on) => {
          onChange({ on });
        }}
      />
      <div className="field-pair">
        <TextField
          {...field('quantity')}
          label="量（L）"
          required={needsQuantity}
          inputMode="decimal"
          placeholder="例：32.5"
          value={value.quantity}
          onChange={(quantity) => {
            onChange({ quantity });
          }}
        />
        <AmountField
          {...field('price')}
          label="払った額"
          value={value.price}
          onChange={(price) => {
            onChange({ price });
          }}
        />
      </div>
      <OdometerField
        field={field}
        value={value.odometer}
        onChange={(odometer) => {
          onChange({ odometer });
        }}
      />
      <Radios
        legend="どこまで入れましたか"
        value={value.isFull ? 'full' : 'partial'}
        options={[
          ['full', '満タン'],
          ['partial', '途中まで'],
        ]}
        onChange={(chosen) => {
          onChange({ isFull: chosen === 'full' });
        }}
      />
    </>
  );
}

interface FillPanelProps {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onClose: () => void;
  /** @param isFolded 古いので、並びには入らず、すぐ年ごとの合計に入った */
  readonly onDone: (on: CalendarDate, isFolded: boolean) => void;
}

/** 「給油した」。日付と満タンは入れてあるので、量を入れれば記録できる */
export function FillPanel({
  library,
  entry: { id, product },
  today,
  disabled,
  onClose,
  onDone,
}: FillPanelProps) {
  const found = seenFuel(product);
  const [seen, setSeen] = useState(found);
  const [saving, setSaving] = useState(false);
  /** 開いている間に、ほかで給油が記録されたか、直された。`asked` なら、同じ分でないかをもう確かめた */
  const [moved, setMoved] = useState<'no' | 'yes' | 'asked'>('no');
  // 前の記録から入れておくものはないので、変わっても、打ったものは消さない
  if (!saving && !isEqual(found, seen)) {
    setSeen(found);
    setMoved('yes');
  }
  const [fillId] = useState(() => careId(crypto.randomUUID()));
  const [input, setInput] = useState(() => newFillFields(today));
  const set = (part: Partial<FillFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const odometer = useOdometerCheck([input.on, input.odometer], '記録する');
  const form = useEntryForm({
    mistakes: {
      ...MISTAKES,
      ...(odometer.text && { odometer: odometer.text }),
      moved: 'ほかで給油の記録が変わりました。別の給油なら、もう一度押してください。',
    },
    disabled,
    problemText: problemTextFor(product),
    check: () => {
      const mistake = odometer.check(fillMistake(input, today), () => fillMismatch(product, input));
      // 知らせに気付かずに押しても、同じ給油を 2 回分にしない
      if (mistake !== null || moved !== 'yes') return mistake;
      setMoved('asked');
      return 'moved';
    },
    save: async () => {
      const fill = toFillInput(fillId, input, today);
      if (!fill) return 'invalid';
      setSaving(true);
      const result = await library.entries.addFill(id, seen, fill);
      if (result === 'listed' || result === 'folded') {
        onDone(fill.on, result === 'folded');
        return null;
      }
      setSaving(false);
      return result;
    },
  });
  const { field } = form;
  const last = lastFill(product, today);
  return (
    <EntryPanel
      label={`${calledName(product)}に給油した`}
      form={form}
      disabled={disabled}
      answer={odometer.answer}
      intro={
        last === undefined
          ? 'はじめての記録です。額と走行距離は、空でもかまいません。'
          : last.on === today
            ? '今日の分は、もう記録してあります。もう 1 回入れたときだけ、記録してください。'
            : `前の給油は ${dateText(last.on)} です${
                last.odometer === undefined ? '' : `（${distanceText(last.odometer)}）`
              }。額と走行距離は、空でもかまいません。`
      }
      onClose={onClose}
    >
      {moved !== 'no' && (
        <p role="alert" className="note">
          ほかの画面か端末で、給油の記録が変わりました。同じ分なら、記録せずに「やめる」を押してください。
        </p>
      )}
      <MainFields field={field} value={input} max={today} needsQuantity onChange={set} />
      <details className="more-fields">
        <summary>店とメモを残す</summary>
        <div className="stack">
          <ShopAndNote field={field} value={input} shops={shopsOf(product)} onChange={set} />
        </div>
      </details>
    </EntryPanel>
  );
}

type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  today: CalendarDate;
};

/** 給油の記録を、直すか消す */
export function FillScreen(props: ScreenOf & { fillId: string }) {
  const { entry, state, navigation, fillId } = props;
  const shown = useShown();
  const found = entry?.product.fuel?.find(({ id }) => id === fillId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!found) {
    const isFolded = entry.product.fuelFolded?.some(({ id }) => id === fillId);
    return (
      <NotFound
        text={
          isFolded
            ? 'この給油は、年ごとの合計に入ったので、もう直せません'
            : 'この記録は見つかりません'
        }
        onBack={back}
      />
    );
  }
  return (
    <FillForm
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

function FillForm({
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
  seen: Fill;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState(() => fillFields(seen));
  const set = (part: Partial<FillFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const odometer = useOdometerCheck([input.on, input.odometer], '保存する');
  const form = useEntryForm({
    mistakes: { ...MISTAKES, ...(odometer.text && { odometer: odometer.text }) },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () =>
      odometer.check(fillMistake(input, today, seen), () => fillMismatch(product, input, seen)),
    save: () =>
      saveBy(async () => {
        const fill = toFillInput(seen.id, input, today, seen);
        return fill ? finish(await library.entries.editFill(id, seen, fill)) : 'invalid';
      }),
  });
  const { field } = form;
  return (
    <EntryScreen
      title="給油の記録"
      form={form}
      disabled={!writable}
      answer={odometer.answer}
      onBack={onBack}
      after={
        <Confirm
          label="この記録を消す"
          question="この記録を消しますか。燃費と値段は、残りの記録から計算し直します。元に戻せません。"
          answer="消す"
          disabled={!writable}
          action={async () => finish(await library.entries.removeFill(id, seen))}
        />
      }
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      <MainFields
        field={field}
        value={input}
        // 先の日付が入ってしまっていても、ほかの欄だけを直せる
        max={seen.on > today ? seen.on : today}
        needsQuantity={seen.quantity !== undefined}
        onChange={set}
      />
      <ShopAndNote field={field} value={input} shops={shopsOf(product)} onChange={set} />
    </EntryScreen>
  );
}
