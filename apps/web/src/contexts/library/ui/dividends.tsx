import {
  comingDividends,
  type DividendRecord,
  dividendTotal,
  dividendLogOf,
  isUntaxed,
  isBond,
  nextHoldOn,
  nextPaidIn,
  oneLine,
  paysDividends,
  plansDividends,
  yearlyDividend,
  dollarAmountInYen,
} from '@torisetsu/domain/library';
import { rateOn } from '@torisetsu/domain/rates';
import { useState } from 'react';
import { currencyIn, pricedUnitText } from '../application/asset-input.ts';
import { listAssets } from '../application/assets.ts';
import { holdText } from '../application/dividend-input.ts';
import { countedLots, dividendRows, hasBenefits, incomeOf } from '../application/dividends.ts';
import { isDisposed } from '../application/state.ts';
import { yieldText } from './yield-text.ts';
import { AboutYen, Amount } from './amount.tsx';
import { useRatesFor } from './rates.tsx';
import { BenefitBreakdown } from './benefits.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './entry-sections.tsx';
import { dateText, monthText, problemTextFor } from './messages.ts';
import { DIVIDEND_PLAN, dividendPath } from './navigation.ts';
import { ProblemText, useAction } from './parts.tsx';

/** すぐに見せる、入った配当の数 */
const SHOWN_RECORDS = 3;

/** 詳細の「配当」。債券なら「利子」。金には出さない */
export function Dividends(props: SectionProps & { countsBenefits: boolean }) {
  const { entry, today, disabled, navigation, countsBenefits } = props;
  const { product } = entry;
  const { asset } = product;
  const { rates, isReady } = useRatesFor([entry]);
  const currency = currencyIn(asset);
  const isGone = isDisposed(entry);
  const canEdit = !disabled && !isGone && asset !== undefined;
  const log = dividendLogOf(product);
  // 手放したものは、これからの予定を出さない
  const plans = isGone ? [] : comingDividends(product, today);
  const name = incomeOf(product);
  const canPlan = canEdit && plansDividends(product);
  const hasPlan = !isGone && (plans.length > 0 || (product.dividends ?? []).length > 0);
  const isGiven = !isGone && hasBenefits(product);
  if (!paysDividends(product) || (!canEdit && log.length === 0 && !hasPlan && !isGiven))
    return null;
  // 円の額がないように見せない
  if (!isReady) return null;
  const [row] = dividendRows(listAssets([entry], [], today, false, rates));
  const yearly =
    isGone || (isBond(asset) && plans.length === 0) ? undefined : yearlyDividend(product);
  const unit = pricedUnitText(asset);
  // 優待がなければ、どちらを選んでいても同じ数になる
  const counts = isGiven && countsBenefits;
  const counted = row ? countedLots(row, counts) : [];
  const isCounted = counted.length > 0 || (isGiven && (row?.yields.length ?? 0) > 0);
  const total = isCounted ? dividendTotal(counted) : undefined;
  const basis = isGiven ? `（${counts ? '優待も入れて' : '配当だけ'}）` : '';
  const planned = plans
    .map((dividend) => {
      const lots = row?.lots ?? [];
      const payments = lots.flatMap(({ dividend: { payments } }) =>
        payments.filter((payment) => payment.dividend.id === dividend.id),
      );
      const net = payments.reduce((all, each) => all + each.net, 0);
      return {
        dividend,
        month: nextPaidIn(dividend, log, today),
        ...{ isHeld: payments.length > 0, net },
        isFree: lots.every(({ lot }) => isUntaxed(asset, lot)),
      };
    })
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  /** その日のレートで円にする。その日のレートがなければ、ほかの日のもので埋めない */
  const receivedYen = ({ received, on }: DividendRecord) =>
    currency === 'usd' && received !== undefined
      ? dollarAmountInYen(received, rateOn(rates, on)?.sen)
      : undefined;
  const recordRow = (record: DividendRecord) => (
    <HistoryRow
      key={record.id}
      to={canEdit ? dividendPath(entry.id, record.id) : null}
      Link={navigation.Link}
      title={`${dateText(record.on)} 入った`}
      details={[
        <>
          {unit} <Amount value={record.amount} currency={currency} />
          {'\u3000'}実際の額
        </>,
      ]}
      amount={
        record.received !== undefined && (
          <>
            <Amount value={record.received} currency={currency} />
            <span>手取り</span>
            <ReceivedYen value={receivedYen(record)} />
          </>
        )
      }
    />
  );
  return (
    <section className="section" aria-label={name}>
      <SectionHead title={name}>
        {canEdit && (
          <navigation.Link to={dividendPath(entry.id)} className="section-action">
            {isBond(asset) ? '入った利子を足す' : '配当を足す'}
          </navigation.Link>
        )}
      </SectionHead>
      {(total !== undefined || yearly !== undefined || asset?.payoutRatio !== undefined) &&
        !isGone && (
          <dl className="figures">
            {total && (
              <>
                <div>
                  <dt>買った額での利回り{basis}</dt>
                  <dd>
                    <strong>{yieldText(total.onCost)}</strong>
                  </dd>
                </div>
                <div>
                  <dt>いまの値段での利回り{basis}</dt>
                  <dd>
                    <strong>{yieldText(total.onValue)}</strong>
                  </dd>
                </div>
              </>
            )}
            {yearly !== undefined && (
              <div>
                <dt>
                  1 年の{name}（{unit}）
                </dt>
                <dd>
                  <strong>
                    <Amount value={yearly} currency={currency} />
                  </strong>
                </dd>
              </div>
            )}
            {asset?.payoutRatio !== undefined && (
              <div>
                <dt>配当性向（利益のうち、配当に回す割合）</dt>
                <dd>
                  <strong>{asset.payoutRatio}%</strong>
                </dd>
              </div>
            )}
          </dl>
        )}
      {total && <Excluded total={total} />}
      {row && total && isGiven && <BenefitBreakdown row={row} counts={counts} />}
      {!isGone && plansDividends(product) && <HighDividend {...props} canEdit={canEdit} />}
      {(planned.length > 0 || log.length > 0) && (
        <ul className="rows">
          {planned.map(({ dividend, month, isHeld, isFree, net }) => {
            const { id, amount, holdUntil } = dividend;
            return (
              <HistoryRow
                key={id}
                to={canPlan ? dividendPath(entry.id, DIVIDEND_PLAN) : null}
                Link={navigation.Link}
                title={`${monthText(month)}ごろ 入る予定`}
                details={[
                  <>
                    {unit} <Amount value={amount} currency={currency} />
                  </>,
                  ...(nextHoldOn(dividend, today) && holdUntil !== undefined
                    ? [`${oneLine(holdText(holdUntil))}まで持っていると、もらえます（目安）`]
                    : []),
                ]}
                amount={
                  isHeld && (
                    <>
                      {currency === 'usd' ? <AboutYen value={net} /> : <Amount value={net} />}
                      <span>{isFree ? '税なし' : '税引き後の目安'}</span>
                    </>
                  )
                }
              />
            );
          })}
          {log.slice(0, SHOWN_RECORDS).map(recordRow)}
        </ul>
      )}
      {log.length > SHOWN_RECORDS && (
        <details className="more-fields">
          <summary>
            前に入った{name} {log.length - SHOWN_RECORDS} 件を見る
          </summary>
          <ul className="rows">{log.slice(SHOWN_RECORDS).map(recordRow)}</ul>
        </details>
      )}
      {planned.length === 0 && log.length === 0 && (
        <p className="aside">
          {isBond(asset)
            ? 'これから入る利子は、ありません。'
            : `${unit}あたりの額と入る月を入れると、1 年の配当と利回りが出ます。`}
        </p>
      )}
    </section>
  );
}

const ReceivedYen = ({ value }: { value: number | undefined }) =>
  value !== undefined && (
    <span>
      <AboutYen value={value} />
    </span>
  );

/** 利回りに入れていない持ち分の数 */
export function Excluded({
  total: { uncosted, unvalued, onCost, onValue },
}: {
  total: Record<'uncosted' | 'unvalued', number> & Record<'onCost' | 'onValue', number | undefined>;
}) {
  const texts = [
    uncosted > 0 &&
      (onCost === undefined
        ? '買値を入れると、買った額での利回りが出ます。'
        : `買値の分からない持ち分が ${String(uncosted)} つあり、買った額での利回りに入れていません。`),
    unvalued > 0 &&
      (onValue === undefined
        ? '値段を入れると、いまの値段での利回りが出ます。'
        : `値段の分からない持ち分が ${String(unvalued)} つあり、いまの値段での利回りに入れていません。`),
  ].filter((text) => text !== false);
  return texts.map((text) => (
    <p key={text} className="aside">
      {text}
    </p>
  ));
}

/** 計算に入れていない銘柄の数 */
export const Unplanned = ({ count, counts }: { count: number; counts: boolean }) =>
  count > 0 && (
    <p className="aside">
      {counts ? '配当の予定も、円に直せる優待もない' : '配当の予定のない'}銘柄が {count}{' '}
      つあり、計算に入れていません。
    </p>
  );

function HighDividend({ library, entry, canEdit }: SectionProps & { canEdit: boolean }) {
  const [busy, problem, run] = useAction();
  const { id, product } = entry;
  const isHigh = product.asset?.highDividend === true;
  /** 保存している間も、押したとおりに見せる */
  const [wanted, setWanted] = useState<boolean | null>(null);
  if (!canEdit) return isHigh ? <p className="aside">高配当の銘柄として数えています。</p> : null;
  return (
    <>
      <label className="check-row">
        <input
          type="checkbox"
          checked={wanted ?? isHigh}
          aria-disabled={busy}
          onChange={() => {
            if (busy) return;
            setWanted(!isHigh);
            run(async () => {
              try {
                return await library.entries.setHighDividend(id, !isHigh);
              } finally {
                setWanted(null);
              }
            });
          }}
        />
        高配当の銘柄として数える
      </label>
      <ProblemText problem={problem} text={problemTextFor(product)} />
    </>
  );
}
