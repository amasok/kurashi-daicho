import {
  FUEL_NAMES,
  FUEL_TYPES,
  isKnownFuel,
  MAX_LITERS,
  MAX_VEHICLE_TEXT_LENGTH,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { distanceText, hasOdometer } from '../application/care-input.ts';
import {
  isDeleted,
  isDisposed,
  type ProductEntry,
  type WriteProblem,
} from '../application/state.ts';
import {
  drivenSince,
  NUMBER_NAMES,
  numberRows,
  type SeenVehicle,
  seenVehicle,
  toVehicle,
  VEHICLE_NAMES,
  vehicleFields,
  type VehicleFields,
  vehicleMismatch,
  vehicleMistake,
  vehicleRows,
} from '../application/vehicle-input.ts';
import { SectionHead, type SectionProps } from './entry-sections.tsx';
import {
  EntryScreen,
  NumberField,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, ITEM_NAMES, problemTextFor } from './messages.ts';
import { productPath, vehiclePath } from './navigation.ts';
import { ODOMETER_MISTAKE, useOdometerCheck } from './odometer-check.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

const HIDDEN_NUMBERS = 'エージェントには見せません。メモや書類の名前に書いた番号は見えます。';

/** 車両情報。入っている項目だけを出す。1 つもなければ、入れる道だけを小さく出す */
export function VehicleFacts({ entry, today, disabled, viewOnly, navigation }: SectionProps) {
  const { product } = entry;
  const driven = drivenSince(product, today);
  const rows = vehicleRows(product.vehicle);
  const numbers = numberRows(product.vehicleNumbers);
  const isEmpty = rows.length === 0 && numbers.length === 0;
  const canEdit = !viewOnly && !isDisposed(entry);
  if (isEmpty && !canEdit) return null;
  return (
    <section className="section" aria-label={ITEM_NAMES.vehicle}>
      <SectionHead title={ITEM_NAMES.vehicle}>
        {!disabled && canEdit && (
          <navigation.Link
            to={vehiclePath(entry.id)}
            className="section-action"
            aria-label={`${ITEM_NAMES.vehicle}を${isEmpty ? '入れる' : '直す'}`}
          >
            {isEmpty ? '入れる' : '直す'}
          </navigation.Link>
        )}
      </SectionHead>
      {isEmpty && <p className="aside">タイヤやオイルなど、店で聞かれることを残せます。</p>}
      <Rows rows={rows} />
      {driven && (
        <Rows
          isWide
          rows={[
            ['買ってからの距離', `${distanceText(driven.distance)}（${dateText(driven.on)}まで）`],
          ]}
        />
      )}
      {numbers.length > 0 && (
        <>
          <Rows rows={numbers} />
          <p className="aside">番号は、{HIDDEN_NUMBERS}</p>
        </>
      )}
    </section>
  );
}

const Rows = ({
  rows,
  isWide = false,
}: {
  rows: readonly (readonly [string, string])[];
  isWide?: boolean;
}) =>
  rows.length > 0 && (
    <dl className="facts">
      {rows.map(([name, value]) => (
        <div key={name} className={isWide ? 'wide' : undefined}>
          <dt>{name}</dt>
          <dd className="written">{value}</dd>
        </div>
      ))}
    </dl>
  );

const TOO_LONG = `${String(MAX_VEHICLE_TEXT_LENGTH)} 文字までで入れてください。`;
const LITERS = `「3.5」のように、${String(MAX_LITERS)} までの数字で入れてください。`;
const MISTAKES = {
  firstRegistered: '初度登録は、「令和5年4月」か「2023年4月」のように入れてください。',
  grade: TOO_LONG,
  color: TOO_LONG,
  odometer: ODOMETER_MISTAKE,
  fuel: '燃料を選んでください。',
  tank: `タンクの容量は、${LITERS}`,
  tire: TOO_LONG,
  oil: TOO_LONG,
  oilQuantity: `オイルの量は、${LITERS}`,
  battery: TOO_LONG,
  wiper: TOO_LONG,
  plate: TOO_LONG,
  chassis: TOO_LONG,
} satisfies Record<keyof VehicleFields, string>;

type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
};

/** 車両情報と番号を、まとめて入れて直す */
export function VehicleScreen(props: ScreenOf) {
  const { entry, state, navigation } = props;
  const shown = useShown();
  const found = entry ? seenVehicle(entry.product) : undefined;
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || !found || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!hasOdometer(entry.product)) {
    return <NotFound text="車両情報を入れられるのは、車だけです" onBack={back} />;
  }
  return (
    <VehicleForm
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

function VehicleForm({
  library,
  writable,
  entry: { id, product },
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: ScreenOf & {
  entry: ProductEntry;
  seen: SeenVehicle;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const [input, setInput] = useState(() => vehicleFields(product));
  const odometer = useOdometerCheck([input.odometer], '保存する');
  const form = useEntryForm({
    mistakes: { ...MISTAKES, ...(odometer.text && { odometer: odometer.text }) },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () =>
      odometer.check(vehicleMistake(input, product), () => vehicleMismatch(input, product)),
    save: () =>
      saveBy(async (): Promise<WriteProblem | null> => {
        const entered = toVehicle(input, product);
        if (!entered) return 'invalid';
        const problem = await library.entries.editVehicle(id, seen, entered);
        if (!problem) onDone();
        return problem;
      }),
  });
  const names = { ...VEHICLE_NAMES, ...NUMBER_NAMES };
  const text = (
    name: Exclude<keyof VehicleFields, 'fuel'>,
    {
      unit,
      ...props
    }: Pick<React.ComponentProps<typeof TextField>, 'placeholder' | 'hint' | 'inputMode'> & {
      unit?: string;
    } = {},
  ) => {
    const Entry = name === 'odometer' ? NumberField : TextField;
    return (
      <Entry
        {...form.field(name)}
        {...props}
        label={unit ? `${names[name]}（${unit}）` : names[name]}
        maxLength={MAX_VEHICLE_TEXT_LENGTH}
        value={input[name]}
        onChange={(value) => {
          setInput((before) => ({ ...before, [name]: value }));
        }}
      />
    );
  };
  return (
    <EntryScreen
      title={ITEM_NAMES.vehicle}
      form={form}
      disabled={!writable}
      answer={odometer.answer}
      onBack={onBack}
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      <p className="aside">分かるものだけで、かまいません。車検証と説明書に載っています。</p>
      <div className="field-pair">
        {text('tire', { placeholder: '例：155/65R14' })}
        {text('oil', { placeholder: '例：0W-20' })}
      </div>
      <div className="field-pair">
        {text('oilQuantity', { unit: 'L', placeholder: '例：3.5', inputMode: 'decimal' })}
        {text('tank', { unit: 'L', placeholder: '例：42', inputMode: 'decimal' })}
      </div>
      <SelectField
        {...form.field('fuel')}
        label={names.fuel}
        value={input.fuel}
        options={[
          ['', '選んでいません'],
          ...FUEL_TYPES.map((fuel) => [fuel, FUEL_NAMES[fuel]] as const),
          ...(input.fuel === '' || isKnownFuel(input.fuel)
            ? []
            : [[input.fuel, input.fuel] as const]),
        ]}
        onChange={(fuel) => {
          setInput((before) => ({ ...before, fuel }));
        }}
      />
      <div className="field-pair">
        {text('battery', { placeholder: '例：M-42' })}
        {text('wiper', { placeholder: '例：500mm' })}
      </div>
      {text('firstRegistered', {
        placeholder: '例：令和5年4月',
        hint: '車検証の「初度登録年月」です。',
      })}
      <div className="field-pair">
        {text('grade')}
        {text('color')}
      </div>
      {text('odometer', {
        unit: 'km',
        placeholder: '例：12,000',
        inputMode: 'numeric',
        hint: '入れておくと、買ってからの距離が出ます。',
      })}
      <fieldset className="stack vehicle-numbers">
        <legend>{ITEM_NAMES.vehicleNumbers}</legend>
        <p className="aside">{HIDDEN_NUMBERS}</p>
        {text('plate')}
        {text('chassis')}
      </fieldset>
    </EntryScreen>
  );
}
