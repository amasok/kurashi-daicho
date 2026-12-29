import {
  type CalendarDate,
  careId,
  type CareRecord,
  type CareTask,
  isEqual,
  isKnownCareUnit,
  MAX_CARE_DISTANCE,
  MAX_CARE_EVERY,
  MAX_CARE_NAME_LENGTH,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
  oneLine,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  careExamples,
  careMismatch,
  careNameOf,
  careNoticeOf,
  careRecordFields,
  type CareRecordFields,
  careRecordMistake,
  careTaskFields,
  type CareTaskFields,
  careTaskMistake,
  doneFields,
  hasCare,
  hasOdometer,
  type SeenCare,
  seenCare,
  textOf,
  toCareRecord,
  toCareTask,
} from '../application/care-input.ts';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryPanel,
  EntryScreen,
  type FieldState,
  Radios,
  SelectField,
  NumberField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { NoticeChoice } from './notice.tsx';
import { ODOMETER_MISTAKE, useOdometerCheck } from './odometer-check.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

const count = (value: number): string => value.toLocaleString('ja-JP');

const TASK_MISTAKES = {
  name: `やることの名前を、${String(MAX_CARE_NAME_LENGTH)} 文字までで入れてください。`,
  every: `間隔は、1 から ${count(MAX_CARE_EVERY.week)} 週か、1 から ${count(MAX_CARE_EVERY.month)} か月までの数字で入れてください。`,
  distance: `走行距離の間隔は、1 から ${count(MAX_CARE_DISTANCE)} までの数字で入れてください。`,
  lastOn: '前にやった日を、今日までの日付で入れるか、空にしてください。',
};
const RECORD_MISTAKES = {
  on: 'やった日を、今日までの日付で入れてください。',
  price: '払った額は、「1280」のように数字だけで入れてください。',
  odometer: ODOMETER_MISTAKE,
  shop: `店は ${String(MAX_SHOP_LENGTH)} 文字までです。`,
  note: `メモは ${String(MAX_PURCHASE_NOTE_LENGTH)} 文字までです。`,
} satisfies Record<keyof CareRecordFields, string>;

export type FieldOf = (name: string) => FieldState;

export function OdometerField({
  field,
  value,
  onChange,
}: {
  field: FieldOf;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <NumberField
      {...field('odometer')}
      label="走行距離（km）"
      inputMode="numeric"
      placeholder="例：45,210"
      value={value}
      onChange={onChange}
    />
  );
}

export function ShopAndNote({
  field,
  value,
  shops = [],
  onChange,
}: {
  field: FieldOf;
  value: Pick<CareRecordFields, 'shop' | 'note'>;
  /** 前に入れた店。候補に出す */
  shops?: readonly string[];
  onChange: (part: Partial<Pick<CareRecordFields, 'shop' | 'note'>>) => void;
}) {
  return (
    <>
      <TextField
        {...field('shop')}
        label="店"
        maxLength={MAX_SHOP_LENGTH}
        suggestions={shops}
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

const Moved = () => (
  <p role="alert" className="note">
    ほかの画面か端末で変わっていました。新しい内容に替えました。
  </p>
);

type SaveBy = ReturnType<typeof useStart>['saveBy'];

interface DoneProps {
  readonly library: Library;
  readonly entry: ProductEntry;
  /** いまの、やることとその記録 */
  readonly found: SeenCare;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly onDone: (on: CalendarDate) => void;
}

/** 「やった」。日は今日が入れてあるので、そのまま押せば済む */
export function DonePanel(props: DoneProps) {
  const { found } = props;
  const [seen, setSeen] = useState(found);
  const [saving, setSaving] = useState(false);
  /** 開いている間に、ほかで記録されたか、やることが変わった */
  const [isMoved, setMoved] = useState(false);
  // 自分の保存で変わったときは作り直さない。続けて押したときに、もう 1 回分にしないため
  if (!saving && !isEqual(found, seen)) {
    setSeen(found);
    setMoved(true);
  }
  return (
    <DoneForm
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

function DoneForm({
  library,
  entry: { id, product },
  today,
  disabled,
  onClose,
  onDone,
  seen,
  isMoved,
  saveBy,
}: DoneProps & { seen: SeenCare; isMoved: boolean; saveBy: SaveBy }) {
  const { task, records } = seen;
  const [recordId] = useState(() => careId(crypto.randomUUID()));
  const [input, setInput] = useState(() => doneFields(product, task.id, today));
  const set = (part: Partial<CareRecordFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const odometer = useOdometerCheck([input.on, input.odometer], '記録する');
  const form = useEntryForm({
    mistakes: { ...RECORD_MISTAKES, ...(odometer.text && { odometer: odometer.text }) },
    disabled,
    problemText: problemTextFor(product),
    check: () =>
      odometer.check(careRecordMistake(input, today), () => careMismatch(product, input)),
    save: () =>
      saveBy(async () => {
        const record = toCareRecord({ id: recordId, taskId: task.id }, input, today);
        if (!record) return 'invalid';
        const problem = await library.entries.addCareRecord(id, seen, record);
        if (!problem) onDone(record.on);
        return problem;
      }),
  });
  const { field } = form;
  const last = records.findLast(({ on }) => on <= today);
  // 走行距離から目安を出すものだけは、畳まずに聞く
  const isByDistance = hasOdometer(product) && task.distance !== undefined;
  const odometerField = hasOdometer(product) && (
    <OdometerField
      field={field}
      value={input.odometer}
      onChange={(value) => {
        set({ odometer: value });
      }}
    />
  );
  return (
    <EntryPanel
      label={`${calledName(product)}の${oneLine(task.name)}をやった`}
      form={form}
      disabled={disabled}
      answer={odometer.answer}
      intro={
        last === undefined
          ? 'はじめての記録です。日付のほかは、空でもかまいません。'
          : last.on === today
            ? '今日の分は、もう記録してあります。もう 1 回やったときだけ、記録してください。'
            : `前にやったのは ${dateText(last.on)} です。日付のほかは、空でもかまいません。`
      }
      onClose={onClose}
    >
      {isMoved && <Moved />}
      <DateField
        {...field('on')}
        label="やった日"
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
        value={input.price}
        onChange={(price) => {
          set({ price });
        }}
      />
      {isByDistance && odometerField}
      <details className="more-fields">
        <summary>
          {isByDistance || !hasOdometer(product) ? '店とメモを残す' : '走行距離と、店とメモを残す'}
        </summary>
        <div className="stack">
          {!isByDistance && odometerField}
          <ShopAndNote field={field} value={input} onChange={set} />
        </div>
      </details>
    </EntryPanel>
  );
}

type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  today: CalendarDate;
};

/** やることを足すか、直す */
export function CareTaskScreen(props: ScreenOf & { taskId: string | null }) {
  const { entry, state, navigation, taskId } = props;
  const shown = useShown();
  const found = entry && taskId !== null ? seenCare(entry.product, taskId) : undefined;
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!hasCare(entry.product) || (taskId !== null && !found)) {
    return <NotFound text="このメンテは見つかりません" onBack={back} />;
  }
  return (
    <CareTaskForm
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

function CareTaskForm({
  library,
  writable,
  entry: { id, vaultId, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: ScreenOf & {
  entry: ProductEntry;
  seen: SeenCare | undefined;
  isMoved: boolean;
  saveBy: SaveBy;
  onBack: () => void;
  onDone: () => void;
}) {
  const before = seen?.task;
  // 保存に失敗して押し直しても、同じ ID のままにする
  const [ids] = useState(() => ({
    task: before?.id ?? careId(crypto.randomUUID()),
    record: careId(crypto.randomUUID()),
  }));
  const [input, setInput] = useState(() => careTaskFields(before));
  const set = (part: Partial<CareTaskFields>) => {
    setInput((entered) => ({ ...entered, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: TASK_MISTAKES,
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => careTaskMistake(input, today, before),
    save: () =>
      saveBy(async () => {
        const task = toCareTask(ids.task, input, today, before);
        if (!task) return 'invalid';
        if (seen) return finish(await library.entries.editCareTask(id, seen, task));
        const last =
          input.lastOn === ''
            ? undefined
            : toCareRecord(
                { id: ids.record, taskId: ids.task },
                { on: input.lastOn, price: '', odometer: '', shop: '', note: '' },
                today,
              );
        return last === null
          ? 'invalid'
          : finish(await library.entries.addCareTask(id, task, last));
      }),
  });
  const { field } = form;
  const examples = careExamples(product);
  const isCar = hasOdometer(product);
  const days = careNoticeOf(input, before);
  const { unit } = input;
  return (
    <EntryScreen
      title={seen ? 'メンテを直す' : 'メンテを足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="このメンテを消す"
            question={`「${oneLine(seen.task.name)}」を消しますか。${
              seen.records.length > 0
                ? `やった記録 ${String(seen.records.length)} 件も一緒に消えます。`
                : ''
            }元に戻せません。目安だけを止めるなら、間隔を空にしてください。`}
            answer="消す"
            disabled={!writable}
            action={async () => finish(await library.entries.removeCareTask(id, seen))}
          />
        )
      }
    >
      {isMoved && <Moved />}
      {!seen && examples.length > 0 && (
        <Radios
          legend="よくあるものから選ぶ"
          value={examples.find(({ name }) => name === input.name)?.name ?? ''}
          options={[
            ...examples.map(({ name }) => [name, name] as const),
            ['', '自分で名前を付ける'],
          ]}
          onChange={(name) => {
            set(fieldsOf(examples.find((example) => example.name === name)));
          }}
        />
      )}
      <TextField
        {...field('name')}
        label="やること"
        required
        maxLength={MAX_CARE_NAME_LENGTH}
        value={input.name}
        onChange={(name) => {
          set({ name });
        }}
      />
      <div className="field-pair">
        <TextField
          {...field('every')}
          label="間隔"
          inputMode="numeric"
          placeholder="例：6"
          value={input.every}
          onChange={(every) => {
            set({ every });
          }}
        />
        <SelectField
          {...field('unit')}
          label="間隔の単位"
          value={unit}
          options={[
            ['week', '週ごと'],
            ['month', 'か月ごと'],
            ...(isKnownCareUnit(unit) ? [] : [[unit, 'ほかの単位'] as const]),
          ]}
          onChange={(next) => {
            set({ unit: next });
          }}
        />
      </div>
      {isCar && (
        <NumberField
          {...field('distance')}
          label="走行距離の間隔（km）"
          inputMode="numeric"
          placeholder="例：5,000"
          value={input.distance}
          onChange={(distance) => {
            set({ distance });
          }}
        />
      )}
      <p className="aside care-hint">
        {seen ? '' : 'はじめに入る間隔は目安です。'}
        {isCar ? '車の説明書' : '説明書'}に合わせて直してください。
        {isCar && '両方を入れると、早いほうを目安にします。'}
        空にすると、目安を出さずに記録だけを残します。
      </p>
      {!seen && (
        <DateField
          {...field('lastOn')}
          label="前にやった日"
          hint="分かれば入れてください。次の目安が、すぐに出ます。"
          max={today}
          value={input.lastOn}
          onChange={(lastOn) => {
            set({ lastOn });
          }}
        />
      )}
      {days && (
        <NoticeChoice
          legend="目安の前に知らせますか"
          chosen={[7]}
          days={days}
          vaultId={vaultId}
          onChange={(notice) => {
            set({ notice });
          }}
        />
      )}
    </EntryScreen>
  );
}

/** 候補を選んだときに入れるもの。「自分で名前を付ける」なら、空にする */
const fieldsOf = (example: CareTask | undefined): Partial<CareTaskFields> => ({
  name: example?.name ?? '',
  every: textOf(example?.every),
  unit: example?.unit ?? 'month',
  distance: textOf(example?.distance),
});

/** やった記録を、直すか消す */
export function CareRecordScreen(props: ScreenOf & { recordId: string }) {
  const { entry, state, navigation, recordId } = props;
  const shown = useShown();
  const found = entry?.product.careLog?.find(({ id }) => id === recordId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!found) return <NotFound text="この記録は見つかりません" onBack={back} />;
  return (
    <CareRecordForm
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

function CareRecordForm({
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
  seen: CareRecord;
  isMoved: boolean;
  saveBy: SaveBy;
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState(() => careRecordFields(seen));
  const set = (part: Partial<CareRecordFields>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const odometer = useOdometerCheck([input.on, input.odometer], '保存する');
  const form = useEntryForm({
    mistakes: { ...RECORD_MISTAKES, ...(odometer.text && { odometer: odometer.text }) },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () =>
      odometer.check(careRecordMistake(input, today, seen), () =>
        careMismatch(product, input, seen),
      ),
    save: () =>
      saveBy(async () => {
        const record = toCareRecord(seen, input, today, seen);
        return record ? finish(await library.entries.editCareRecord(id, seen, record)) : 'invalid';
      }),
  });
  const { field } = form;
  return (
    <EntryScreen
      title="メンテの記録"
      form={form}
      disabled={!writable}
      answer={odometer.answer}
      onBack={onBack}
      after={
        <Confirm
          label="この記録を消す"
          question="この記録を消しますか。目安は、残りの記録から計算し直します。元に戻せません。"
          answer="消す"
          disabled={!writable}
          action={async () => finish(await library.entries.removeCareRecord(id, seen))}
        />
      }
    >
      {isMoved && <Moved />}
      <p className="text">{careNameOf(product, seen.taskId)}</p>
      <div className="field-pair">
        <DateField
          {...field('on')}
          label="やった日"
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
          value={input.price}
          onChange={(price) => {
            set({ price });
          }}
        />
      </div>
      {(hasOdometer(product) || seen.odometer !== undefined) && (
        <OdometerField
          field={field}
          value={input.odometer}
          onChange={(value) => {
            set({ odometer: value });
          }}
        />
      )}
      <ShopAndNote field={field} value={input} onChange={set} />
    </EntryScreen>
  );
}
