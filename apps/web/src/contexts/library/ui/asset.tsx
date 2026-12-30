import {
  type Asset,
  type Assumed,
  type AssumedBy,
  type AssetTotal,
  assetTotal,
  bondOf,
  type CalendarDate,
  dateInJapan,
  dollarTotal,
  dueRounds,
  hasRounds,
  type HeldLot,
  heldLot,
  heldLots,
  INITIAL_MATURITY_NOTICE,
  daysBetween,
  isAtPar,
  isBond,
  isDollar,
  isEmptied,
  isGold,
  isTradeKind,
  isUnsorted,
  FOREIGN_TYPES,
  ASSET_TYPE_NAMES,
  canChangeType,
  type ForeignType,
  enteredQuotes,
  latestQuote,
  stockSplitsOf,
  type Lot,
  lotFigures,
  nextRound,
  oneBarOf,
  oneLine,
  priceDecimals,
  type Quote,
  quotesOf,
  rateGaps,
  type Round,
  runningPlanOf,
  shownPrice,
  SPLIT_ORIGIN,
  totalWeight,
  type TradeRow,
  tradeRows,
  withAssumedRates,
  wrappersFor,
  assetPriceOf,
} from '@torisetsu/domain/library';
import { type Currency, latestRate } from '@torisetsu/domain/rates';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import {
  MISMATCHED,
  currencyIn,
  goldPurchases,
  gramsText,
  holdingText,
  monthsOf,
  priceTitle,
  splittableLots,
  typeName,
  weightText,
} from '../application/asset-input.ts';
import { estimatedIn, estimatesIn, faceOf } from '../application/assets.ts';
import { monthName } from '../application/plan-input.ts';
import { rateText as yearlyRateText, usdRateText } from '../application/price.ts';
import { rateGuide } from '../application/rate-input.ts';
import { isDisposed, type ProductEntry } from '../application/state.ts';
import { canEditTrade, type TradeMark, tradeMarks, tradeName } from '../application/trade-input.ts';
import { AboutYen, Amount, Dollars, UnitPrice, useAmountsHidden, useCountText } from './amount.tsx';
import type { AssetChartProps } from './asset-chart.tsx';
import { wrapperText } from './asset-fields.tsx';
import { Benefits } from './benefits.tsx';
import { Dividends } from './dividends.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './entry-sections.tsx';
import { dateText, daysLeftText, noticeDayText, problemTextFor } from './messages.ts';
import {
  bondRatePath,
  lotPath,
  newTradePath,
  planPath,
  profilePath,
  quotePath,
  splitPath,
  stockSplitPath,
  tradePath,
} from './navigation.ts';
import { ratioText, splitName } from '../application/stock-split-input.ts';
import { StockSplits } from './stock-split.tsx';
import { ProblemText, useAction } from './parts.tsx';
import { RateNote, useRatesFor } from './rates.tsx';

const SPACE = '\u3000';

/** 種類と、株ならコード・セクター・地域、金なら純度 */
export function assetLine(asset: Asset | undefined): string {
  if (!asset) return '';
  const { code, sector, region, purity } = asset;
  return [
    typeName(asset),
    ...(isGold(asset)
      ? [purity && `純度 ${purity}`]
      : isAtPar(asset)
        ? ['個人向け国債']
        : [code, !isBond(asset) && sector, region]),
  ]
    .flatMap((text) => (text ? [oneLine(text)] : []))
    .join(SPACE);
}

export const profileName = (asset: Asset | undefined): string =>
  asset?.type.startsWith('stock') ? '会社のこと' : 'この資産のこと';

export const rateText = (rate: number): string =>
  `${(rate * 100).toLocaleString('ja-JP', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })}%`;

/** 評価額と、買った額との差の帯。どちらも、分からなければ 0 円とみなさない */
export function AssetFigures({
  total: { value, cost, gain },
  label,
  className = '',
  blank = '値段がまだです',
  children,
}: {
  total: AssetTotal;
  /** 評価額を出せないとき */
  blank?: string;
  label: string;
  className?: string;
  children?: ReactNode;
}) {
  const hidden = useAmountsHidden();
  return (
    <dl className={`totals ${className}`}>
      <div>
        <dt>{label}</dt>
        <dd>{value === undefined ? blank : <Amount value={value} />}</dd>
      </div>
      {gain ? (
        <div>
          <dt>買った額との差</dt>
          <dd>
            <Amount value={gain.amount} isSigned />
            {/* 割合からも、額が分かる */}
            {gain.rate !== undefined && !hidden && <span>{rateText(gain.rate)}</span>}
          </dd>
        </div>
      ) : (
        // 評価額と別の持ち分の額を並べると、大きな損に見える
        value === undefined &&
        cost !== undefined && (
          <div>
            <dt>買った額</dt>
            <dd>
              <Amount value={cost} />
            </dd>
          </div>
        )
      )}
      {children}
    </dl>
  );
}

/** 1 つのドル建ての銘柄の帯。ドルを大きく出し、円を添える。差は、為替の分も入る円のものも並べる */
function DollarFigures({
  total: { value, cost, gain },
  yen,
  isEstimate,
  blank,
}: {
  /** 円の買った額に、いまのレートで補った分が入っている */
  isEstimate: boolean;
  /** セント */
  total: AssetTotal;
  yen: AssetTotal;
  blank: string;
}) {
  const hidden = useAmountsHidden();
  return (
    <dl className="totals asset-totals">
      <div>
        <dt>いまの評価額</dt>
        <dd>
          {value === undefined ? blank : <Dollars cents={value} />}
          {yen.value !== undefined && (
            <span>
              <AboutYen value={yen.value} />
            </span>
          )}
        </dd>
      </div>
      {gain ? (
        <div>
          <dt>買った額との差</dt>
          <dd>
            <Dollars cents={gain.amount} isSigned />
            {gain.rate !== undefined && !hidden && <span>{rateText(gain.rate)}</span>}
            {yen.gain && (
              <span>
                円では <Amount value={yen.gain.amount} isSigned />
                {yen.gain.rate !== undefined && !hidden && `（${rateText(yen.gain.rate)}）`}
              </span>
            )}
          </dd>
        </div>
      ) : (
        value === undefined &&
        cost !== undefined && (
          <div>
            <dt>買った額</dt>
            <dd>
              <Dollars cents={cost} />
              {yen.cost !== undefined && (
                <span>
                  {isEstimate ? '円では 約' : '買った日のレートで'} <Amount value={yen.cost} />
                </span>
              )}
            </dd>
          </div>
        )
      )}
    </dl>
  );
}

/** 1 つの資産の評価額と差。計算に入れていない持ち分があれば、数を添える */
export function AssetTotals({ entry, today }: Pick<SectionProps, 'entry' | 'today'>) {
  const { product } = entry;
  const { rates, isReady } = useRatesFor([entry]);
  const counted = withAssumedRates(product, rateGuide(rates, today));
  const lots = heldLots(counted.product);
  if (lots.length === 0 || isDisposed(entry)) return null;
  if (lots.every(isEmptied)) return <p className="note">いまは、1 つも持っていません。</p>;
  const price = assetPriceOf(product, today);
  const face = isAtPar(product.asset) ? undefined : faceOf(product);
  const isUsd = isDollar(product.asset);
  // 読み終わる前に、円がないように見せない
  if (!isReady) return null;
  const usdSen = latestRate(rates, today)?.sen;
  const figures = lots.map((lot) => lotFigures(product, lot, price, usdSen));
  const yen = assetTotal(figures);
  const total = isUsd ? dollarTotal(figures) : yen;
  const { value, cost, gain, unvalued, uncosted } = total;
  const estimated = estimatesIn(estimatedIn(counted, lots, figures), yen);
  return (
    <>
      {isUsd ? (
        <DollarFigures
          {...{ total, yen }}
          isEstimate={estimated > 0}
          blank={price === undefined ? '値段がまだです' : MISMATCHED}
        />
      ) : (
        <AssetFigures
          total={total}
          label="いまの評価額"
          className="asset-totals"
          {...(price !== undefined && { blank: MISMATCHED })}
        >
          {face !== undefined && (
            <div>
              <dt>額面（満期に返ってくる額）</dt>
              <dd>
                <Amount value={face} />
              </dd>
            </div>
          )}
        </AssetFigures>
      )}
      {value === undefined && price === undefined ? (
        <p className="aside">{priceTitle(product.asset)}を入れると、評価額が出ます。</p>
      ) : (
        unvalued > 0 && (
          <p className="aside">
            数を確かめられない持ち分が {unvalued} つあり、評価額に入れていません。
          </p>
        )
      )}
      {uncosted > 0 && cost !== undefined && (
        <p className="aside">
          買値のない持ち分が {uncosted} つあり、{gain ? '差' : '買った額'}に入れていません。
        </p>
      )}
      {estimated > 0 && (
        <p className="aside">
          買った日のレートが分からない持ち分が {estimated} つあり、
          {yen.gain ? '円での差' : '円での買った額'}は、いまのレートで計算した目安です。
        </p>
      )}
      {yen.unrated > 0 && (
        <p className="aside">
          {yen.gain
            ? `買った日のレートが分からない持ち分が ${String(yen.unrated)} つあり、円での差に入れていません。`
            : '買った日のレートを入れると、円での差が出ます。下の「持ち分」から入れられます。'}
        </p>
      )}
    </>
  );
}

/** 前に「海外株・ETF」で入れたものが、どちらかを選んでもらう。1 度選べば、もう出さない */
export function SortForeign(props: SectionProps & { onDone: (text: string) => void }) {
  const { library, entry, onDone } = props;
  const { product } = entry;
  const [busy, problem, run] = useAction();
  if (!isUnsorted(product.asset) || !canChange(props)) return null;
  const types = FOREIGN_TYPES.filter((type) => canChangeType(product, type));
  const choose = (type: ForeignType) => {
    run(async () => {
      const found = await library.entries.sortForeign(entry.id, type);
      if (!found) onDone(`種類を「${ASSET_TYPE_NAMES[type]}」にしました。`);
      return found;
    });
  };
  return (
    <section className="note stack" aria-label="海外株か ETF か">
      <p>
        <strong>海外株ですか、ETF ですか</strong>
        <br />
        「海外株・ETF」を、2 つの種類に分けました。選ばなくても、今までどおり使えます。
        {!types.includes('etf') && '株主優待が入っているので、ETF にはできません。'}
      </p>
      <div className="deadline-actions">
        {types.map((type) => (
          <button
            key={type}
            type="button"
            className="button"
            aria-disabled={busy}
            onClick={() => {
              choose(type);
            }}
          >
            {ASSET_TYPE_NAMES[type]}
          </button>
        ))}
      </div>
      <ProblemText problem={problem} text={problemTextFor(product)} />
    </section>
  );
}

/** 持ち分と、債券の利率と満期と、配当と、株主優待と、金を手に入れた流れと、値段と、会社のこと */
export function AssetSections({
  countsBenefits,
  ...props
}: SectionProps & { countsBenefits: boolean }) {
  const { product } = props.entry;
  const hasBars = isGold(product.asset);
  const { rates, isReady } = useRatesFor([props.entry]);
  return (
    <>
      {isDollar(product.asset) && isReady && (
        <RateNote rate={latestRate(rates, props.today)} today={props.today}>
          {/* 円での差と、入った配当の円 */}
          差と、入った配当の円は、分かるものは、その日のレートで計算しています。
        </RateNote>
      )}
      <Lots {...props} usdSen={latestRate(rates, props.today)?.sen} {...{ rates, isReady }} />
      <StockSplits {...props} canEdit={canChange(props)} />
      <BondFacts {...props} />
      <Dividends {...props} countsBenefits={countsBenefits} />
      <Benefits {...props} />
      {hasBars && <GoldHistory {...props} />}
      {/* 個人向け国債は額面のままなので、値段を入れない */}
      {!isAtPar(props.entry.product.asset) && <Quotes {...props} />}
      <Profile {...props} />
    </>
  );
}

export const canChange = ({ entry, disabled }: Pick<SectionProps, 'entry' | 'disabled'>): boolean =>
  !disabled && !isDisposed(entry);

/** 記録にないレートを補った、計算に使う銘柄 */
type CountedAsset = Assumed<ProductEntry['product']>;

/** 見出しと、読み上げで使う名前 */
const lotName = ({ holder }: Pick<HeldLot, 'holder'>): string =>
  holder === undefined ? '持ち分' : `${oneLine(holder)}の分`;

function Lots(
  props: SectionProps & {
    usdSen: number | undefined;
  } & ReturnType<typeof useRatesFor>,
) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const { asset } = product;
  const counted = withAssumedRates(product, rateGuide(props.rates, today));
  // 売り切ったものは、最後に置く
  const lots = heldLots(counted.product).sort(
    (a, b) => Number(isEmptied(a)) - Number(isEmptied(b)),
  );
  const canEdit = canChange(props);
  const title = isGold(asset) ? '持っている分' : '持ち分';
  const hidden = useAmountsHidden();
  // 手放したものは、いまの値段で計算しない
  const price = isDisposed(entry) ? undefined : assetPriceOf(product, today);
  if (lots.length === 0 && !canEdit) return null;
  // 記録の全部を調べるので、持ち分ごとには計算しない
  const due = dueRounds(product, today);
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link to={lotPath(entry.id)} className="section-action">
            持ち分を足す
          </navigation.Link>
        )}
      </SectionHead>
      {lots.map((lot, index) => {
        const card = { entry, lot, price, usdSen: props.usdSen, assumed: counted.by };
        const { account } = lot;
        const name = `${lotName(lot)}（${[account && oneLine(account), hidden ? `${String(index + 1)} つ目` : holdingText(asset, lot)].filter(Boolean).join('、')}）`;
        return (
          <div key={lot.id} className="payment asset-lot">
            {isGold(asset) ? <GoldCard {...card} /> : <LotCard {...card} />}
            {canEdit && (
              <navigation.Link
                to={lotPath(entry.id, lot.id)}
                className="section-action"
                aria-label={`${name}を直す`}
              >
                直す
              </navigation.Link>
            )}
            {isDollar(asset) && props.isReady && !isDisposed(entry) && (
              <RateNotice {...{ entry, counted, lot, name, navigation, canEdit }} />
            )}
            {lot.quantity === undefined && lot.isTraded && (
              <p className="note">
                売買の記録と、持っている数が合わないので、合計に入れていません。
                {canEdit && '「売買を足す」の「実際の数に合わせる」で直せます。'}
              </p>
            )}
            {!isDisposed(entry) && (
              <LotPlan product={product} lot={lot.start} today={today} due={due} />
            )}
            {canEdit && hasRounds(product) && (
              <div className="lot-actions">
                <navigation.Link
                  to={planPath(entry.id, lot.id)}
                  className="button button-small"
                  aria-label={`${name}の、積立・再投資`}
                >
                  積立・再投資
                </navigation.Link>
              </div>
            )}
            <Trades {...props} {...{ counted, lot, name, canEdit }} />
          </div>
        );
      })}
      {lots.length === 0 && (
        <p className="aside">だれが・どこで・いくつ持っているかを、いくつでも入れられます。</p>
      )}
    </section>
  );
}

/** 円の差に使ったレートが、人の入れたものでないことを伝え、入れる所へつなぐ */
function RateNotice({
  entry: { id },
  counted,
  lot,
  name,
  navigation,
  canEdit,
}: Pick<SectionProps, 'entry' | 'navigation'> & {
  counted: CountedAsset;
  lot: HeldLot;
  name: string;
  canEdit: boolean;
}) {
  if (isEmptied(lot) || lot.unitCost === undefined) return null;
  const gaps = rateGaps(counted, lot.start);
  // 人に入れてほしいのは、その日のレートでは補えなかった所
  const gap = gaps.find(({ by }) => by !== 'day') ?? gaps[0];
  if (!gap || (gap.by === undefined && !canEdit)) return null;
  const { at, by } = gap;
  const to =
    at === 'lot'
      ? lotPath(id, lot.id)
      : at === 'adjust'
        ? newTradePath(id, lot.id)
        : tradePath(id, at.tradeId);
  return (
    <p className="aside lot-notice">
      {at === 'adjust' && by !== 'day' && 'まとめた古い売買に、レートの分からないものがあります。'}
      {by === undefined
        ? at !== 'adjust' && '買った日のレートを入れると、円の差が出ます。'
        : by === 'day'
          ? '円の差は、買った日のレートを自動で使っています。'
          : '買った日のレートが分からないので、円の差は、いまのレートで計算した目安です。'}
      {canEdit && (
        <navigation.Link to={to} className="section-action" aria-label={`${name}のレートを入れる`}>
          {at === 'adjust' ? '「実際の数に合わせる」で入れる' : 'レートを入れる'}
        </navigation.Link>
      )}
    </p>
  );
}

const maturityText = (days: number): string =>
  days === 0 ? '今日が満期です' : `満期${days < 0 ? 'から' : 'まで'} ${daysLeftText(days)}`;

/** 債券の利率と、利子の入る月と、満期 */
function BondFacts(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { asset } = entry.product;
  const bond = bondOf(asset);
  if (!bond) return null;
  const { rate, months, maturesOn, floating, notice = INITIAL_MATURITY_NOTICE } = bond;
  const canEdit = canChange(props) && floating === true && months.length > 0;
  return (
    <section className="section" aria-label="利率と満期">
      <SectionHead title="利率と満期">
        {canEdit && (
          <navigation.Link to={bondRatePath(entry.id)} className="section-action">
            利率を確かめる
          </navigation.Link>
        )}
      </SectionHead>
      <dl className="figures">
        <div>
          <dt>年の利率（{floating ? '変動金利' : '固定金利'}）</dt>
          <dd>
            <strong>{yearlyRateText(rate)}%</strong>
          </dd>
        </div>
        <div>
          <dt>利子の入る月</dt>
          <dd>
            <strong>{months.length > 0 ? monthsOf(months) : 'なし'}</strong>
          </dd>
        </div>
        <div>
          <dt>満期</dt>
          <dd>
            <strong>{dateText(maturesOn)}</strong>
          </dd>
        </div>
      </dl>
      {!isDisposed(entry) && (
        <p className="aside">
          {maturityText(daysBetween(today, maturesOn))}。
          {notice.length > 0
            ? `お知らせ：${notice.map(noticeDayText).join('、')}`
            : '満期は、お知らせしません'}
        </p>
      )}
      {floating && asset?.rateCheckedAt !== undefined && (
        <p className="aside">
          利率は、{dateText(dateInJapan(asset.rateCheckedAt))}に確かめたもの。
        </p>
      )}
    </section>
  );
}

/** 積立と再投資の設定と、次の日。値段を待っている日があれば、その数も */
function LotPlan({
  product,
  lot,
  today,
  due,
}: {
  product: ProductEntry['product'];
  lot: Lot;
  today: CalendarDate;
  /** この記録の、値段を待っている回の全部 */
  due: readonly Round[];
}) {
  if (!hasRounds(product)) return null;
  const plan = runningPlanOf(product, lot, today);
  const [saving, paying] = (['plan', 'reinvest'] as const).map((kind) =>
    nextRound(product, lot, kind, today),
  );
  const waiting = due.filter(({ lotId }) => lotId === lot.id);
  if (!plan && !saving && !paying && waiting.length === 0) return null;
  return (
    <div className="lot-plan">
      {plan && (
        <p>
          <span className="whole">積立 毎月 {plan.day} 日に</span>{' '}
          <span className="whole">
            <Amount value={plan.amount} />
          </span>
          {plan.until !== undefined && (
            <span className="whole">（{monthName(plan.until)}の分まで）</span>
          )}
        </p>
      )}
      {saving && <p className="aside">次の約定は {dateText(saving.on)}</p>}
      {paying && <p className="aside">分配金は再投資。次の決算日は {dateText(paying.on)}</p>}
      {waiting.length > 0 && (
        <p className="aside">
          値段を待っている分が {waiting.length} つあります。「資産の更新」で入れられます。
        </p>
      )}
    </div>
  );
}

/**
 * 1 つの持ち分の売買。新しい順に、その後の数と平均の買値を添え、最後に、はじめに入れた分を置く。売買がまだなくても、
 * 残せることが分かるように出す
 */
function Trades({
  entry: { id, product },
  counted,
  navigation,
  lot,
  name,
  canEdit,
}: Pick<SectionProps, 'entry' | 'navigation'> & {
  counted: CountedAsset;
  lot: HeldLot;
  name: string;
  canEdit: boolean;
}) {
  const { start } = lot;
  const rows = tradeRows(counted.product, start);
  return (
    <div className="lot-trades">
      <div className="lot-trades-head">
        <h4>売買の記録</h4>
        {canEdit && (
          <navigation.Link
            to={newTradePath(id, lot.id)}
            className="button button-small"
            aria-label={`${name}の売買を足す`}
          >
            売買を足す
          </navigation.Link>
        )}
      </div>
      <details className="more-fields">
        <summary>
          {rows.length + 1} 件<span className="visually-hidden">（{name}の売買の記録）</span>を見る
        </summary>
        <ul className="rows">
          {rows.map((row) => {
            const { item } = row;
            const shown = 'trade' in item ? item.trade : 'split' in item ? item.split : item.sum;
            return (
              <HistoryRow
                key={shown.id}
                to={
                  canEdit && 'trade' in item && canEditTrade(product, item.trade)
                    ? tradePath(id, item.trade.id)
                    : canEdit && 'split' in item
                      ? stockSplitPath(id, item.split.id)
                      : null
                }
                Link={navigation.Link}
                title={tradeTitle(row, product.asset)}
                details={[
                  <TradeDetails
                    key="details"
                    row={row}
                    asset={product.asset}
                    assumed={counted.by}
                  />,
                ]}
                amount={
                  row.dollarGain !== undefined ? (
                    <>
                      差 <Dollars cents={row.dollarGain} isSigned />
                      {row.gain !== undefined && (
                        <span>
                          円では <Amount value={row.gain} isSigned />
                        </span>
                      )}
                    </>
                  ) : (
                    row.gain !== undefined && (
                      <>
                        差 <Amount value={row.gain} isSigned />
                      </>
                    )
                  )
                }
              />
            );
          })}
          <HistoryRow
            to={canEdit ? lotPath(id, lot.id) : null}
            Link={navigation.Link}
            title={startTitle(start)}
            details={[
              <StartDetails
                key="details"
                {...{ start, asset: product.asset }}
                by={counted.by.get(start)}
              />,
            ]}
          />
        </ul>
        {rows.length > 0 && (
          <p className="aside">
            差は、売った額と、平均の買値との差です。手数料と税は入れない目安です。
          </p>
        )}
      </details>
    </div>
  );
}

const startTitle = ({ boughtOn, split }: Lot): string =>
  split
    ? `${dateText(split.on)}に精錬分割で受け取った`
    : boughtOn === undefined
      ? 'はじめの分（日付なし）'
      : `${dateText(boughtOn)}に買った`;

/** はじめに入れた数と買値。直すと、その後の数と平均も変わる */
function StartDetails({
  start: { quantity, weight, cost, usdSen, split },
  asset,
  by,
}: {
  start: Lot;
  asset: Asset | undefined;
  by: AssumedBy | undefined;
}) {
  const countText = useCountText();
  return (
    <>
      <span className="whole">
        {countText(holdingText(asset, { quantity, ...(weight !== undefined && { weight }) }))}
      </span>
      {/* 分割したものの買値は、分割する前の重さのもの */}
      {cost !== undefined && !split && (
        <span className="whole">
          {SPACE}
          <UnitPrice asset={asset} price={cost} />
          {isDollar(asset) && usdSen !== undefined && rateAside(usdSen, by)}
        </span>
      )}
      <br />
      はじめに入れた分
    </>
  );
}

function tradeTitle({ item }: TradeRow, asset: Asset | undefined): string {
  if ('split' in item) {
    const { split } = item;
    return `${dateText(split.on)}に${splitName(asset, split)} ${ratioText(split)}`;
  }
  if (!('trade' in item)) {
    const { from, to, kind, count } = item.sum;
    const days = from === to ? dateText(from) : `${dateText(from)}から${dateText(to)}`;
    return `${days}に ${String(count)} 回${kind === 'sell' ? '売った' : '買った'}`;
  }
  const { on, kind, from } = item.trade;
  if (from === SPLIT_ORIGIN) return `${dateText(on)}に精錬分割`;
  if (kind === 'buy' && (from === 'plan' || from === 'reinvest')) {
    return `${dateText(on)}に${tradeName({ kind, from })}`;
  }
  const done = { buy: 'に買った', sell: 'に売った', adjust: 'の数に合わせた' };
  return `${dateText(on)}${isTradeKind(kind) ? done[kind] : `：${oneLine(kind)}`}`;
}

/** 記録にあるレートと、補ったレートを見分けられるようにする */
const rateAside = (sen: number, by: AssumedBy | undefined): string =>
  `（1 ドル ${usdRateText(sen)}円${by === undefined ? '' : by === 'day' ? '、自動' : '、いまのレート'}）`;

/** 「50 株 × 2,000円」と、その後 */
function TradeDetails({
  row,
  asset,
  assumed,
}: {
  row: TradeRow;
  asset: Asset | undefined;
  assumed: CountedAsset['by'];
}) {
  const countText = useCountText();
  const { item, quantity, average, isPast } = row;
  const weight = 'split' in item ? undefined : ('trade' in item ? item.trade : item.sum).weight;
  const text = (count: number | undefined) =>
    countText(holdingText(asset, { quantity: count, ...(weight !== undefined && { weight }) }));
  const price = 'trade' in item ? (item.trade.price ?? item.trade.cost) : undefined;
  const usdSen = 'trade' in item && isDollar(asset) ? item.trade.usdSen : undefined;
  return (
    <>
      {!('split' in item) && (
        <span className="whole">
          {text('trade' in item ? item.trade.quantity : Number(item.sum.quantity) / 10_000)}
        </span>
      )}
      {price !== undefined && (
        <span className="whole">
          {SPACE}
          {'trade' in item && item.trade.kind === 'adjust' && '平均 '}
          <UnitPrice asset={asset} price={price} />
          {usdSen !== undefined && 'trade' in item && rateAside(usdSen, assumed.get(item.trade))}
        </span>
      )}
      {!('split' in item) && <br />}
      {isPast ? (
        '後で数を合わせたので、計算に使いません'
      ) : (
        <>
          <span className="whole">→ {text(quantity)}</span>
          {average !== undefined && quantity !== 0 && (
            <span className="whole">
              {SPACE}平均 <UnitPrice asset={asset} price={average} />
            </span>
          )}
        </>
      )}
    </>
  );
}

interface CardProps {
  readonly entry: ProductEntry;
  readonly lot: HeldLot;
  readonly price: number | undefined;
  /** いまの 1 ドルの銭。ドル建てだけに使う */
  readonly usdSen: number | undefined;
  readonly assumed: CountedAsset['by'];
}

function LotCard({ entry: { product }, lot, price, usdSen, assumed }: CardProps) {
  const { asset } = product;
  const countText = useCountText();
  const { value: yen, cost: yenCost, dollars } = lotFigures(product, lot, price, usdSen);
  const { value, cost } = dollars ?? { value: yen, cost: yenCost };
  const { account, wrapper, boughtOn } = lot;
  // 「ほか」から替えたものには、暗号資産では使わない区分が残っていることがある
  const kept = wrappersFor(asset).length > 0 ? wrapper : undefined;
  const place = [account && oneLine(account), kept && wrapperText(kept)]
    .filter(Boolean)
    .join(SPACE);
  const isEmpty = isEmptied(lot);
  const rateBy = assumed.get(lot.start);
  const differenceOf = (now: number | undefined, paid: number | undefined) =>
    now !== undefined && paid !== undefined && !isEmpty ? now - paid : undefined;
  const gain = differenceOf(value, cost);
  const yenGain = dollars && differenceOf(yen, yenCost);
  const amountOf = (amount: number, isSigned = false) =>
    dollars ? (
      <Dollars cents={amount} isSigned={isSigned} />
    ) : (
      <Amount {...{ value: amount, isSigned }} />
    );
  return (
    <>
      <div className="deadline-head">
        <h3>{lotName(lot)}</h3>
        {value !== undefined && !isEmpty && (
          <strong className="asset-value">{amountOf(value)}</strong>
        )}
      </div>
      {(place !== '' || gain !== undefined) && (
        <p className="asset-line">
          <span>{place}</span>
          {gain !== undefined && (
            <span className="whole">
              <span className="visually-hidden">買った額との差 </span>
              {amountOf(gain, true)}
            </span>
          )}
        </p>
      )}
      {dollars && yen !== undefined && !isEmpty && (
        <p className="asset-line">
          <span className="whole">
            <AboutYen value={yen} />
          </span>
          {yenGain !== undefined && (
            <span className="whole">
              円での差 <Amount value={yenGain} isSigned />
            </span>
          )}
        </p>
      )}
      <p className="aside">
        <span className="whole">{countText(holdingText(asset, lot))}</span>
        {lot.average !== undefined && !isEmpty && (
          <>
            {SPACE}
            <span className="whole">
              {lot.isTraded && '平均の'}買値 <UnitPrice asset={asset} price={lot.average} />
            </span>
          </>
        )}
        {boughtOn !== undefined && (
          <>
            {SPACE}
            <span className="whole">{dateText(boughtOn)}に買った</span>
          </>
        )}
        {dollars && !lot.isTraded && lot.start.usdSen !== undefined && rateBy !== 'now' && (
          <>
            {SPACE}
            <span className="whole">
              買った日は 1 ドル {usdRateText(lot.start.usdSen)}円{rateBy && '（自動）'}
            </span>
          </>
        )}
      </p>
    </>
  );
}

function GoldCard({ entry: { product }, lot, price }: CardProps) {
  const { asset } = product;
  const { holder, account, quantity, weight, split } = lot;
  const one = lotFigures(product, oneBarOf(lot), price);
  const countText = useCountText();
  const count = quantity ?? 0;
  const each = count > 1 ? '1 本の' : '';
  return (
    <>
      <div className="deadline-head">
        <h3>{countText(holdingText(asset, lot))}</h3>
        {weight !== undefined && count > 1 && Number.isInteger(count) && (
          <strong>合わせて {countText(gramsText(totalWeight(weight, count)))}</strong>
        )}
      </div>
      {(holder ?? account) !== undefined && (
        <p className="asset-line">
          <span>
            {[
              holder !== undefined && `${oneLine(holder)}のもの`,
              account !== undefined && `保管場所：${oneLine(account)}`,
            ]
              .filter(Boolean)
              .join(SPACE)}
          </span>
        </p>
      )}
      {split && <p className="aside">精錬分割で受け取ったもの</p>}
      {count > 0 && (one.value ?? one.cost) !== undefined && (
        <dl className="figures">
          {one.value !== undefined && (
            <div>
              <dt>{each}評価額</dt>
              <dd>
                <strong>
                  <Amount value={one.value} />
                </strong>
              </dd>
            </div>
          )}
          {one.cost !== undefined && (
            <div>
              <dt>
                {each}買った額{lot.isTraded && !split && '（平均）'}
                {split && '（分割前の買値から）'}
              </dt>
              <dd>
                <strong>
                  <Amount value={one.cost} />
                </strong>
              </dd>
            </div>
          )}
        </dl>
      )}
    </>
  );
}

/** 金を、いつ・どこで買い、いつ精錬分割したか */
function GoldHistory(props: SectionProps) {
  const { entry, navigation } = props;
  const { product } = entry;
  const { asset, lots = [] } = product;
  const canEdit = canChange(props);
  const hidden = useAmountsHidden();
  const countText = useCountText();
  const purchases = goldPurchases(product);
  const splits = lots
    .flatMap((lot) => (lot.split ? [{ lot, split: lot.split }] : []))
    .sort((a, b) => a.split.on.localeCompare(b.split.on));
  const canSplit = canEdit && splittableLots(product).length > 0;
  if (purchases.length === 0 && splits.length === 0 && !canSplit) return null;
  const to = (id: string, tradeId?: string) =>
    canEdit ? (tradeId === undefined ? lotPath(entry.id, id) : tradePath(entry.id, tradeId)) : null;
  return (
    <section className="section" aria-label="手に入れた流れ">
      <SectionHead title="手に入れた流れ">
        {canSplit && (
          <navigation.Link to={splitPath(entry.id)} className="section-action">
            精錬分割を足す
          </navigation.Link>
        )}
      </SectionHead>
      <ul className="rows">
        {purchases.map(({ lotId, tradeId, lot }) => {
          const { cost } = lotFigures(
            product,
            heldLot({ ...(asset && { asset }) }, lot),
            undefined,
          );
          return (
            <HistoryRow
              key={`bought ${tradeId ?? lotId}`}
              to={to(lotId, tradeId)}
              Link={navigation.Link}
              title={
                hidden
                  ? '金を買った'
                  : `${lot.weight === undefined ? '金' : weightText(lot.weight)} を ${String(lot.quantity)} 本買った`
              }
              details={[
                ...(lot.boughtOn === undefined ? [] : [dateText(lot.boughtOn)]),
                ...(lot.shop === undefined ? [] : [oneLine(lot.shop)]),
                ...(lot.cost === undefined
                  ? []
                  : [
                      <>
                        1 g <Amount value={lot.cost} />
                      </>,
                    ]),
              ]}
              amount={cost !== undefined && <Amount value={cost} />}
            />
          );
        })}
        {splits.map(({ lot, split }) => {
          const { weight, quantity } = lot;
          const { into = quantity, fee, shop } = split;
          return (
            <HistoryRow
              key={`split ${lot.id}`}
              to={to(lot.id)}
              Link={navigation.Link}
              title={
                hidden
                  ? '精錬分割'
                  : `${holdingText(asset, { ...(weight !== undefined && { weight }), quantity: into })}に分割`
              }
              details={[
                dateText(split.on),
                ...(shop === undefined ? [] : [oneLine(shop)]),
                ...(weight === undefined
                  ? []
                  : [
                      `${countText(gramsText(totalWeight(split.weight, split.quantity)))} → ${countText(gramsText(totalWeight(weight, into)))}`,
                    ]),
              ]}
              amount={
                fee !== undefined && (
                  <>
                    手数料 <Amount value={fee} />
                  </>
                )
              }
            />
          );
        })}
      </ul>
      {splits.length > 0 && (
        <p className="aside">
          買った日と買値は、分割前のものを引き継ぎます。手数料は買った額に入れず、別に残します。
        </p>
      )}
    </section>
  );
}

function Quotes(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const { asset } = product;
  const quotes = enteredQuotes(product);
  const canEdit = canChange(props);
  const latest = latestQuote(product, today);
  if (quotes.length === 0 && !canEdit) return null;
  const title = priceTitle(asset);
  const records = [...quotes].sort((a, b) => b.on.localeCompare(a.on));
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link to={quotePath(entry.id)} className="section-action">
            値段を入れる
          </navigation.Link>
        )}
      </SectionHead>
      {latest ? (
        <p className="asset-price">
          <strong>
            <UnitPrice asset={asset} price={latest.price} />
          </strong>
          <span>
            {isGold(asset) && '買取価格、'}
            {dateText(latest.on)}
          </span>
        </p>
      ) : (
        <p className="aside">値段は、まだありません。</p>
      )}
      <Chart
        title={title}
        quotes={quotesOf(product, today).map((quote) => ({
          ...quote,
          price: shownPrice(asset, quote.price),
        }))}
        marks={tradeMarks(product)}
        currency={currencyIn(asset)}
        digits={priceDecimals(asset)}
      />
      {isGold(asset) && (
        <p className="aside">売るときの値段で計算します。店で買うときの値段とは違います。</p>
      )}
      {stockSplitsOf(product).some(({ done }) => done) && quotes.length > 1 && (
        <p className="aside">
          グラフは、分割や併合の前の値段も、いまの数に合わせて直しています。下の記録は、入れたときのままです。
        </p>
      )}
      {records.length > 0 && (
        <details className="more-fields">
          <summary>値段の記録 {records.length} 件を見る</summary>
          <ul className="rows">
            {records.map((quote) => (
              <HistoryRow
                key={quote.on}
                to={canEdit ? quotePath(entry.id, quote.on) : null}
                Link={navigation.Link}
                title={dateText(quote.on)}
                amount={<UnitPrice asset={asset} price={quote.price} />}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** 1 度読めたら、覚えておく */
let loaded: ComponentType<AssetChartProps> | null = null;

/** 値段の折れ線。使うときに読み込む。読めなくても、同じ値段が下の記録で見られる。隠している間は、形からも額が分かるので出さない */
function Chart(props: {
  title: string;
  quotes: readonly Quote[];
  marks: readonly TradeMark[];
  currency: Currency;
  digits: number;
}) {
  const hidden = useAmountsHidden();
  const [Loaded, setLoaded] = useState(() => loaded);
  const isShown = props.quotes.length > 1 && !hidden;
  useEffect(() => {
    if (Loaded || !isShown) return;
    let isWaiting = true;
    import('./asset-chart.tsx').then(
      ({ AssetChart }) => {
        loaded = AssetChart;
        if (isWaiting) setLoaded(() => AssetChart);
      },
      () => undefined,
    );
    return () => {
      isWaiting = false;
    };
  }, [Loaded, isShown]);
  return Loaded && isShown ? <Loaded {...props} /> : null;
}

function Profile(props: SectionProps) {
  const { entry, navigation } = props;
  const { asset } = entry.product;
  const canEdit = canChange(props) && asset !== undefined;
  const profile = asset?.profile;
  if (!profile && (!canEdit || isGold(asset))) return null;
  const title = profileName(asset);
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link
            to={profilePath(entry.id)}
            className="section-action"
            aria-label={`${title}を${profile ? '直す' : '書く'}`}
          >
            {profile ? '直す' : '書く'}
          </navigation.Link>
        )}
      </SectionHead>
      {profile ? (
        <>
          <p className="note written">{profile.text}</p>
          <p className="aside">{dateText(profile.on)}に書いたもの。</p>
        </>
      ) : (
        <p className="aside">何をしているか、次の決算はいつかなどを残せます。</p>
      )}
    </section>
  );
}
