import {
  careId,
  type DividendRecord,
  heldLots,
  interestOf,
  interestPerPar,
  isBond,
  isMmf,
  isMonth,
  oneLine,
  paysDividends,
  plansDividends,
  type Product,
  setDividends,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { currencyIn, pricedUnitText } from '../application/asset-input.ts';
import { heldText, isInDollars, listAssets } from '../application/assets.ts';
import {
  planFields,
  type RecordFields,
  recordFields,
  roundChoices,
  type RoundFields,
  type SeenDividends,
  seenDividends,
  toDividendRecord,
  toPlan,
  withRound,
  withRounds,
} from '../application/dividend-input.ts';
import { dividendRows, incomeOf } from '../application/dividends.ts';
import type { ProductEntry, WriteProblem } from '../application/state.ts';
import { Amount, Dollars, useCountText } from './amount.tsx';
import { currencyName } from './asset-fields.tsx';
import { useRatesFor } from './rates.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryScreen,
  Radios,
  SelectField,
  TextField,
  useEntryForm,
} from './fields.tsx';
import { calledName, problemTextFor } from './messages.ts';
import { DIVIDEND_PLAN } from './navigation.ts';
import { NoticeNote } from './notice.tsx';

/** 税の決まり。額を出す画面に、いつも添える */
const TAX_NOTE =
  '税引き後は目安です。NISA と iDeCo は国内の税を引かず、ほかの口座は 20.315% を引いています。地域が「米国」の株と ETF は、どの口座でも先に 10% を引いています。ほかの国の税は引いていません。';

export const taxNote = (hasBonds: boolean): string =>
  `${TAX_NOTE}${hasBonds ? '債券の利子は、どこの国のものでも 20.315% だけを引いています。' : ''}`;

type Which = 'plan' | 'record';

/**
 * 配当を足すか、直す
 * @param recordId null なら足す。`DIVIDEND_PLAN` なら 1 年分の予定を直す
 */
export function DividendScreen({
  recordId,
  ...props
}: ScreenOf & {
  recordId: string | null;
}) {
  const product = props.entry?.product;
  const [chosen, setWhich] = useState<Which | null>(null);
  // 予定がもうあれば、足すのは入った額のことが多い。保存して予定ができても替わらないように、はじめに決めておく
  const isPlanned = product === undefined || plansDividends(product);
  const which = chosen ?? (!isPlanned || (product?.dividends ?? []).length > 0 ? 'record' : 'plan');
  if (product && chosen === null) setWhich(which);
  const shown: Which = recordId === null ? which : recordId === DIVIDEND_PLAN ? 'plan' : 'record';
  const record = product?.dividendLog?.find(({ id }) => id === recordId);
  const missing =
    product && !(product.asset && paysDividends(product))
      ? '配当は、株・ETF・投資信託・MMF に入れられます'
      : shown === 'plan' && !isPlanned
        ? isMmf(product.asset)
          ? '分配金の見込みは、残高と利回りから計算します。「編集」で直せます'
          : '債券の利子の予定は、利率と利子の入る月から計算します。「編集」で直せます'
        : recordId !== null && shown === 'record' && !record
          ? `この${incomeOf(product ?? {})}の記録は見つかりません`
          : null;
  const choice = recordId === null && isPlanned && (
    <Radios
      legend="どちらを入れる？"
      value={which}
      options={[
        ['plan', 'これからの予定'],
        ['record', '実際に入った額'],
      ]}
      onChange={setWhich}
    />
  );
  return shown === 'plan' ? (
    <AssetScreen {...props} key="plan" found={seenDividends(product ?? {})} missing={missing}>
      {({ key, ...form }) => <PlanForm key={key} {...form} choice={choice} />}
    </AssetScreen>
  ) : (
    <AssetScreen {...props} key="record" holds="any" found={record} missing={missing}>
      {({ key, ...form }) => <RecordForm key={key} {...form} choice={choice} />}
    </AssetScreen>
  );
}

const amountHelp = (asset: Product['asset']): string =>
  `「45」か「45.5」のように、小数 4 桁までの、0 より大きい${currencyIn(asset) === 'usd' ? 'ドルの' : ''}数字で入れてください。`;

function Held({ entry: { product } }: { entry: ProductEntry }) {
  const { asset } = product;
  const lots = heldLots(product);
  const countText = useCountText();
  return (
    <p className="aside">
      {calledName(product)}
      {lots.length > 0 && `\u3000${countText(heldText(asset, lots))}`}
    </p>
  );
}

function PlanForm({
  library,
  writable,
  entry,
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
  choice,
}: FormOf<SeenDividends> & { choice: React.ReactNode }) {
  const { id, product, vaultId } = entry;
  const [input, setInput] = useState(() => planFields(seen));
  const { rounds } = input;
  const plan = toPlan(input, seen, product.asset);
  const { rates } = useRatesFor([entry]);
  const unit = pricedUnitText(product.asset);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: {
      ...Object.fromEntries(
        rounds.flatMap((_, index) => [
          [`${String(index)} amount`, `${unit}あたりの額は、${amountHelp(product.asset)}`],
          [
            `${String(index)} holdUntil`,
            'いつまで持つかは、「3月29日」のように入れるか、空にしてください。',
          ],
          [`${String(index)} month`, '入るころの月を選んでください。'],
        ]),
      ),
      payoutRatio: '配当性向は、「35」のように % の数字で入れるか、空にしてください。',
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (typeof plan === 'string' ? plan : null),
    save: () =>
      saveBy(async () =>
        typeof plan === 'string'
          ? 'invalid'
          : finish(await library.entries.setDividends(id, seen, plan)),
      ),
  });
  const setRounds = (next: readonly RoundFields[]) => {
    setInput((all) => ({ ...all, rounds: next }));
  };
  const hasPlan = (seen.dividends ?? []).length > 0;
  const planned = typeof plan === 'string' ? null : setDividends(product as Product, plan, 0);
  const [row] =
    planned && typeof planned !== 'string'
      ? dividendRows(listAssets([{ ...entry, product: planned }], [], today, false, rates))
      : [];
  return (
    <EntryScreen
      title={choice ? '配当を足す' : '配当の予定'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        hasPlan && (
          <Confirm
            label="配当の予定をすべて消す"
            question="この銘柄の、これからの配当の予定をすべて消しますか。元に戻せません。入った配当の記録は残ります。"
            answer="消す"
            disabled={!writable}
            action={() =>
              saveBy(async () =>
                finish(
                  await library.entries.setDividends(id, seen, {
                    dividends: [],
                    payoutRatio: seen.payoutRatio,
                  }),
                ),
              )
            }
          />
        )
      }
    >
      {isMoved && <Moved />}
      <Held entry={entry} />
      {choice}
      <Radios
        legend="1 年に何回"
        value={String(rounds.length)}
        options={roundChoices(rounds.length).map(
          (count) => [String(count), count === 12 ? '毎月' : `${String(count)} 回`] as const,
        )}
        onChange={(count) => {
          setRounds(withRounds(rounds, Number(count)));
        }}
      />
      {rounds.map((round, index) => (
        <Round
          // 途中の回を消しても、ほかの欄は番号で同じになる
          key={round.id ?? index}
          {...{ round, index, unit }}
          currency={currencyName(product.asset)}
          field={(name) => form.field(`${String(index)} ${name}`)}
          onChange={(part) => {
            setRounds(withRound(rounds, index, part));
          }}
          onRemove={
            rounds.length > 1
              ? () => {
                  setRounds(rounds.filter((_, at) => at !== index));
                }
              : null
          }
        />
      ))}
      <div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={input.notifies}
            onChange={() => {
              setInput((all) => ({ ...all, notifies: !all.notifies }));
            }}
          />
          いつまで持つかを、7 日前に知らせる
        </label>
        <p className="aside">
          「期限」の画面にも出ます。休みの日や決算の変更は見ていないので、目安です。
        </p>
        <NoticeNote vaultId={vaultId} />
      </div>
      <TextField
        {...form.field('payoutRatio')}
        label="配当性向（%、なくてもよい）"
        inputMode="decimal"
        value={input.payoutRatio}
        hint="利益のうち、配当に回す割合です。"
        onChange={(payoutRatio) => {
          setInput((all) => ({ ...all, payoutRatio }));
        }}
      />
      <div className="note">
        {row && row.lots.length > 0 && (
          <p>
            1 年で{' '}
            {row.dollars !== undefined && (
              <>
                税引き前 <Dollars cents={row.dollars} />
                、約{' '}
              </>
            )}
            <Amount value={row.total.net} />
            （税引き後の目安）
          </p>
        )}
        <p>{TAX_NOTE}</p>
      </div>
    </EntryScreen>
  );
}

function Round({
  round,
  index,
  unit,
  currency,
  field,
  onChange,
  onRemove,
}: {
  round: RoundFields;
  index: number;
  unit: string;
  currency: string;
  field: (name: string) => ReturnType<ReturnType<typeof useEntryForm>['field']>;
  onChange: (part: Partial<Omit<RoundFields, 'id'>>) => void;
  onRemove: (() => void) | null;
}) {
  const { amount, holdUntil, month } = round;
  const months = Array.from({ length: 12 }, (_, at) => String(at + 1));
  return (
    <fieldset className="warranty">
      <legend>{index + 1} 回目</legend>
      <AmountField
        {...field('amount')}
        label={`${unit}あたり（${currency}、税を引く前）`}
        inputMode="decimal"
        required
        value={amount}
        onChange={(entered) => {
          onChange({ amount: entered });
        }}
      />
      <div className="field-pair">
        <TextField
          {...field('holdUntil')}
          label="いつまで持つ"
          placeholder="例：3月29日"
          value={holdUntil}
          onChange={(entered) => {
            onChange({ holdUntil: entered });
          }}
        />
        <SelectField
          {...field('month')}
          label="入るころ"
          value={month}
          options={[
            ['', '選ぶ'],
            ...months.map((each) => [each, `${each}月`] as const),
            // 範囲を外れた値は、触るまで残す
            ...(month === '' || isMonth(Number(month)) ? [] : [[month, oneLine(month)] as const]),
          ]}
          onChange={(entered) => {
            onChange({ month: entered });
          }}
        />
      </div>
      {onRemove && (
        <button
          type="button"
          className="button button-small"
          aria-label={`${String(index + 1)} 回目をなくす`}
          onClick={onRemove}
        >
          この回をなくす
        </button>
      )}
    </fieldset>
  );
}

function RecordForm({
  library,
  writable,
  entry,
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
  choice,
}: FormOf<DividendRecord | undefined> & { choice: React.ReactNode }) {
  const { id, product } = entry;
  const [recordId] = useState(() => seen?.id ?? careId(crypto.randomUUID()));
  const interest = interestOf(product.asset);
  const [input, setInput] = useState(() => ({
    ...recordFields(seen, today),
    // いまの利率での 1 回分。保存した後は、利率が変わっても変えない
    ...(!seen && interest && { amount: String(interestPerPar(interest)) }),
  }));
  const name = incomeOf(product);
  const unit = pricedUnitText(product.asset);
  /** 口数を持たないので、合計で入れる */
  const isTotal = isMmf(product.asset);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const read = () => toDividendRecord(recordId, input, product.asset, today, seen);
  const form = useEntryForm({
    mistakes: {
      on: '入った日を、今日までの日付で入れてください。',
      amount: `${isTotal ? name : `${unit}あたりの額`}は、${amountHelp(product.asset)}`,
      received: isInDollars(entry)
        ? '手取りの合計は、「58.73」のようにドルの数字で入れるか、空にしてください。'
        : '手取りの合計は、「58733」のように数字だけで入れるか、空にしてください。',
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const record = read();
      return typeof record === 'string' ? record : null;
    },
    save: () =>
      saveBy(async () => {
        const record = read();
        if (typeof record === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editDividendRecord(id, seen, record)
            : await library.entries.addDividendRecord(id, record),
        );
      }),
  });
  const set = (name: keyof RecordFields) => ({
    ...form.field(name),
    value: input[name],
    onChange: (entered: string) => {
      setInput((all) => ({ ...all, [name]: entered }));
    },
  });
  return (
    <EntryScreen
      title={seen ? `入った${name}` : isBond(product.asset) ? '入った利子を足す' : `${name}を足す`}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この記録を消す"
            question={`この入った${name}の記録を消しますか。元に戻せません。`}
            answer="消す"
            disabled={!writable}
            action={() =>
              saveBy(async () => finish(await library.entries.removeDividendRecord(id, seen)))
            }
          />
        )
      }
    >
      {isMoved && <Moved />}
      <Held entry={entry} />
      {choice}
      <DateField
        {...set('on')}
        label="入った日"
        required
        max={seen && seen.on > today ? seen.on : today}
      />
      <AmountField
        {...set('amount')}
        label={`${isTotal ? name : `${unit}あたり`}（${currencyName(product.asset)}、税を引く前）`}
        inputMode="decimal"
        required
        hint={
          !seen && interest ? 'いまの利率での 1 回分を入れてあります。違えば直します。' : undefined
        }
      />
      <AmountField
        {...set('received')}
        label={`手取りの合計（${currencyName(product.asset)}、なくてもよい）`}
        inputMode={isInDollars(entry) ? 'decimal' : 'numeric'}
        hint={
          isTotal
            ? '税を引いた後の、受け取ったか、再投資された額です。'
            : 'みんなの分を合わせた、実際に受け取った額です。'
        }
      />
    </EntryScreen>
  );
}
