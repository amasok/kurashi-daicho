import { ASSET_TYPE_NAMES, type CalendarDate, UNSORTED_NAME } from '@torisetsu/domain/library';
import { latestRate } from '@torisetsu/domain/rates';
import { useId, useMemo, useState } from 'react';
import { holderChoice } from '../application/assets.ts';
import { shownVaultOf } from '../application/state.ts';
import {
  TREND_MONTHS,
  trendMonths,
  trendOf,
  type TrendMonth,
  type TrendType,
} from '../application/trend.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { type AssetSearch, useNarrowing } from './asset-filter.tsx';
import { Frame } from './dividend-screens.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, monthText, priceText } from './messages.ts';
import { type Navigation, TREND_PATH } from './navigation.ts';
import { Icon } from './pictures.tsx';
import { RateNote, useRatesFor } from './rates.tsx';

// 資産の合計の、月ごとの移り変わり (docs/assets.md の「推移」)

/** 「お金」の資産に置く入口。額は、開くまで計算しない */
export const TrendEntrance = ({ Link }: { Link: Navigation['Link'] }) => (
  <ul className="rows">
    <li>
      <Link to={TREND_PATH}>
        <div>
          <strong>推移</strong>
          <span>合計が月ごとにどう変わったかと、入れたお金・値動きの分</span>
        </div>
        <Icon name="forward" size={20} />
      </Link>
    </li>
  </ul>
);

const nameOf = ({ type, isUnsorted }: Pick<TrendType, 'type' | 'isUnsorted'>): string =>
  isUnsorted ? UNSORTED_NAME : ASSET_TYPE_NAMES[type];

export function TrendScreen({
  today,
  search,
  ...props
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  today: CalendarDate;
  search: AssetSearch;
}) {
  const { library, state } = props;
  const { entries, holders } = state;
  const vault = shownVaultOf(state);
  const vaultId = vault?.id;
  const hidden = useAmountsHidden();
  const { options, chosen } = useMemo(() => holderChoice({ entries, holders }), [entries, holders]);
  const { rates, isReady } = useRatesFor(entries);
  const narrowed = useNarrowing(library, state, search);
  const { keeps, isNarrowed } = narrowed;
  const isShown = state.complete && isReady && !hidden;
  const trend = useMemo(
    () =>
      isShown
        ? trendOf(
            entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId),
            chosen,
            today,
            rates,
            keeps,
          )
        : null,
    [isShown, entries, vaultId, chosen, today, rates, keeps],
  );
  const [turned, setPage] = useState(0);
  const [picked, setPicked] = useState<CalendarDate | null>(null);
  const count = trend?.count ?? 0;
  // しぼって、さかのぼれる月が減ったら、いちばん古い所まで戻す
  const page = Math.min(turned, Math.max(0, Math.ceil(count / TREND_MONTHS) - 1));
  const months = useMemo(() => (trend ? trendMonths(trend, page) : []), [trend, page]);
  const month = months.find(({ on }) => on === picked) ?? months.at(-1);
  const hasAny = trend?.since !== undefined || months.some(({ missing }) => sum(missing) > 0);
  const isOldest = (page + 1) * TREND_MONTHS >= count;
  const turn = (to: number) => {
    setPage(to);
    setPicked(null);
  };
  const rateNote = trend?.hasDollars === true && (
    <RateNote rate={latestRate(rates, today)} today={today}>
      前の月のドル建ては、その月の終わりの日のレートで円にしています。
    </RateNote>
  );
  return (
    <Frame {...props} title="推移" choice={{ options, chosen, narrowed, vault, isReady, rateNote }}>
      {hidden ? (
        // 棒の高さからも、増減からも、額の比が分かる
        <p className="text">金額を隠している間は、推移を出しません。</p>
      ) : !hasAny || !month ? (
        <p className="text">
          {isNarrowed || chosen.length > 0
            ? '選んだ条件に当てはまる資産の、額の記録がありません。'
            : '値段か残高を入れると、ここに月ごとの合計が出ます。'}
        </p>
      ) : count <= 1 ? (
        <p className="text">
          記録がまだ 1
          か月分なので、グラフは来月から出ます。値段や残高を入れるたびに、増えていきます。
        </p>
      ) : (
        <>
          <section className="section" aria-label="月ごとの合計">
            <Chart months={months} picked={month.on} today={today} onPick={setPicked} />
            {(page > 0 || count > TREND_MONTHS) && (
              <div className="trend-pages">
                <button
                  type="button"
                  className="button button-small"
                  aria-disabled={isOldest}
                  onClick={() => {
                    if (!isOldest) turn(page + 1);
                  }}
                >
                  もっと前
                </button>
                <button
                  type="button"
                  className="button button-small"
                  aria-disabled={page === 0}
                  onClick={() => {
                    if (page > 0) turn(page - 1);
                  }}
                >
                  新しいほうへ
                </button>
              </div>
            )}
            <Month month={month} today={today} />
          </section>
          <Table months={months} today={today} />
          <div className="note">
            <p>
              それぞれの月の終わりの日に持っていた数と、その日までのいちばん新しい値段・残高で計算しています。消した記録は入りません。
            </p>
            <p>
              「入れたお金」は、そのとき持っていた分の取得額です。現金・預金と、取得額の分からないものは、評価額と同じ額で入れています。
            </p>
            <p>現金・預金と MMF は、残高の増減を「買い足しと売った分」に入れています。</p>
          </div>
        </>
      )}
    </Frame>
  );
}

const sum = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((all, each) => all + each, 0);

/** 前の月の値段や、買った日の分からないものが入っているか */
const isAbout = ({ unsure }: TrendMonth): boolean =>
  unsure.oldPrices + unsure.oldBalances + unsure.undated > 0;

const monthName = (on: CalendarDate, today: CalendarDate): string =>
  on === today ? '今日' : monthText(on);

/** 目盛りの幅。1・2・5 のどれかで始まる、切りのよい額にし、4 つまでに収める */
function stepFor(most: number): number {
  const size = 10 ** Math.floor(Math.log10(Math.max(most, 4) / 4));
  return [1, 2, 5, 10].map((each) => each * size).find((step) => step * 4 >= most) ?? size * 10;
}
const tickText = (yen: number): string =>
  yen >= 1e8
    ? `${(yen / 1e8).toLocaleString('ja-JP')}億`
    : yen >= 1e4
      ? `${(yen / 1e4).toLocaleString('ja-JP')}万`
      : yen.toLocaleString('ja-JP');

/** 種類を積んだ棒と、入れたお金の線。棒を押すと、下に、その月の額が出る */
function Chart({
  months,
  picked,
  today,
  onPick,
}: {
  months: readonly TrendMonth[];
  picked: CalendarDate;
  today: CalendarDate;
  onPick: (on: CalendarDate) => void;
}) {
  const most = Math.max(...months.flatMap(({ value = 0, invested = 0 }) => [value, invested]), 1);
  const step = stepFor(most);
  const ticks = Array.from({ length: Math.ceil(most / step) + 1 }, (_, index) => index * step);
  const top = ticks.at(-1) ?? step;
  const heightOf = (yen: number) => `${String((yen / top) * 100)}%`;
  const found = new Map(months.flatMap(({ types }) => types.map((each) => [each.type, each])));
  const hasUnsorted = months.some(({ types }) => types.some(({ isUnsorted }) => isUnsorted));
  const kinds = (Object.keys(ASSET_TYPE_NAMES) as TrendType['type'][]).flatMap((type) => {
    const each = found.get(type);
    return each ? [{ type, isUnsorted: type === 'stock-foreign' && hasUnsorted }] : [];
  });
  const hasMissing = months.some(({ missing }) => sum(missing) > 0);
  return (
    <>
      <ul className="trend-key" aria-label="色の見方">
        {kinds.map((kind) => (
          <li key={kind.type}>
            <span className="trend-part" data-type={kind.type} aria-hidden="true" />
            {nameOf(kind)}
          </li>
        ))}
        {months.some(({ invested }) => invested !== undefined) && (
          <li>
            <span className="trend-line" aria-hidden="true" />
            入れたお金
          </li>
        )}
      </ul>
      <div className="trend-chart">
        <div className="trend-ticks" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ bottom: heightOf(tick) }}>
              {tickText(tick)}
            </span>
          ))}
        </div>
        <div className="trend-bars" role="group" aria-label="月を選ぶ">
          <div className="trend-grid" aria-hidden="true">
            {ticks.slice(1).map((tick) => (
              <span key={tick} style={{ bottom: heightOf(tick) }} />
            ))}
          </div>
          {months.map((month, index) => {
            const { on, value, invested, types } = month;
            const [year, number] = [on.slice(0, 4), Number(on.slice(5, 7))];
            return (
              <button
                key={on}
                type="button"
                aria-pressed={on === picked}
                aria-label={[
                  monthName(on, today),
                  value === undefined
                    ? '額は分かりません'
                    : `${isAbout(month) ? '約 ' : ''}${priceText(value)}`,
                  ...(sum(month.missing) > 0 ? ['入れていないものあり'] : []),
                ].join(' ')}
                onClick={() => {
                  onPick(on);
                }}
              >
                <span className="trend-plot">
                  {value !== undefined && value > 0 && (
                    <span className="trend-stack" style={{ height: heightOf(value) }}>
                      {types.map(({ type, value: part }) => (
                        <span
                          key={type}
                          className="trend-part"
                          data-type={type}
                          style={{ flexGrow: part / value }}
                        />
                      ))}
                    </span>
                  )}
                  {invested !== undefined && (
                    <span className="trend-line" style={{ bottom: heightOf(invested) }} />
                  )}
                </span>
                <small>{number}</small>
                {hasMissing && <small>{sum(month.missing) > 0 && '※'}</small>}
                <small>{on === today ? '今日' : index === 0 || number === 1 ? year : ''}</small>
              </button>
            );
          })}
        </div>
      </div>
      {hasMissing && <p className="aside">※ は、合計に入れていないものがある月です。</p>}
    </>
  );
}

const MISSING: Readonly<Record<keyof TrendMonth['missing'], (count: number) => string>> = {
  price: (count) => `まだ値段の記録がない持ち分 ${String(count)} つ`,
  balance: (count) => `まだ残高の記録がない口座 ${String(count)} つ`,
  quantity: (count) => `その日の数か、買った日が分からない持ち分 ${String(count)} つ`,
  rate: (count) => `その日のドル円のレートがないもの ${String(count)} つ`,
};
const UNSURE: Readonly<Record<keyof TrendMonth['unsure'], (count: number) => string>> = {
  oldPrices: (count) => `前の月までの値段で数えた持ち分 ${String(count)} つ`,
  oldBalances: (count) => `前の月までの残高で数えた口座 ${String(count)} つ`,
  undated: (count) => `買った日が分からず、前から持っていたとみなした持ち分 ${String(count)} つ`,
  uncosted: (count) =>
    `取得額が分からず、評価額と同じ額で「入れたお金」に入れたもの ${String(count)} つ`,
  estimated: (count) => `取得額を、いまのレートで計算した持ち分 ${String(count)} つ`,
};
const notesOf = <Name extends string>(
  texts: Readonly<Record<Name, (count: number) => string>>,
  counts: Readonly<Record<Name, number>>,
): string[] =>
  (Object.keys(texts) as Name[]).flatMap((name) =>
    counts[name] > 0 ? [texts[name](counts[name])] : [],
  );

/** 選んだ月の、額と内訳 */
function Month({ month, today }: { month: TrendMonth; today: CalendarDate }) {
  const { on, value, invested, types, change, missing, unsure } = month;
  const title = useId();
  const [left, rough] = [notesOf(MISSING, missing), notesOf(UNSURE, unsure)];
  const from = '前の月の終わりとの差';
  return (
    <div className="trend-month" role="group" aria-labelledby={title}>
      <div role="status">
        <h2 id={title}>{on === today ? `今日（${dateText(on)}）` : dateText(on)}</h2>
        <strong className="trend-value">
          {value === undefined ? (
            '合計を出せません'
          ) : (
            <>
              {isAbout(month) && '約 '}
              <Amount value={value} />
            </>
          )}
        </strong>
      </div>
      {value !== undefined && (
        <dl className="trend-rows">
          {change ? (
            <>
              <Row name={from} yen={change.amount} isSigned isMain />
              <Row name="うち、買い足しと売った分" yen={change.traded} isSigned />
              <Row name="うち、値動き" yen={change.moved} isSigned />
              {change.other !== 0 && (
                <Row name="うち、どちらか分からない分" yen={change.other} isSigned />
              )}
            </>
          ) : (
            <div>
              <dt>{from}</dt>
              <dd>比べる記録がありません</dd>
            </div>
          )}
          {invested !== undefined && (
            <>
              <Row name="入れたお金" yen={invested} isMain />
              <Row name="評価額との差" yen={value - invested} isSigned />
            </>
          )}
          {types.map((each, index) => (
            <Row
              key={each.type}
              name={nameOf(each)}
              yen={each.value}
              type={each.type}
              isMain={index === 0}
            />
          ))}
        </dl>
      )}
      {change && change.other !== 0 && (
        <p className="aside">
          「どちらか分からない分」は、この月に額が分かるようになったか分からなくなったものと、売り買いの額の記録がないものです。
        </p>
      )}
      {left.length > 0 && (
        <Counts
          title={value === undefined ? '分からないもの' : '合計に入れていないもの'}
          notes={left}
        />
      )}
      {rough.length > 0 && <Counts title="合計に入れたが、確かでないもの" notes={rough} />}
    </div>
  );
}

const Counts = ({ title, notes }: { title: string; notes: readonly string[] }) => (
  <div className="aside">
    {title}
    <ul>
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  </div>
);

const Row = ({
  name,
  yen,
  type,
  isSigned = false,
  isMain = false,
}: {
  name: string;
  yen: number;
  type?: TrendType['type'];
  isSigned?: boolean;
  /** 上に線を引いて、前のまとまりと分ける */
  isMain?: boolean;
}) => (
  <div data-main={isMain}>
    <dt>
      {type && <span className="trend-part" data-type={type} aria-hidden="true" />}
      {name}
    </dt>
    <dd>
      <Amount value={yen} isSigned={isSigned} />
    </dd>
  </div>
);

const yenText = (yen: number): string => yen.toLocaleString('ja-JP');
const signedYenText = (yen: number): string =>
  yen.toLocaleString('ja-JP', { signDisplay: 'exceptZero' });

/** 棒と同じ額の表。新しい月から */
function Table({ months, today }: { months: readonly TrendMonth[]; today: CalendarDate }) {
  return (
    <div className="month-scroll">
      <table className="month-table">
        <caption>月の終わりの額（円）</caption>
        <thead>
          <tr>
            <th scope="col">月</th>
            <th scope="col">評価額</th>
            <th scope="col">入れたお金</th>
            <th scope="col">前の月との差</th>
            <th scope="col">入れず</th>
          </tr>
        </thead>
        <tbody>
          {[...months].reverse().map((month) => {
            const { on, value, invested, change, missing } = month;
            const left = sum(missing);
            return (
              <tr key={on}>
                <th scope="row">{monthName(on, today)}</th>
                <td data-empty={value === undefined}>
                  {value === undefined ? '—' : `${isAbout(month) ? '約 ' : ''}${yenText(value)}`}
                </td>
                <td data-empty={invested === undefined}>
                  {invested === undefined ? '—' : yenText(invested)}
                </td>
                <td data-empty={!change}>{change ? signedYenText(change.amount) : '—'}</td>
                <td data-empty={left === 0}>{left}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="aside">
        「約」は、前の月までの値段や残高を使ったか、買った日の分からないものが入っている月です。「入れず」は、合計に入れていないものの数です。
      </p>
    </div>
  );
}
