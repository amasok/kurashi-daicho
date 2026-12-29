import {
  type CalendarDate,
  type Fill,
  fillsOf,
  fuelEconomy,
  type FuelInterval,
  fuelIntervals,
  fuelPriceRise,
  type FuelYear,
  fuelYearsOf,
  hasCarLog,
  literPrice,
  oneLine,
} from '@torisetsu/domain/library';
import { type ReactNode, useState } from 'react';
import { distanceText } from '../application/care-input.ts';
import { economyNeed, latestLiterPrice } from '../application/fuel-input.ts';
import { isDisposed } from '../application/state.ts';
import { literText } from '../application/vehicle-input.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { Done, HistoryRow, SectionHead, type SectionProps, usePanel } from './entry-sections.tsx';
import { FillPanel } from './fuel-form.tsx';
import { dateText, roundedUnitPrice } from './messages.ts';
import { carLogPath, fillPath } from './navigation.ts';
import { Icon } from './pictures.tsx';

const NEEDS = {
  'one-more': 'あと 1 回、満タンの記録に走行距離を入れると、燃費が出ます。',
  'two-more': 'あと 2 回、満タンの記録に走行距離を入れると、燃費が出ます。',
  mismatch:
    '満タンの記録の走行距離が、ほかの記録とつじつまが合わないので、燃費を出せません。打ちまちがいがあれば、直してください。',
} as const;

/** 車の給油。燃費と値段と、「給油した」と、これまでの記録 */
export function Fuel(props: SectionProps) {
  const { library, entry, today, disabled, viewOnly } = props;
  const { product } = entry;
  const [done, setDone] = useState<string | null>(null);
  const [card, panel, setPanel] = usePanel<'fill'>();
  const isEmpty = fillsOf(product).length === 0 && fuelYearsOf(product).length === 0;
  const canAdd = !viewOnly && !isDisposed(entry);
  if (isEmpty && !canAdd) return null;
  return (
    <section className="section" aria-label="給油">
      <SectionHead title="給油" />
      <Done text={done} />
      {isEmpty ? (
        <p className="aside">記録すると、燃費と、1 L の値段の動きが分かります。</p>
      ) : (
        <Figures {...props} canAdd={canAdd} />
      )}
      {canAdd && (
        <div ref={card}>
          {panel === null ? (
            <button
              type="button"
              data-panel="fill"
              className="button button-main button-small"
              aria-disabled={disabled}
              onClick={() => {
                if (disabled) return;
                // 同じ日にもう 1 回記録しても、結果を伝え直せるようにする
                setDone(null);
                setPanel('fill');
              }}
            >
              給油した
            </button>
          ) : (
            <FillPanel
              {...{ library, entry, today, disabled }}
              onClose={() => {
                setPanel(null);
              }}
              onDone={(on, isFolded) => {
                setPanel(null, { returns: false });
                setDone(doneText(on, isFolded));
              }}
            />
          )}
        </div>
      )}
      {!isEmpty && <Records {...props} />}
    </section>
  );
}

/** 給油とメンテを合わせて眺める画面への入口。手放した車でも、見るだけの人でも開ける */
export function CarLogLink({ entry, navigation }: Pick<SectionProps, 'entry' | 'navigation'>) {
  if (!hasCarLog(entry.product)) return null;
  return (
    <navigation.Link to={carLogPath(entry.id)} className="section-action car-log-link">
      費用と燃費の動きを見る
      <Icon name="forward" size={20} />
    </navigation.Link>
  );
}

const doneText = (on: CalendarDate, isFolded: boolean): string =>
  isFolded
    ? `${dateText(on)}の給油を記録しました。残っているどの記録よりも古いので、${on.slice(0, 4)}年の合計に入れました。1 回ずつの並びには出ません。`
    : `${dateText(on)}の給油を記録しました。`;

export const economyText = (perLiter: number): string =>
  `${perLiter.toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km/L`;

/** 燃費と、1 km あたりの額と、1 L の値段。出せないものは、何があれば出るかを書く */
function Figures({ entry: { product }, today, canAdd }: SectionProps & { canAdd: boolean }) {
  const hidden = useAmountsHidden();
  const intervals = fuelIntervals(product, today);
  const economy = fuelEconomy(intervals);
  const last = intervals.at(-1);
  const price = latestLiterPrice(product, today);
  const rise = fuelPriceRise(product, today);
  const need = economyNeed(product, today);
  const needs = [
    need && NEEDS[need],
    economy &&
      economy.pricePerKm === undefined &&
      '満タンから次の満タンまでの金額がそろうと、1 km あたりの額が出ます。',
    !price && '金額と量を入れると、1 L の値段が出ます。',
  ].filter((text) => typeof text === 'string');
  return (
    <>
      {(economy ?? price) && (
        <dl className="figures">
          {economy && (
            <div>
              <dt>燃費{intervals.length > 1 && 'の平均'}</dt>
              <dd>
                <strong>{economyText(economy.perLiter)}</strong>
                {last && intervals.length > 1 && (
                  <span className="aside">
                    直近は {economyText(last.perLiter)}{' '}
                    <span className="whole">（{dateText(last.to)}）</span>
                  </span>
                )}
              </dd>
            </div>
          )}
          {economy?.pricePerKm !== undefined && (
            <div>
              <dt>1 km あたり</dt>
              <dd>
                <strong>
                  <Amount value={roundedUnitPrice(economy.pricePerKm)} />
                </strong>
              </dd>
            </div>
          )}
          {price && (
            <div>
              <dt>1 L の値段</dt>
              <dd>
                <strong>
                  <Amount value={roundedUnitPrice(price.amount)} />
                </strong>
                <span className="aside">{dateText(price.on)}</span>
              </dd>
            </div>
          )}
        </dl>
      )}
      {rise && (
        <p>
          <strong>値上がりしています</strong>
          <br />1 L あたり <Amount value={roundedUnitPrice(rise.usual)} /> →{' '}
          <Amount value={roundedUnitPrice(rise.latest)} />
          {/* 上がった割合からも金額の見当がつくので、隠している間は出さない */}
          {!hidden && (
            <span className="whole">
              （{Math.round(rise.rate * 100).toLocaleString('ja-JP')}% 高い）
            </span>
          )}
        </p>
      )}
      {canAdd && needs.length > 0 && <p className="aside">{needs.join('')}</p>}
    </>
  );
}

/** これまでの記録と、古い分の年ごとの合計。どちらも新しいものから */
function Records({ entry, navigation, today, disabled }: SectionProps) {
  const { product } = entry;
  const fills = fillsOf(product).reverse();
  const years = fuelYearsOf(product);
  const intervals = new Map(fuelIntervals(product, today).map((each) => [each.id, each]));
  const canEdit = !disabled && !isDisposed(entry);
  return (
    <details className="more-fields">
      <summary>
        {fills.length > 0 ? `給油の記録 ${String(fills.length)} 件を見る` : '年ごとの合計を見る'}
      </summary>
      {fills.length > 0 && (
        <ul className="rows">
          {fills.map((fill) => (
            <HistoryRow
              key={fill.id}
              to={canEdit ? fillPath(entry.id, fill.id) : null}
              Link={navigation.Link}
              title={dateText(fill.on)}
              details={detailsOf(fill, intervals.get(fill.id))}
              amount={fill.price !== undefined && <Amount value={fill.price} />}
            />
          ))}
        </ul>
      )}
      <FuelYears years={years} isBelowFills={fills.length > 0} Link={navigation.Link} />
    </details>
  );
}

/** 古い分の、年ごとの合計。新しいものから */
export function FuelYears({
  years,
  isBelowFills,
  Link,
}: {
  years: readonly FuelYear[];
  /** 上に、1 回ずつの給油が並んでいる */
  isBelowFills: boolean;
  Link: SectionProps['navigation']['Link'];
}) {
  if (years.length === 0) return null;
  return (
    <div className="fuel-years">
      <h3>古い分の、年ごとの合計</h3>
      <p className="aside">
        古い給油は、1 回ずつではなく、合計で残します。
        {isBelowFills && '上に並んでいる分は、入っていません。'}
      </p>
      <ul className="rows">
        {years.map((each) => (
          <HistoryRow
            key={each.year}
            to={null}
            Link={Link}
            title={`${String(each.year)}年`}
            details={yearDetails(each)}
            amount={each.price > 0 && <Amount value={each.price} />}
          />
        ))}
      </ul>
    </div>
  );
}

function detailsOf(fill: Fill, interval: FuelInterval | undefined): ReactNode[] {
  const { quantity, partial, odometer, shop, note } = fill;
  const price = literPrice(fill);
  return [
    quantity !== undefined && (
      <>
        {literText(quantity)}
        {price !== undefined && (
          <>
            （1 L あたり <Amount value={roundedUnitPrice(price)} />）
          </>
        )}
      </>
    ),
    partial && '満タンではない',
    [odometer !== undefined && distanceText(odometer), interval && economyText(interval.perLiter)]
      .filter(Boolean)
      .join('\u3000'),
    shop !== undefined && oneLine(shop),
    note,
  ].filter((detail) => detail !== false && detail !== undefined && detail !== '');
}

const yearDetails = ({ count, quantity, from, to }: FuelYear): string[] => [
  `${count.toLocaleString('ja-JP')} 回${quantity > 0 ? `\u3000${literText(quantity)}` : ''}`,
  ...(from === undefined || to === undefined
    ? []
    : [from === to ? distanceText(from) : `${distanceText(from)} から ${distanceText(to)}`]),
];
