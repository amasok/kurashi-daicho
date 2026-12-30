import type { CalendarDate } from '@torisetsu/domain/library';
import { usdRateText } from '../application/price.ts';
import type { RateEntry, ShownRate } from '../application/rate-input.ts';
import { type FieldState, TextField } from './fields.tsx';
import { useUsdRates } from './rates.tsx';

export const RATE_MISTAKE =
  'レートは、1 ドルの円を「150.25」のように、小数 2 桁までの、20 から 1000 までの数字で入れるか、空にしてください。';

/** 「12月29日」 */
const dayText = (on: CalendarDate): string =>
  `${String(Number(on.slice(5, 7)))}月${String(Number(on.slice(8)))}日`;

/** その日の、1 ドルの円。日付に合わせて入れておき、人が直したら、日付を替えても上書きしない */
export function RateField({
  field,
  label,
  day,
  shown: { text, found },
  on,
  isAverage = false,
  onChange,
}: {
  field: FieldState;
  label: string;
  /** 日付の欄の名前 */
  day: string;
  shown: ShownRate;
  /** 日付の欄に入っているもの */
  on: string;
  /** 平均の買値と組の、平均のレートか。日付からは入れない */
  isAverage?: boolean;
  onChange: (entry: RateEntry) => void;
}) {
  const { status } = useUsdRates(true);
  const isFound = found !== undefined && text === usdRateText(found.sen);
  const hint = isAverage
    ? '合わせた日のものでなく、買ったときのレートの平均です。分からなければ空にします。円の差は、いまのレートで計算した目安になります。'
    : status === 'waiting'
      ? 'レートを読んでいます。'
      : isFound
        ? `${dayText(found.on)}のレートです。違うレートで買ったときは、直せます。`
        : found
          ? undefined
          : status === 'failed'
            ? 'レートを読めませんでした。分かれば入れます。空でも保存できます。'
            : on === ''
              ? `${day}を入れると、その日のレートが入ります。`
              : 'この日のレートは分かりません。分かれば入れます。空なら、いまのレートで計算した目安になります。';
  return (
    <div className="stack-tight">
      <TextField
        {...field}
        label={`${label}（1 ドル、円）`}
        inputMode="decimal"
        hint={hint}
        value={text}
        onChange={(entered) => {
          onChange({ text: entered });
        }}
      />
      {found && !isFound && (
        <button
          type="button"
          className="button button-small"
          onClick={() => {
            onChange('auto');
          }}
        >
          {dayText(found.on)}のレート（{usdRateText(found.sen)}円）に戻す
        </button>
      )}
    </div>
  );
}
