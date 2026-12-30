import {
  type CalendarDate,
  fillRounds,
  heldLot,
  oneLine,
  type Product,
  isKnownFormat,
  type Round,
  roundTradeId,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { holdingText, pricedUnitText } from '../application/asset-input.ts';
import {
  type AskedDate,
  askedDates,
  type AskedFields,
  monthName,
  type PersonBlock,
  toDatedPrice,
  toMovedDate,
} from '../application/plan-input.ts';
import type { ProductEntry, WriteProblem } from '../application/state.ts';
import { Amount, useCountText } from './amount.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import { Confirm } from './confirm.tsx';
import { AmountField, DateField, EntryScreen, useEntryForm } from './fields.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';

/** 積立か再投資の、1 日分の値段を入れる。日付を直すか、その月を飛ばすこともできる */
export function AskedScreen({ on, ...props }: ScreenOf & { on: string }) {
  const { product } = props.entry ?? {};
  const found = product && askedDates(product, props.today).find((asked) => asked.on === on);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={product && !found ? 'この日の値段は、もう要りません' : null}
    >
      {({ key, seen, ...form }) => seen && <AskedForm key={key} {...form} seen={seen} />}
    </AssetScreen>
  );
}

const ownerOf = (product: ProductEntry['product'], { lotId }: Round): string => {
  const lot = product.lots?.find(({ id }) => id === lotId);
  const place = lot?.account === undefined ? '' : `（${oneLine(lot.account)}）`;
  return `${lot?.holder === undefined ? '持ち分' : `${oneLine(lot.holder)}の分`}${place}`;
};

function AskedForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<AskedDate>) {
  const { asset } = product;
  const { on, rounds, needsDistribution, isStopped, blocked } = seen;
  const [input, setInput] = useState<AskedFields>({ price: '', distribution: '' });
  const answer = toDatedPrice(input, seen);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: {
      price: '値段は、「25000」か「25000.5」のように、小数 4 桁までの数字で入れてください。',
      distribution:
        '分配金は、値段より小さい、小数 4 桁までの数字で入れてください。出なかったときは 0 です。',
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (typeof answer === 'string' ? answer : null),
    save: () =>
      saveBy(async () =>
        finish(
          typeof answer === 'string'
            ? 'invalid'
            : await library.entries.fillRounds(id, seen, answer, today),
        ),
      ),
  });
  const set = (name: keyof AskedFields) => ({
    ...form.field(name),
    value: input[name],
    onChange: (entered: string) => {
      setInput((all) => ({ ...all, [name]: entered }));
    },
  });
  // 新しい形の記録は、保存できない
  const filled =
    typeof answer !== 'string' && isKnownFormat(product)
      ? fillRounds(product, [answer], today, product.editedAt)
      : undefined;
  const after = filled && 'product' in filled ? filled.product : undefined;
  return (
    <EntryScreen
      title="この日の値段を入れる"
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        <details className="more-fields">
          <summary>日付が違う・買われなかった</summary>
          <div className="stack">
            <MoveForm
              {...{ writable, product, seen, saveBy }}
              save={async (moved) =>
                finish(await library.entries.moveRounds(id, seen, moved, today))
              }
            />
            {rounds.map((round) => (
              <Confirm
                key={`${round.kind} ${round.lotId} ${round.month}`}
                label={`${ownerOf(product, round)}の、${monthName(round.month)}の${ROUND_NAMES[round.kind]}を飛ばす`}
                question="買われなかったことにします。この月の値段は、もう頼みません。後で足すときは、「売買を足す」で記録します。"
                answer="飛ばす"
                disabled={!writable}
                action={() =>
                  saveBy(async () =>
                    finish(await library.entries.skipRound(id, seen, round, today)),
                  )
                }
              />
            ))}
          </div>
        </details>
      }
    >
      {isMoved && <Moved />}
      <p className="current-price">
        <strong>{calledName(product)}</strong>
        <span className="aside">
          {dateText(on)}
          {needsDistribution ? '（決算日）' : 'に約定'}
        </span>
      </p>
      {isStopped && (
        <p className="note">
          次の営業日の値段を何度も頼みましたが、見つかりませんでした。証券会社の画面で、買われた日を確かめてください。
        </p>
      )}
      {blocked.map((block) => (
        <p key={block} className="note">
          {BLOCK_TEXTS[block]}
        </p>
      ))}
      <AmountField
        {...set('price')}
        label={`この日の値段（${pricedUnitText(asset)}、円）`}
        inputMode="decimal"
        required
      />
      {needsDistribution && (
        <AmountField
          {...set('distribution')}
          label={`分配金（${pricedUnitText(asset)}、税を引く前、円）`}
          inputMode="decimal"
          required
          hint="出なかったときは 0 を入れます。"
        />
      )}
      <ul className="rows">
        {rounds.map((round) => (
          <li key={`${round.kind} ${round.lotId} ${round.month}`}>
            <RoundRow {...{ product, after, round }} />
          </li>
        ))}
      </ul>
      {filled && 'problem' in filled && (
        <p className="note trade-preview">{problemTextFor(product)(filled.problem)}</p>
      )}
      <p className="aside">いちばん新しい値段と、値段のグラフは変わりません。</p>
    </EntryScreen>
  );
}

const BLOCK_TEXTS: Record<PersonBlock, string> = {
  'earlier-stopped':
    '再投資の口数は、その前の分で決まります。「資産の更新」で、「要確認」の付いた前の日を先に決めてください。',
  'unknown-held':
    'この日に持っていた口数が分からないので、再投資の分は計算できません。「売買を足す」で足してから、下の「飛ばす」を押してください。',
  'in-folded':
    'この日のあたりの売買は、もう合計にまとめてあるので、間に足せない分があります。「売買を足す」の「実際の数に合わせる」で数を直してから、下の「飛ばす」を押してください。',
};
const ROUND_NAMES: Record<Round['kind'], string> = { plan: '積立', reinvest: '再投資' };

/** 「はるとの分 積立 50,000円」と、買える口数 */
function RoundRow({
  product,
  after,
  round,
}: {
  product: ProductEntry['product'];
  after: Product | undefined;
  round: Round;
}) {
  const countText = useCountText();
  const bought = after?.trades?.find(({ id }) => id === roundTradeId(round));
  const lot = after?.lots?.find(({ id }) => id === round.lotId);
  return (
    <div>
      <strong>{ownerOf(product, round)}</strong>
      <span>
        {monthName(round.month)}の{ROUND_NAMES[round.kind]}
        {round.amount !== undefined && (
          <>
            {'\u3000'}
            <Amount value={round.amount} />
          </>
        )}
      </span>
      {after && lot && bought && (
        <span className="trade-preview">
          {countText(holdingText(product.asset, bought))}を足して、
          {countText(holdingText(product.asset, heldLot(after, lot)))}
        </span>
      )}
    </div>
  );
}

function MoveForm({
  writable,
  product,
  seen,
  saveBy,
  save,
}: Pick<FormOf<AskedDate>, 'writable' | 'seen' | 'saveBy'> & {
  product: ProductEntry['product'];
  save: (on: CalendarDate) => Promise<WriteProblem | null>;
}) {
  const [text, setText] = useState<string>(seen.on);
  const moved = toMovedDate(text, product, seen);
  const form = useEntryForm({
    mistakes: {
      moved:
        '買われた日を、いまと違う、設定の月から 2 か月後までの日付で入れてください。持ち分の「買った日」より前にはできません。',
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (moved ? null : 'moved'),
    save: () => saveBy(async () => (moved ? save(moved) : 'invalid')),
  });
  return (
    <form {...form.form} className="stack-tight">
      <DateField
        {...form.field('moved')}
        label="買われた日"
        required
        value={text}
        onChange={setText}
        hint="替えると、その日の値段を頼み直します。"
      />
      {form.problems}
      <button
        type="submit"
        className="button"
        aria-busy={form.busy}
        aria-disabled={form.busy || !writable}
      >
        日付を替える
      </button>
    </form>
  );
}
