import {
  type CalendarDate,
  type CarLog,
  carLog,
  type CarLogPeriod,
  type CarLogRow,
  type CarLogShop,
  type CareRecord,
  fuelYearsOf,
  hasCarLog,
  oneLine,
} from '@torisetsu/domain/library';
import { type ReactNode, useMemo } from 'react';
import { careNameOf, distanceText } from '../application/care-input.ts';
import { isDeleted, isDisposed, type ProductEntry } from '../application/state.ts';
import { literText } from '../application/vehicle-input.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { CostChart, LineChart } from './car-chart.tsx';
import { HistoryRow, SectionHead } from './entry-sections.tsx';
import { economyText, FuelYears } from './fuel.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, monthText, priceText, roundedUnitPrice } from './messages.ts';
import { careRecordPath, fillPath, productPath } from './navigation.ts';
import { BackBar, Heading, NotFound } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { Missing } from './product.tsx';
import './car-log.css';

/** 選んだ期間と、開いた所。1 件を直しに行っている間も、残しておく */
export interface CarLogView {
  readonly id: string;
  readonly period: CarLogPeriod;
  /** 開いてある、同じ日のメンテと、グラフの数字 */
  readonly open: readonly string[];
}

export type CarLogProps = Pick<ScreenProps, 'state' | 'navigation'> & {
  readonly entry: ProductEntry | null;
  readonly today: CalendarDate;
  readonly canEdit: boolean;
  /** はじめて開いたときは null */
  readonly view: CarLogView | null;
  readonly onView: (view: CarLogView) => void;
};

const PERIODS = [
  ['year', 'この 1 年'],
  ['all', 'すべて'],
] as const;

/** 車の給油とメンテを、合わせて眺める */
export function CarLogScreen(props: CarLogProps) {
  const { entry, state, navigation } = props;
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry)) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!hasCarLog(entry.product)) {
    return <NotFound text="給油とメンテの記録は、まだありません" onBack={back} />;
  }
  return <Shown {...props} entry={entry} onBack={back} />;
}

function Shown({
  navigation: { Link },
  entry,
  today,
  canEdit,
  view,
  onView,
  onBack,
}: CarLogProps & { entry: ProductEntry; onBack: () => void }) {
  const { id, product } = entry;
  const hidden = useAmountsHidden();
  const logs = useMemo(
    () => ({ year: carLog(product, today, 'year'), all: carLog(product, today, 'all') }),
    [product, today],
  );
  // 手放した車のように、この 1 年に何もなければ、はじめから全部を見せる
  const { period, open }: Pick<CarLogView, 'period' | 'open'> = view ?? {
    period: logs.year.months.length > 0 ? 'year' : 'all',
    open: [],
  };
  const log = logs[period];
  const years = fuelYearsOf(product);
  const toggle = (name: string) => ({
    isOpen: open.includes(name),
    onToggle: (isOpen: boolean) => {
      if (isOpen === open.includes(name)) return;
      const others = open.filter((each) => each !== name);
      onView({ id, period, open: isOpen ? [...others, name] : others });
    },
  });
  const { bars, intervals, economy, literPrices, shops } = log;
  const charts = [
    !hidden && bars.list.filter(({ fuel, care }) => fuel + care > 0).length >= 2 && (
      <CostChart key="cost" bars={bars.list} unit={bars.unit} {...toggle('cost')} />
    ),
    intervals.length >= 2 && (
      <LineChart
        key="economy"
        title="燃費の動き（km/L）"
        head="燃費"
        points={intervals.map(({ id: fillId, to, perLiter }) => ({
          ...{ id: fillId, on: to, value: perLiter },
        }))}
        average={economy?.perLiter}
        textOf={economyText}
        {...toggle('economy')}
      />
    ),
    !hidden && literPrices.length >= 2 && (
      <LineChart
        key="liter"
        title="1 L の値段の動き（円）"
        head="1 L の値段"
        points={literPrices.map(({ id: fillId, on, price }) => ({ id: fillId, on, value: price }))}
        textOf={(value) => priceText(roundedUnitPrice(value))}
        {...toggle('liter')}
      />
    ),
  ].filter((chart) => chart !== false);
  return (
    <>
      <BackBar title={calledName(product)} onBack={onBack} />
      <main className="column screen car-log">
        <Heading>車の記録</Heading>
        <fieldset className="orders">
          <legend className="visually-hidden">期間</legend>
          {PERIODS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === period}
              onClick={() => {
                onView({ id, period: value, open });
              }}
            >
              {name}
            </button>
          ))}
        </fieldset>
        <Summary log={log} period={period} />
        {charts.length > 0 && (
          <section className="section car-charts" aria-label="グラフ">
            <SectionHead title="動き" />
            {charts}
          </section>
        )}
        {!hidden && shops.length >= 2 && <Shops shops={shops} />}
        <section className="section" aria-label="年表">
          <SectionHead title="年表" />
          {log.months.length === 0 ? (
            <p className="aside">
              {period === 'year' ? 'この 1 年の記録はありません。' : '1 回ずつの記録はありません。'}
            </p>
          ) : (
            <div className="road">
              {log.months.map(({ month, price, perLiter, rows }) => (
                <section key={month} aria-label={monthText(month)}>
                  <div className="road-month">
                    <h3>{monthText(month)}</h3>
                    {price !== undefined && (
                      <strong>
                        <Amount value={price} />
                      </strong>
                    )}
                    {perLiter !== undefined && <span>燃費 {economyText(perLiter)}</span>}
                  </div>
                  <ul className="rows">
                    {rows.map((row) => (
                      <Row
                        key={row.type === 'fuel' ? row.fill.id : row.on}
                        {...{ row, entry, Link, toggle }}
                        canEdit={canEdit && entry.locked === null && !isDisposed(entry)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          <FuelYears years={years} isBelowFills={log.months.length > 0} Link={Link} />
        </section>
      </main>
    </>
  );
}

function Summary({ log, period }: { log: CarLog; period: CarLogPeriod }) {
  const { spent, unpriced, distance, perKm, monthly, folded, isCareFull, future } = log;
  const needs = [
    !spent && '金額を入れると、かかった額が出ます。',
    distance === undefined && '走行距離の違う記録が 2 つあると、走った距離が出ます。',
    perKm === undefined &&
      '走行距離と金額を入れた給油が、30 日以上あけて 2 回あると、1 km あたりの額が出ます。',
  ].filter((text) => text !== false);
  const missing = [
    folded > 0 &&
      // 年の合計からは、期間に入る回数までは分からない
      `古い給油${period === 'all' ? ` ${folded.toLocaleString('ja-JP')} 回分` : 'の一部'}は、年ごとの合計にまとめてあるので、ここの数字・グラフ・年表には入っていません。`,
    isCareFull && 'メンテの記録は、数の上限で外れた古いものが、入っていないことがあります。',
    unpriced > 0 && `金額のない給油 ${String(unpriced)} 回は、額に入っていません。`,
    future > 0 && `先の日付の記録 ${String(future)} 件は、入れていません。`,
  ].filter((text) => text !== false);
  const figures: readonly (readonly [string, ReactNode])[] = [
    ...(spent
      ? [['かかった額', <Amount key="spent" value={spent.fuel + spent.care} />] as const]
      : []),
    ...(distance === undefined ? [] : [['走った距離', distanceText(distance)] as const]),
    ...(perKm === undefined
      ? []
      : [['1 km あたり', <Amount key="km" value={roundedUnitPrice(perKm)} />] as const]),
    ...(monthly === undefined
      ? []
      : [['1 か月あたり', <Amount key="month" value={monthly} />] as const]),
  ];
  return (
    <section className="section" aria-label="まとめ">
      {figures.length > 0 && (
        <dl className="figures car-figures">
          {figures.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <strong>{value}</strong>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {spent && (
        <p className="car-split">
          <span className="whole">
            給油 <Amount value={spent.fuel} />
          </span>
          <span className="whole">
            メンテ <Amount value={spent.care} />
          </span>
        </p>
      )}
      {needs.length > 0 && <p className="aside">{needs.join('')}</p>}
      <p className="aside">
        給油とメンテだけの額です。車検・保険・税金・ローンは入っていません。{missing.join('')}
      </p>
    </section>
  );
}

function Shops({ shops }: { shops: readonly CarLogShop[] }) {
  return (
    <section className="section" aria-label="店ごとの 1 L の値段">
      <SectionHead title="店ごとの 1 L の値段" />
      <ol className="rows">
        {shops.map(({ name, count, perLiter }) => (
          <li key={name}>
            <div>
              <strong>{name}</strong>
              <span>{count} 回の平均</span>
            </div>
            <strong className="row-amount">
              <Amount value={roundedUnitPrice(perLiter)} />
            </strong>
          </li>
        ))}
      </ol>
    </section>
  );
}

const Mark = ({ name }: { name: 'fuel' | 'tool' }) => (
  <span className="road-mark">
    <Icon name={name} size={18} />
  </span>
);

/** 年と月は見出しにあるので、日だけにする */
const dayText = (on: CalendarDate): string =>
  `${String(Number(on.slice(5, 7)))}月${String(Number(on.slice(8)))}日`;

/** 1 行に並べる。狭い画面では、数字と単位の間ではなく、項目の間で折り返す */
const line = (...texts: (string | false | undefined)[]): ReactNode => {
  const shown = texts.filter((text) => typeof text === 'string');
  return (
    shown.length > 0 &&
    shown.map((text, index) => (
      <span key={index} className="whole">
        {text}
        {index < shown.length - 1 && '\u3000'}
      </span>
    ))
  );
};

function Row({
  row,
  entry: { id, product },
  Link,
  canEdit,
  toggle,
}: {
  row: CarLogRow;
  entry: ProductEntry;
  Link: ScreenProps['navigation']['Link'];
  canEdit: boolean;
  toggle: (name: string) => { isOpen: boolean; onToggle: (isOpen: boolean) => void };
}) {
  if (row.type === 'fuel') {
    const { fill, interval } = row;
    const { on, quantity, odometer, shop, price } = fill;
    return (
      <HistoryRow
        to={canEdit ? fillPath(id, fill.id) : null}
        Link={Link}
        mark={<Mark name="fuel" />}
        title="給油"
        details={[
          line(dayText(on), quantity !== undefined && literText(quantity)),
          line(
            odometer !== undefined && distanceText(odometer),
            interval && economyText(interval.perLiter),
          ),
          shop !== undefined && oneLine(shop),
          fill.partial && '満タンではない',
        ].filter(Boolean)}
        amount={price !== undefined && <Amount value={price} />}
      />
    );
  }
  const { on, records, price } = row;
  const [first, ...others] = records;
  const recordRow = (record: CareRecord, isAlone: boolean) => (
    <HistoryRow
      key={record.id}
      to={canEdit ? careRecordPath(id, record.id) : null}
      Link={Link}
      mark={isAlone && <Mark name="tool" />}
      title={careNameOf(product, record.taskId)}
      details={[
        isAlone && line(dayText(on), 'メンテ'),
        record.odometer !== undefined && distanceText(record.odometer),
        record.shop !== undefined && oneLine(record.shop),
      ].filter(Boolean)}
      amount={record.price !== undefined && <Amount value={record.price} />}
    />
  );
  if (others.length === 0) return recordRow(first, true);
  const { isOpen, onToggle } = toggle(on);
  return (
    <li>
      <details
        className="road-group"
        open={isOpen}
        onToggle={({ currentTarget }) => {
          onToggle(currentTarget.open);
        }}
      >
        <summary>
          <Mark name="tool" />
          <div>
            <strong>
              {careNameOf(product, first.taskId)}{' '}
              <span className="whole">ほか {others.length} 件</span>
            </strong>
            <span>{line(dayText(on), 'メンテ')}</span>
          </div>
          {price !== undefined && (
            <strong className="row-amount">
              <Amount value={price} />
            </strong>
          )}
          <Icon name="forward" size={20} />
        </summary>
        <ul className="rows">{records.map((record) => recordRow(record, false))}</ul>
      </details>
    </li>
  );
}
