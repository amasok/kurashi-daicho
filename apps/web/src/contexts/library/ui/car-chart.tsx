import type { CalendarDate, CarLogBar } from '@torisetsu/domain/library';
import { type ReactNode, useId } from 'react';
import { barScale, lineScale, type Scale } from '../application/chart.ts';
import { dateText, monthText, priceText } from './messages.ts';

// 車の記録と、資産の値段のグラフ。横は % で置き、字の大きさを画面の幅で変えない。値は、下の表でも読める

const HEIGHT = 150;
/** 上の端に置く印と、下の端の線が切れないように空ける */
const EDGE = 12;
const LABELS = 34;
/** 横の字の数の上限。いちばん狭い画面でも重ならない */
const MAX_LABELS = 4;
/** 点が左右の端で切れないように空ける (%) */
const INSET = 3;

const percent = (value: number): string => `${value.toFixed(3)}%`;
const heightOf = ({ low, high }: Scale, value: number): number =>
  EDGE + ((HEIGHT - EDGE) * (high - value)) / (high - low);

interface Column {
  readonly title: string;
  readonly values: readonly ReactNode[];
}

/** 見出しと、凡例と、絵と、同じ中身の表 */
function Chart({
  title,
  legend,
  label,
  scale,
  note,
  heads,
  rows,
  isOpen = false,
  onToggle,
  children,
}: {
  title: string;
  legend: ReactNode;
  /** 絵の代わりに読み上げる文 */
  label: string;
  scale: Scale;
  note?: ReactNode;
  heads: readonly string[];
  /** 新しいものから */
  rows: readonly Column[];
  isOpen?: boolean | undefined;
  /** 渡さなければ、表を出さない。同じ中身を、ほかの所で見せるとき */
  onToggle?: ((isOpen: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const texts = scale.ticks.map((tick) => tick.toLocaleString('ja-JP'));
  const axis = Math.max(...texts.map((text) => text.length)) * 7 + 8;
  return (
    <section className="chart" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <p className="chart-legend">{legend}</p>
      <div className="chart-area" role="img" aria-label={label}>
        <svg width={axis} height={HEIGHT + LABELS} aria-hidden="true">
          {scale.ticks.map((tick, index) => (
            <text key={tick} x={axis - 8} y={heightOf(scale, tick) + 4} textAnchor="end">
              {texts[index]}
            </text>
          ))}
        </svg>
        <svg className="chart-plot" width="100%" height={HEIGHT + LABELS} aria-hidden="true">
          {scale.ticks.map((tick, index) => (
            <line
              key={tick}
              className={index === 0 ? 'chart-base' : 'chart-grid'}
              {...{ x1: '0%', x2: '100%', y1: heightOf(scale, tick), y2: heightOf(scale, tick) }}
            />
          ))}
          {children}
        </svg>
      </div>
      {note}
      {onToggle && (
        <details
          className="more-fields"
          open={isOpen}
          onToggle={({ currentTarget }) => {
            onToggle(currentTarget.open);
          }}
        >
          <summary>数字で見る</summary>
          <table className="chart-table">
            <thead>
              <tr>
                {heads.map((head) => (
                  <th key={head} scope="col">
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  <th scope="row">{row.title}</th>
                  {row.values.map((value, place) => (
                    <td key={place}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

const yearText = (date: CalendarDate): string => `${String(Number(date.slice(0, 4)))}年`;

/** 月ごとか年ごとの額。下に給油、上にメンテを積む */
export function CostChart({
  bars,
  unit,
  ...rest
}: {
  bars: readonly CarLogBar[];
  unit: 'month' | 'year';
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
}) {
  const scale = barScale(bars.map(({ fuel, care }) => fuel + care));
  const band = 100 / bars.length;
  const width = Math.min(band * 0.64, 9);
  const nameOf = unit === 'month' ? monthText : yearText;
  const most = bars.reduce((a, b) => (b.fuel + b.care > a.fuel + a.care ? b : a));
  const every = Math.ceil(bars.length / MAX_LABELS);
  const base = heightOf(scale, 0);
  return (
    <Chart
      {...rest}
      title={unit === 'month' ? '月ごとの額（円）' : '年ごとの額（円）'}
      legend={
        <>
          <span>
            <Swatch name="fuel" />
            給油
          </span>
          <span>
            <Swatch name="care" />
            メンテ
          </span>
        </>
      }
      label={`${nameOf((bars[0] ?? most).from)}から${nameOf((bars.at(-1) ?? most).from)}までの、給油とメンテの額の棒グラフ。いちばん多いのは${nameOf(most.from)}の ${priceText(most.fuel + most.care)}。`}
      scale={scale}
      heads={[unit === 'month' ? '月' : '年', '給油', 'メンテ', '合計']}
      rows={bars
        .filter(({ fuel, care }) => fuel + care > 0)
        .reverse()
        .map(({ from, fuel, care }) => ({
          title: nameOf(from),
          values: [priceText(fuel), priceText(care), priceText(fuel + care)],
        }))}
    >
      {bars.map(({ from, fuel, care }, index) => {
        const x = percent(band * (index + 0.5) - width / 2);
        const [fuelTop, top] = [heightOf(scale, fuel), heightOf(scale, fuel + care)];
        const isLabeled = index % every === 0;
        const year = yearText(from);
        // 字を出す 1 つ前の棒と同じ年なら、年は書かない
        const before = bars[index - every];
        const isNewYear = isLabeled && (!before || yearText(before.from) !== year);
        const middle = percent(band * (index + 0.5));
        return (
          <g key={from}>
            <title>{`${nameOf(from)} 給油 ${priceText(fuel)}、メンテ ${priceText(care)}`}</title>
            {fuel > 0 && (
              <rect
                className="chart-fuel"
                {...{ x, y: fuelTop, width: percent(width), height: base - fuelTop }}
              />
            )}
            {care > 0 && (
              <rect
                className="chart-care"
                {...{ x, y: top, width: percent(width), height: fuelTop - top }}
              />
            )}
            {isLabeled && unit === 'month' && (
              <text x={middle} y={HEIGHT + 16} textAnchor="middle">
                {Number(from.slice(5, 7))}月
              </text>
            )}
            {isNewYear && (
              <text x={middle} y={HEIGHT + (unit === 'month' ? 30 : 16)} textAnchor="middle">
                {year}
              </text>
            )}
          </g>
        );
      })}
    </Chart>
  );
}

const Swatch = ({ name }: { name: 'fuel' | 'care' }) => (
  <svg width="14" height="14" aria-hidden="true">
    <rect className={`chart-${name}`} x="1" y="1" width="12" height="12" />
  </svg>
);

export interface Point {
  readonly id: string;
  readonly on: CalendarDate;
  readonly value: number;
}

/** 折れ線の上に置く、買った日と売った日 */
export interface Mark {
  readonly on: CalendarDate;
  readonly kind: 'buy' | 'sell';
}
const MARKS = {
  buy: { name: '買った日', path: 'M-7 5L0 -7L7 5z' },
  sell: { name: '売った日', path: 'M-7 -5L0 7L7 -5z' },
};

/** 日付の順の折れ線。飛び抜けた点は、端に別の印で置き、値を文で書く */
export function LineChart({
  title,
  points,
  average,
  textOf,
  head,
  keepsAll = false,
  marks = [],
  ...rest
}: {
  title: string;
  /** 古い順 */
  points: readonly Point[];
  /** 平均の線 */
  average?: number | undefined;
  textOf: (value: number) => string;
  /** 表の、値の見出し */
  head: string;
  /** 大きく離れた点も、端に寄せずに線でつなぐ */
  keepsAll?: boolean;
  /** 線のある間のものだけを出す */
  marks?: readonly Mark[] | undefined;
  isOpen?: boolean;
  onToggle?: (isOpen: boolean) => void;
}) {
  const values = points.map(({ value }) => value);
  const scale = lineScale(values, average, keepsAll);
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return null;
  const [from, until] = [Date.parse(first.on), Date.parse(last.on)];
  const placed = points.map((point, index) => {
    // どれも同じ日なら、並びの順に置く
    const share =
      until > from
        ? (Date.parse(point.on) - from) / (until - from)
        : index / Math.max(1, points.length - 1);
    const isOutside = scale.outside.has(index);
    const isAbove = point.value > scale.high;
    return {
      ...{ ...point, isOutside, isAbove },
      x: INSET + (100 - INSET * 2) * share,
      y: isOutside ? (isAbove ? EDGE : HEIGHT) : heightOf(scale, point.value),
    };
  });
  const inside = placed.filter(({ isOutside }) => !isOutside);
  const outside = placed.filter(({ isOutside }) => isOutside);
  const shown = marks.flatMap((mark) => {
    const at = Date.parse(mark.on);
    const next = inside.findIndex(({ on }) => Date.parse(on) >= at);
    const [before, after] = [inside[Math.max(0, next - 1)], inside[next]];
    if (at < from || !before || !after) return [];
    const [start, end] = [Date.parse(before.on), Date.parse(after.on)];
    // 線の上の、その日の所に置く
    const share = end > start ? Math.max(0, (at - start) / (end - start)) : 1;
    const between = (a: number, b: number) => a + (b - a) * share;
    return [{ ...mark, x: between(before.x, after.x), y: between(before.y, after.y) }];
  });
  const kinds = (['buy', 'sell'] as const).filter((kind) =>
    shown.some((mark) => mark.kind === kind),
  );
  const insideValues = inside.map(({ value }) => value);
  const apart = outside.map(({ on, value }) => `${dateText(on)}の ${textOf(value)}`).join('、');
  return (
    <Chart
      {...rest}
      title={title}
      legend={
        <>
          {average !== undefined && (
            <span>
              <svg width="22" height="14" aria-hidden="true">
                <line className="chart-average" x1="0" x2="22" y1="7" y2="7" />
              </svg>
              平均 {textOf(average)}
            </span>
          )}
          {kinds.map((kind) => (
            <span key={kind}>
              <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden="true">
                <path className={`chart-${kind}`} d={MARKS[kind].path} />
              </svg>
              {MARKS[kind].name}
            </span>
          ))}
        </>
      }
      label={[
        `${dateText(first.on)}から${dateText(last.on)}までの、${head}の折れ線グラフ。`,
        `${textOf(Math.min(...insideValues))}から ${textOf(Math.max(...insideValues))}の間で、最後は ${textOf(last.value)}。`,
        ...kinds.map((kind) => {
          const days = shown.filter((mark) => mark.kind === kind).map(({ on }) => dateText(on));
          return `${MARKS[kind].name}は、${days.join('、')}。`;
        }),
      ].join('')}
      scale={scale}
      note={
        outside.length > 0 && (
          <p className="aside">
            {apart}は、ほかと大きく離れているので、線でつながず、グラフの端に三角で置いています。
            {average !== undefined && '平均には入れています。'}
          </p>
        )
      }
      heads={['日付', head]}
      rows={[...points]
        .reverse()
        .map(({ on, value }) => ({ title: dateText(on), values: [textOf(value)] }))}
    >
      {average !== undefined && (
        <line
          className="chart-average"
          {...{ x1: '0%', x2: '100%', y1: heightOf(scale, average), y2: heightOf(scale, average) }}
        />
      )}
      {inside.slice(1).map((to, index) => {
        const before = inside[index] ?? to;
        return (
          <line
            key={to.id}
            className="chart-line"
            {...{ x1: percent(before.x), y1: before.y, x2: percent(to.x), y2: to.y }}
          />
        );
      })}
      {inside.map(({ id, on, value, x, y }) => (
        <circle key={id} className="chart-dot" cx={percent(x)} cy={y} r="4">
          <title>{`${dateText(on)} ${textOf(value)}`}</title>
        </circle>
      ))}
      {outside.map(({ id, on, value, x, y, isAbove }) => (
        <svg key={id} className="chart-outside" x={percent(x)} y={y}>
          <title>{`${dateText(on)} ${textOf(value)}`}</title>
          <path d={isAbove ? 'M-7 4L0 -8L7 4z' : 'M-7 -4L0 8L7 -4z'} />
        </svg>
      ))}
      {shown.map(({ on, kind, x, y }) => (
        <svg key={`${on} ${kind}`} className="chart-mark" x={percent(x)} y={y}>
          <title>{`${dateText(on)} ${MARKS[kind].name}`}</title>
          <path className={`chart-${kind}`} d={MARKS[kind].path} />
        </svg>
      ))}
      <text x="0%" y={HEIGHT + 20}>
        {dateText(first.on)}
      </text>
      {last.on !== first.on && (
        <text x="100%" y={HEIGHT + 20} textAnchor="end">
          {dateText(last.on)}
        </text>
      )}
    </Chart>
  );
}
