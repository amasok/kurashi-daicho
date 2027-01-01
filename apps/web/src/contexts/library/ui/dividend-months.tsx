import type { CalendarDate } from '@torisetsu/domain/library';
import { useMemo, useState } from 'react';
import {
  dividendYear,
  type DividendYear,
  dividendYears,
  type PaidDividend,
  yenOf,
} from '../application/dividend-year.ts';
import { benefitChoice, type DividendRow } from '../application/dividends.ts';
import { canFix } from '../application/missing.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { BenefitYen, Unpriced } from './benefits.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText } from './messages.ts';
import { type Fixing, type MissingItem, MissingList } from './missing-list.tsx';
import { dividendPath, type Navigation, productPath } from './navigation.ts';
import { SectionHead } from './sections.tsx';

const PARTS = { paid: '実績', planned: '予想', benefit: '優待' } as const;
type Part = keyof typeof PARTS;

const yenText = (yen: number): string => yen.toLocaleString('ja-JP');

/**
 * 狭い所に出す、およその円。「980」「0.3万」「1.2万」「35万」「1.2億」。数字は 3 つまで。正確な額は、必ず別に出す
 * @returns 数と、その単位
 */
export function shortYen(yen: number): readonly [value: string, unit: '' | '万' | '億'] {
  if (yen < 1000) return [String(yen), ''];
  // 四捨五入して 1000 万になるものも、億にする
  const [size, unit] = yen < 9_995_000 ? ([1e4, '万'] as const) : ([1e8, '億'] as const);
  const value = yen / size;
  return [String(Number(value.toFixed(value < 9.95 ? 1 : 0))), unit];
}

/** 暦の 1 年の、月ごとの額。実績・予想・優待を 1 本に積み、下に同じ額の表を置く。隠している間は出さない */
export function DividendMonths({
  library,
  state,
  navigation,
  writable,
  rows,
  paid,
  today,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  rows: readonly DividendRow[];
  paid: readonly PaidDividend[];
  today: CalendarDate;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const { canChoose } = benefitChoice(state);
  const stacks = canChoose && state.stacksBenefits;
  const years = useMemo(() => dividendYears(paid, today), [paid, today]);
  // しぼって、選んだ年の記録がなくなったら、今年に戻す
  const year = picked !== null && years.includes(picked) ? picked : Number(today.slice(0, 4));
  const shown = useMemo(
    () => dividendYear(rows, paid, year, today, stacks),
    [rows, paid, year, today, stacks],
  );
  // 棒の高さからも、額の比が分かる
  if (useAmountsHidden()) return null;
  const { months, total, isPlanned, isStacked } = shown;
  const parts: readonly Part[] = [
    'paid',
    ...(isPlanned ? (['planned'] as const) : []),
    ...(isStacked ? (['benefit'] as const) : []),
  ];
  return (
    <section className="section" aria-label="月ごと">
      <SectionHead title="月ごと">
        <select
          aria-label="見る年"
          className="order-choice"
          value={year}
          onChange={({ target }) => {
            setPicked(Number(target.value));
          }}
        >
          {years.map((each) => (
            <option key={each} value={each}>
              {each}年
            </option>
          ))}
        </select>
      </SectionHead>
      {canChoose &&
        (isPlanned ? (
          <label className="check-row">
            <input
              type="checkbox"
              checked={stacks}
              onChange={({ target }) => {
                library.prefer({ stacksBenefits: target.checked });
              }}
            />
            優待も積む
          </label>
        ) : (
          <p className="aside">優待は、いまの株数での目安なので、今年と来年だけに出します。</p>
        ))}
      <dl className="month-totals" aria-label={`${String(year)}年の合計`}>
        {parts.map((part) => (
          <div key={part}>
            <dt>
              <span className="month-part" data-part={part} aria-hidden="true" />
              {PARTS[part]}
            </dt>
            <dd>
              <Amount value={total[part]} />
            </dd>
          </div>
        ))}
        {parts.length > 1 && (
          <div>
            <dt>計</dt>
            <dd>
              <Amount value={total.total} />
            </dd>
          </div>
        )}
      </dl>
      {total.total > 0 && <Bars months={months} parts={parts} />}
      <div className="month-scroll">
        <table className="month-table">
          <caption>{year}年の月ごとの額（円）</caption>
          <thead>
            <tr>
              <th scope="col">月</th>
              {parts.map((part) => (
                <th key={part} scope="col">
                  {PARTS[part]}
                </th>
              ))}
              {parts.length > 1 && <th scope="col">計</th>}
            </tr>
          </thead>
          <tbody>
            {months.map(({ month, isAbout, ...sums }) => (
              <tr key={month}>
                <th scope="row">{month}月</th>
                {parts.map((part) => (
                  <td key={part} data-empty={sums[part] === 0}>
                    {part === 'paid' && isAbout && '約 '}
                    {yenText(sums[part])}
                  </td>
                ))}
                {parts.length > 1 && <td data-empty={sums.total === 0}>{yenText(sums.total)}</td>}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">合計</th>
              {parts.map((part) => (
                <td key={part}>{yenText(total[part])}</td>
              ))}
              {parts.length > 1 && <td>{yenText(total.total)}</td>}
            </tr>
          </tfoot>
        </table>
      </div>
      <Notes {...{ shown, state, writable }} Link={navigation.Link} />
      <Assumed shown={shown} navigation={navigation} />
    </section>
  );
}

/** 積んだ区切りの、いちばん低い高さと、すき間 (px)。少ない額も見えるようにする */
const LEAST = 4;
const GAP = 2;

/** 1 月から 12 月までの棒。同じ額が下の表にあるので、読み上げない */
function Bars({ months, parts }: Pick<DividendYear, 'months'> & { parts: readonly Part[] }) {
  const most = Math.max(...months.map(({ total }) => total), 1);
  return (
    <div className="month-bars" aria-hidden="true">
      {months.map(({ month, total, ...sums }) => {
        const filled = parts.filter((part) => sums[part] > 0);
        return (
          <div key={month}>
            <div className="month-bar">
              {total > 0 && <ShortYen yen={total} />}
              <div
                className="month-stack"
                data-empty={total === 0}
                style={{
                  flexBasis: `${String((total / most) * 100)}%`,
                  minHeight: `${String(Math.max(2, filled.length * (LEAST + GAP) - GAP))}px`,
                }}
              >
                {filled.map((part) => (
                  <span
                    key={part}
                    className="month-part"
                    data-part={part}
                    style={{ flexGrow: sums[part] / total }}
                  />
                ))}
              </div>
            </div>
            <small>{month}</small>
          </div>
        );
      })}
    </div>
  );
}

function ShortYen({ yen }: { yen: number }) {
  const [value, unit] = shortYen(yen);
  return (
    <span className="month-yen">
      {value}
      {unit !== '' && <span>{unit}</span>}
    </span>
  );
}

/** @param fixOf 直す画面。なければ、銘柄の画面へつなぐ */
const paidItems = (
  paid: readonly PaidDividend[],
  fixOf: (each: PaidDividend) => string | null = () => null,
): MissingItem[] =>
  paid.map((each) => {
    const { entry, on, recordId } = each;
    return {
      ...{ key: `${on} ${entry.id} ${recordId ?? ''}`, entry },
      to: fixOf(each) ?? productPath(entry.id),
      details: [recordId === undefined ? `${String(Number(on.slice(5, 7)))}月` : dateText(on)],
    };
  });

/** 額の決め方と、入れていないもの */
function Notes({
  shown,
  Link,
  ...fixing
}: Fixing & { shown: DividendYear; Link: Navigation['Link'] }) {
  const { isPlanned, isStacked, undated, unpriced, missing, computed, isShared, hasDollars } =
    shown;
  return (
    <>
      {isStacked && undated > 0 && (
        <p className="aside">
          月の決まらない優待が、ほかに <BenefitYen yen={undated} />
          あります。棒と合計には入れていません。
        </p>
      )}
      <Unpriced benefits={unpriced} {...fixing} Link={Link} />
      {computed > 0 && (
        <p className="aside">
          実績には、計算した額が約{'\u00a0'}
          <Amount value={computed} />
          入っています。手取りの記録がないので、1
          株あたりの額と、もらえる日の株数から、税引き後の目安を計算しました。
        </p>
      )}
      {isShared && (
        <p className="aside">
          手取りの記録は銘柄ごとなので、しぼった分は、もらえる日の持ち分の割合で分けた目安です。
        </p>
      )}
      <MissingList
        title="株数の分からない配当"
        unit="件"
        items={paidItems(missing.count, ({ entry, recordId }) =>
          // 手取りを入れれば、株数が分からなくても数えられる
          canFix(fixing.state, entry, fixing.writable) ? dividendPath(entry.id, recordId) : null,
        )}
        Link={Link}
      >
        もらえる日の株数が分からない配当が {missing.count.length} 件あり、実績に入れていません。
      </MissingList>
      <MissingList
        title="レートの分からない配当"
        unit="件"
        items={paidItems(missing.rate)}
        Link={Link}
      >
        入った日のレートが分からないドルの配当が {missing.rate.length}{' '}
        件あり、実績に入れていません。
      </MissingList>
      <MissingList
        title="しぼった分の分からない記録"
        unit="件"
        items={paidItems(missing.share)}
        Link={Link}
      >
        しぼった分がいくらか分からない記録が {missing.share.length} 件あり、実績に入れていません。
      </MissingList>
      {missing.past.length > 0 && (
        <p className="aside">
          この年の実績は、記録した分だけです。記録のない配当は入れていません。
        </p>
      )}
      {hasDollars && (
        <p className="aside">
          ドルの実績は、入った日 (記録がなければ、その月の終わり)
          の欧州中央銀行の参照レートから計算した値で、円にしています。
        </p>
      )}
      <p className="aside">
        {isPlanned && '予想は、税引き後の目安です。'}
        {isStacked &&
          '優待は、いまの株数での目安で、権利が決まる月に置いています。届く月ではありません。'}
      </p>
    </>
  );
}

/** 記録がなく、予定から計算したもの。どの銘柄に足せばよいか分かるようにする */
function Assumed({
  shown: { assumed, assumedYen },
  navigation,
}: { shown: DividendYear } & Pick<ScreenProps, 'navigation'>) {
  if (assumed.length === 0) return null;
  return (
    <>
      <p className="aside">
        実績には、予定の額で計算した分が約{'\u00a0'}
        <Amount value={assumedYen} />
        入っています。実際の額を入れると、置き換わります。記録がなくても出すのは、去年の分までです。
      </p>
      <details className="more-fields">
        <summary>予定の額で計算した {assumed.length} 件を見る</summary>
        <ul className="rows">
          {assumed.map((each) => (
            <li key={`${each.on} ${each.entry.id}`}>
              <navigation.Link to={productPath(each.entry.id)}>
                <div>
                  <strong>{calledName(each.entry.product)}</strong>
                  <span>{Number(each.on.slice(5, 7))}月</span>
                </div>
                <strong className="row-amount">
                  約{'\u00a0'}
                  <Amount value={yenOf(each)} />
                </strong>
              </navigation.Link>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
