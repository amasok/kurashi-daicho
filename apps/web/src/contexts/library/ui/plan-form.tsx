import {
  type CalendarDate,
  hasRounds,
  oneLine,
  planOf,
  reinvestOf,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  changesPlan,
  changesReinvest,
  chosenMonth,
  type MonthChoice,
  monthName,
  type PlanFields,
  planFields,
  planMonths,
  reinvestMonths,
  type SeenPlan,
  seenPlan,
  toPlan,
} from '../application/plan-input.ts';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import {
  AmountField,
  EntryScreen,
  type FieldState,
  Radios,
  SelectField,
  useEntryForm,
} from './fields.tsx';
import { calledName, problemTextFor } from './messages.ts';

// 積立と、分配金の再投資を決める画面 (docs/assets.md の「積立と再投資」)

export function PlanScreen({ lotId, ...props }: ScreenOf & { lotId: string }) {
  const { product } = props.entry ?? {};
  const found = product && seenPlan(product, lotId);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={
        !product
          ? null
          : !found
            ? 'この持ち分は見つかりません'
            : hasRounds(product)
              ? null
              : '積立と再投資は、投資信託だけで使えます'
      }
    >
      {({ key, seen, ...form }) => seen && <PlanForm key={key} {...form} seen={seen} />}
    </AssetScreen>
  );
}

const DAYS = Array.from({ length: 31 }, (_, index): readonly [string, string] => [
  String(index + 1),
  `${String(index + 1)} 日`,
]);
const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const [YES, NO] = ['yes', 'no'] as const;

function PlanForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<SeenPlan>) {
  const { lot } = seen;
  const before = planOf(lot);
  const isReinvesting = reinvestOf(lot) !== undefined;
  const [input, setInput] = useState<PlanFields>(() => planFields(product, lot));
  const plan = toPlan(input, product, lot, today);
  const form = useEntryForm({
    mistakes: {
      amount: '毎月の額を、「50000」のように、1 円以上の数字で入れてください。',
      from: 'どの月の分からかを選んでください。',
      paidMonths: '決算の月を、1 つ以上選んでください。',
      reinvestFrom: 'どの月の分からかを選んでください。',
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (typeof plan === 'string' ? plan : null),
    save: () =>
      saveBy(async () => {
        if (typeof plan === 'string') return 'invalid';
        const problem = await library.entries.setPlan(id, seen, plan);
        if (!problem) onDone();
        return problem;
      }),
  });
  const set = (part: Partial<PlanFields>) => {
    setInput((all) => ({ ...all, ...part }));
  };
  const { saves, reinvests, paidMonths } = input;
  const months = planMonths(product, lot, input, today);
  const paid = reinvestMonths(product, lot, input, today);
  const hasOthers = (product.lots ?? []).length > 1;
  return (
    <EntryScreen title="積立・再投資" form={form} disabled={!writable} onBack={onBack}>
      {isMoved && <Moved />}
      <p className="current-price">
        <strong>{calledName(product)}</strong>
        <span className="aside">
          {[lot.holder && `${oneLine(lot.holder)}の分`, lot.account && oneLine(lot.account)]
            .filter(Boolean)
            .join('、')}
        </span>
      </p>
      <Radios
        legend="毎月の積立"
        value={saves}
        options={[
          [YES, '積み立てる'],
          [NO, '積み立てない'],
        ]}
        onChange={(chosen) => {
          set({ saves: chosen });
        }}
      />
      {saves === YES && (
        <>
          <AmountField
            {...form.field('amount')}
            label="毎月の額（円）"
            required
            value={input.amount}
            onChange={(amount) => {
              set({ amount });
            }}
          />
          <SelectField
            {...form.field('day')}
            label="積立の設定日"
            value={input.day}
            options={DAYS}
            onChange={(day) => {
              set({ day });
            }}
          />
          <p className="aside">
            土日・祝日・年末年始なら、次の営業日にずらして計算します。その日がない月は、月末にします。
          </p>
          <Radios
            legend="どの日の値段で買うか"
            value={input.settles}
            options={[
              ['same', '設定日'],
              ['next', '次の営業日'],
            ]}
            onChange={(settles) => {
              set({ settles });
            }}
          />
          <p className="aside">
            海外の株や債券の投資信託は、次の営業日が多いです。目論見書の「約定日」で確かめられます。
            {hasOthers && 'この銘柄の、全部の持ち分に効きます。'}
          </p>
        </>
      )}
      {(saves === YES || before) && (
        <FromField
          field={form.field('from')}
          label={
            saves === YES
              ? 'どの月の分から記録するか（約定の日）'
              : 'どの月の分からやめるか（約定の日）'
          }
          kept={
            before && !changesPlan({ ...input, from: '' }, before)
              ? `変えない（${monthName(before.from)}の分から）`
              : undefined
          }
          value={input.from}
          months={months}
          today={today}
          onChange={(from) => {
            set({ from });
          }}
        />
      )}
      {saves === YES && !before && (
        <p className="note">
          いま入れてある数に、まだ入っていない、いちばん早い月を選びます。もう入っている月を選ぶと、2
          重になります。
        </p>
      )}
      {before && (
        <p className="aside">
          選んだ月より前の分は、前の設定のまま記録します。買われなかった月は、「資産の更新」で飛ばせます。
        </p>
      )}
      <Radios
        legend="分配金"
        value={reinvests}
        options={[
          [NO, '受け取る・出ない'],
          [YES, '再投資する'],
        ]}
        onChange={(chosen) => {
          set({ reinvests: chosen });
        }}
      />
      {reinvests === YES && (
        <>
          <fieldset className="chips chips-months">
            <legend>決算の月</legend>
            {MONTHS.map((month) => (
              <label key={month}>
                <input
                  type="checkbox"
                  name={form.field('paidMonths').name}
                  checked={paidMonths.includes(month)}
                  onChange={({ target }) => {
                    set({
                      paidMonths: target.checked
                        ? [...paidMonths, month]
                        : paidMonths.filter((each) => each !== month),
                    });
                  }}
                />
                {month}月
              </label>
            ))}
          </fieldset>
          <SelectField
            {...form.field('paidDay')}
            label="決算日"
            value={input.paidDay}
            options={DAYS}
            onChange={(paidDay) => {
              set({ paidDay });
            }}
          />
          <p className="aside">
            {hasOthers && '決算日は、この銘柄の全部の持ち分に効きます。'}
            替えると、まだ値段を待っている分も、新しい決算日で数えます。
          </p>
        </>
      )}
      {(reinvests === YES ? paidMonths.length > 0 : isReinvesting) && (
        <FromField
          field={form.field('reinvestFrom')}
          label={reinvests === YES ? 'どの決算の分から再投資するか' : 'どの決算の分からやめるか'}
          kept={
            isReinvesting && !changesReinvest({ ...input, reinvestFrom: '' }, isReinvesting)
              ? '変えない'
              : undefined
          }
          value={input.reinvestFrom}
          months={paid}
          today={today}
          onChange={(reinvestFrom) => {
            set({ reinvestFrom });
          }}
        />
      )}
      {reinvests === YES && (
        <p className="aside">
          決算日の前に持っていた口数に分配金をかけ、税を引いた額で買えた口数を足します（NISA と
          iDeCo
          は、税を引きません）。特別分配金は見分けないので、証券会社の数とずれたら、「売買を足す」の「実際の数に合わせる」で直します。
        </p>
      )}
      <p className="note">
        その日の値段が入ると、買い増しとして記録します。値段は、エージェントに「資産を更新して」と頼むか、「資産の更新」で入れます。実際の注文はしません。
      </p>
    </EntryScreen>
  );
}

/** 選ぶ欄は 320px でも切れないように、年を略す */
const shortDate = (on: CalendarDate): string =>
  `${String(Number(on.slice(5, 7)))}月${String(Number(on.slice(8)))}日`;

/** どの月の分からかを、約定の日か決算日と一緒に見せて選んでもらう */
function FromField({
  field,
  label,
  kept,
  value,
  months,
  today,
  onChange,
}: {
  field: FieldState;
  label: string;
  /** 前の設定のままにするときの文。ほかの欄を替えていれば、ない */
  kept: string | undefined;
  value: string;
  months: readonly MonthChoice[];
  today: CalendarDate;
  onChange: (month: string) => void;
}) {
  const isChosen = months.some(({ month }) => month === value);
  return (
    <SelectField
      {...field}
      label={label}
      value={kept !== undefined && !isChosen ? '' : (chosenMonth(value, months, today) ?? '')}
      options={[
        ...(kept === undefined ? [] : [['', kept] as const]),
        ...months.map(
          ({ month, on }) => [month, `${monthName(month)}の分（${shortDate(on)}）`] as const,
        ),
      ]}
      onChange={onChange}
    />
  );
}
