import {
  type BenefitRow,
  dividendTotal,
  type DividendTotal,
  isEmptied,
  takesBenefits,
} from '@torisetsu/domain/library';
import { listAssets } from '../application/assets.ts';
import { benefitName, benefitTexts, benefitMonths } from '../application/benefit-input.ts';
import {
  countedLots,
  type DividendRow,
  dividendRows,
  type UnpricedBenefit,
} from '../application/dividends.ts';
import { canFix } from '../application/missing.ts';
import { isDisposed } from '../application/state.ts';
import { Amount, useAmountsHidden, useCountText } from './amount.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './sections.tsx';
import { Filter } from './filters.tsx';
import { HIDDEN_AMOUNT, priceText } from './messages.ts';
import { type Fixing, MissingList } from './missing-list.tsx';
import { benefitPath, type Navigation, productPath } from './navigation.ts';
import { useRatesFor } from './rates.tsx';
import { yieldText } from './yield-text.ts';

/** 利回りの数のそばに、いつも添える。優待の記録がなければ、分ける意味がないので添えない */
export const basisText = (counts: boolean, income = '配当'): string =>
  counts ? '優待も入れた数' : `${income}だけの数`;

/** 利回りに優待を入れるか。「だれの分」と同じく、端末ごとに覚える */
export function BenefitSwitch({
  library,
  counts,
  income,
}: Pick<SectionProps, 'library'> & { counts: boolean; income: string }) {
  return (
    <Filter
      label="利回りに入れるもの"
      options={[
        ['both', '優待を入れる'],
        ['dividends', `${income}だけ`],
      ]}
      chosen={counts ? 'both' : 'dividends'}
      onChoose={(chosen) => {
        library.prefer({ countsBenefits: chosen === 'both' });
      }}
    />
  );
}

const unpricedText = (count: number): string =>
  `円に直せない優待が ${String(count)} つあり、入れていません。額か、使う前提を入れると入ります。`;

/** 円に直せず、入れていない優待。もらえるものだけなので、持っている数の見当が付く。隠している間は、並べない */
export function Unpriced({
  benefits,
  Link,
  ...fixing
}: Fixing & { benefits: readonly UnpricedBenefit[]; Link: Navigation['Link'] }) {
  const hidden = useAmountsHidden();
  const text = unpricedText(benefits.length);
  if (hidden) return benefits.length > 0 && <p className="aside">{text}</p>;
  return (
    <MissingList
      title="円に直せない優待"
      items={benefits.map(({ entry, benefit }) => ({
        ...{ key: `${entry.id} ${benefit.id}`, entry, details: [benefitName(benefit)] },
        to: canFix(fixing.state, entry, fixing.writable)
          ? benefitPath(entry.id, benefit.id)
          : productPath(entry.id),
      }))}
      Link={Link}
    >
      {text}
    </MissingList>
  );
}

/** 株主優待の 1 年分。配当とは混ぜずに見せる */
export const BenefitYen = ({ yen }: { yen: number }) => (
  <>
    約{'\u00a0'}
    <Amount value={yen} />分
  </>
);

/** 詳細で、選んでいないほうの利回りと、優待の分を並べる */
export function BenefitBreakdown({ row, counts }: { row: DividendRow; counts: boolean }) {
  const { yen } = row.benefits;
  const hidden = useAmountsHidden();
  const other: DividendTotal = dividendTotal(countedLots(row, !counts));
  const hasOther = other.onCost !== undefined || other.onValue !== undefined;
  return (
    <>
      <p className="aside">
        {counts ? '上は、優待も入れた利回りです。' : '上は、配当だけの利回りです。'}
        {hasOther &&
          `${counts ? '配当だけだと' : '優待も入れると'}、買った額で ${yieldText(other.onCost)}、いまの値段で ${yieldText(other.onValue)}。`}
      </p>
      {yen > 0 && !hidden && (
        <p className="aside">
          優待は、1 年で <BenefitYen yen={yen} />
          。入力した額と、使う前提の額で計算した目安です。
        </p>
      )}
      {!hidden && row.benefits.unpriced > 0 && (
        <p className="aside">{unpricedText(row.benefits.unpriced)}</p>
      )}
    </>
  );
}

/** 詳細の「株主優待」。株だけに出す */
export function Benefits(props: SectionProps) {
  const { entry, today, disabled, navigation } = props;
  const { product } = entry;
  const hidden = useAmountsHidden();
  const countText = useCountText();
  const { rates } = useRatesFor([entry]);
  const benefits = product.benefits ?? [];
  const isGone = isDisposed(entry);
  const canEdit = !disabled && !isGone;
  if (!takesBenefits(product) || (!canEdit && benefits.length === 0)) return null;
  const [asset] = listAssets([entry], [], today, false, rates).rows;
  const [row] = isGone ? [] : dividendRows(listAssets([entry], [], today, false, rates));
  const isHeld = asset?.lots.some((lot) => !isEmptied(lot)) === true;
  return (
    <section className="section" aria-label="株主優待">
      <SectionHead title="株主優待">
        {canEdit && (
          <navigation.Link to={benefitPath(entry.id)} className="section-action">
            優待を足す
          </navigation.Link>
        )}
      </SectionHead>
      {benefits.length > 0 ? (
        <ul className="rows">
          {benefits.map((benefit) => {
            const found = row?.benefits.rows.find((each) => each.benefit.id === benefit.id);
            return (
              <HistoryRow
                key={benefit.id}
                to={canEdit ? benefitPath(entry.id, benefit.id) : null}
                Link={navigation.Link}
                title={benefitName(benefit)}
                details={[
                  ...(benefit.months.length > 0
                    ? [`${benefitMonths(benefit.months)}に権利が決まる`]
                    : []),
                  ...benefitTexts(
                    benefit,
                    product.asset,
                    hidden ? () => HIDDEN_AMOUNT : priceText,
                    countText,
                  ),
                  ...(benefit.note === undefined ? [] : [benefit.note]),
                ]}
                amount={found && isHeld && <State row={found} />}
              />
            );
          })}
        </ul>
      ) : (
        <p className="aside">
          優待券や割引を入れると、優待も入れた利回りが出ます。額は、自分で決めて入れます。
        </p>
      )}
    </section>
  );
}

/** 1 つの優待の、いまの持ち分での 1 年分 */
function State({ row: { state, yen = 0, holders, benefit } }: { row: BenefitRow }) {
  const hidden = useAmountsHidden();
  if (state === 'unused') return <span>使わない</span>;
  // 株数が足りるかどうかから、持っている数の見当が付くので、隠すときは、どれも同じに見せる
  if (state === 'unpriced' && !hidden) return <span>円に直せません</span>;
  if (state === 'short' && !hidden) return <span>株数が足りません</span>;
  return (
    <>
      <BenefitYen yen={yen} />
      <span>
        1 年分
        {!hidden && benefit.kind === 'amount' && holders > 1 && `（${String(holders)} 人）`}
      </span>
    </>
  );
}
