import {
  type CalendarDate,
  isCash,
  isUnsorted,
  oneLine,
  plansDividends,
  UNSORTED_NAME,
} from '@torisetsu/domain/library';
import { useMemo, useRef } from 'react';
import { type Narrowing, narrowedTitle } from '../application/asset-filter.ts';
import { typeName } from '../application/asset-input.ts';
import {
  ASSET_WAYS,
  assetsIn,
  type AssetGroup,
  type AssetRow,
  type AssetWay,
  estimatesIn,
  groupAssets,
  heldText,
  isInDollars,
  holderChoice,
  listAssets,
  ratelessIn,
  staleAssets,
  staleBalances,
  staleRates,
  withoutCash,
} from '../application/assets.ts';
import {
  benefitChoice,
  benefitsOfRows,
  comingMonths,
  type DividendRow,
  dividendRows,
  hasBenefits,
  incomeName,
  listYields,
  nextDividend,
  totalOfRows,
} from '../application/dividends.ts';
import { hasPaid } from '../application/dividend-year.ts';
import type { Holder } from '../application/ports.ts';
import { askedAssets } from '../application/plan-input.ts';
import { planRows } from '../application/plan-list.ts';
import { shownVaultOf } from '../application/state.ts';
import { Amount, Dollars, useAmountsHidden, useCountText } from './amount.tsx';
import { AssetFigures, rateText } from './asset.tsx';
import { ActiveConditions, AssetFind, type AssetSearch, useNarrowing } from './asset-filter.tsx';
import { AssetHeatmap } from './asset-heatmap.tsx';
import { basisText, BenefitSwitch, BenefitYen, Unpriced } from './benefits.tsx';
import { Excluded, Unplanned } from './dividends.tsx';
import { SectionHead } from './sections.tsx';
import { HolderFilter, holderName } from './filters.tsx';
import { calledName, dateText, monthText } from './messages.ts';
import {
  DIVIDENDS_PATH,
  YIELDS_PATH,
  NEW_ASSET_PATH,
  productPath,
  STALE_ASSETS_PATH,
} from './navigation.ts';
import { Icon } from './pictures.tsx';
import { RateNote, useRatesFor } from './rates.tsx';
import { useNow } from './reminders.tsx';
import { PlanEntrance } from './plan-list.tsx';
import type { TopPaneProps } from './top-pane.tsx';
import { yieldText } from './yield-text.ts';

const SPACE = '\u3000';

const NO_BALANCE = '残高がまだです';

const NOTES: Partial<Record<AssetWay, string>> = {
  account: '金は、証券口座の代わりに保管場所で分けます。',
  sector: '投資信託と ETF の中身までは分けません。',
};

/** 「お金」の「資産」。選んだ保管庫と、選んだ人の、条件に当てはまる持ち分だけで計算する */
export function AssetMoney({
  pane,
  today,
  search,
  Sheet,
  way,
  onWay,
  mapsCash,
  onMapsCash,
}: {
  pane: TopPaneProps;
  today: CalendarDate;
  search: AssetSearch;
  Sheet: TopPaneProps['navigation']['Sheet'] | undefined;
  /** 内訳の分け方 */
  way: AssetWay;
  onWay: (way: AssetWay) => void;
  /** ヒートマップに、現金・預金を入れるか */
  mapsCash: boolean;
  onMapsCash: (mapsCash: boolean) => void;
}) {
  const { library, state, navigation, writable } = pane;
  const { entries, vaults, holders } = state;
  const { rates: usdRates, isReady } = useRatesFor(entries);
  /** 受け取り終わっていないか、レートを読み終わっていなければ、途中の額を見せない */
  const complete = state.complete && isReady;
  const hidden = useAmountsHidden();
  const now = useNow();
  const vaultId = shownVaultOf(state)?.id;
  const { options, chosen } = useMemo(() => holderChoice({ entries, holders }), [entries, holders]);
  const narrowed = useNarrowing(library, state, search);
  const { narrowing, keeps, isNarrowed } = narrowed;
  const conditions = useRef<HTMLDivElement>(null);
  const hasAny = useMemo(() => assetsIn(entries).length > 0, [entries]);
  const list = useMemo(
    () =>
      listAssets(
        entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId),
        chosen,
        today,
        hidden,
        usdRates,
        keeps,
      ),
    [entries, vaultId, chosen, today, hidden, usdRates, keeps],
  );
  const rates = useMemo(
    () => staleRates({ entries, vaults }, today, now).length,
    [entries, vaults, today, now],
  );
  const balances = useMemo(
    () => staleBalances({ entries, vaults }, today, now).length,
    [entries, vaults, today, now],
  );
  const stale = useMemo(
    () =>
      staleAssets({ entries, vaults }, today, now).length +
      askedAssets({ entries, vaults }, today).length +
      rates +
      balances,
    [entries, vaults, today, now, rates, balances],
  );
  const { rows, total, oldest, oldestBalance, dollar } = list;
  const groups = useMemo(
    () => groupAssets(list, way, options, hidden),
    [list, way, options, hidden],
  );
  const invested = useMemo(() => withoutCash(list), [list]);
  /** 現金・預金とほかの資産の、両方に額があるときだけ、外すかどうかを選ばせる */
  const canOmitCash = invested.total.value ? (total.value ?? 0) > invested.total.value : false;
  const omitsCash = canOmitCash && !mapsCash;
  const mapped = useMemo(
    () => (omitsCash ? groupAssets(invested, way, options, hidden) : groups),
    [omitsCash, invested, way, options, hidden, groups],
  );
  const mappedValue = omitsCash ? invested.total.value : total.value;
  const rateless = ratelessIn(rows);
  const uncounted = rows.filter(
    ({ entry, total: { value } }) => isCash(entry.product.asset) && value === undefined,
  ).length;
  const unvalued = total.unvalued - rateless - uncounted;
  const estimated = estimatesIn(
    rows.flatMap((row) => row.estimated),
    total,
  );
  const dividends = useMemo(() => dividendRows(list), [list]);
  const plans = useMemo(() => planRows(rows, today), [rows, today]);
  const hasDividends = dividends.some(({ lots }) => lots.length > 0);
  const income = nameOfIncome(dividends);
  const { yen } = benefitsOfRows(dividends);
  const hasYields = dividends.some(({ entry, yields }) => isInDollars(entry) && yields.length > 0);
  const hasLots = rows.some(({ lots }) => lots.length > 0);
  return (
    <>
      {/* 受け取り終わるまでは、いる人がまだ分からない */}
      {complete && (
        <HolderFilter
          options={options}
          chosen={chosen}
          onChoose={(holders) => {
            library.prefer({ holders });
          }}
        />
      )}
      {complete && hasAny && (
        <>
          <AssetFind search={search} narrowed={narrowed} count={rows.length} Sheet={Sheet} />
          <ActiveConditions
            narrowed={narrowed}
            text={
              rows.length > 0
                ? `${String(rows.length)} 銘柄にしぼっています。`
                : '当てはまる資産はありません。'
            }
            place={conditions}
          />
        </>
      )}
      {/* 途中の額を、合計として見せない */}
      {complete && hasLots && (
        <AssetFigures
          total={total}
          label={totalLabel(options, chosen, isNarrowed ? { narrowing, count: rows.length } : null)}
        >
          {hasDividends && (
            <div>
              <dt>1 年の{income}の予定</dt>
              <dd>
                <Amount value={totalOfRows(dividends).net} />
                <span>税引き後の目安</span>
              </dd>
            </div>
          )}
          {yen > 0 && (
            <div>
              <dt>1 年の優待</dt>
              <dd>
                <BenefitYen yen={yen} />
                <span>{income}には入れていません</span>
              </dd>
            </div>
          )}
        </AssetFigures>
      )}
      <div className="list">
        {complete && hasLots && (
          <div className="stack-tight">
            {oldest !== undefined && <p className="aside">いちばん古い値段は {dateText(oldest)}</p>}
            {oldestBalance !== undefined && (
              <p className="aside">いちばん古い残高は {dateText(oldestBalance)}</p>
            )}
            {uncounted > 0 && (
              <p className="aside">
                残高をまだ入れていない口座が {uncounted} つあり、評価額に入れていません。
              </p>
            )}
            {unvalued > 0 && (
              <p className="aside">
                値段か数の分からない持ち分が {unvalued} つあり、評価額に入れていません。
              </p>
            )}
            {total.uncosted > 0 && (
              <p className="aside">
                買値の分からない持ち分が {total.uncosted} つあり、
                {total.value === undefined ? '買った額' : '差'}に入れていません。
              </p>
            )}
            {total.unrated > 0 && (
              <p className="aside">
                買った日のレートが分からない持ち分が {total.unrated} つあり、
                {total.value === undefined ? '買った額' : '差'}に入れていません。
              </p>
            )}
            {estimated > 0 && (
              <p className="aside">
                買った日のレートが分からない持ち分が {estimated} つあり、
                {total.value === undefined ? '買った額' : '差'}は、いまのレートで計算した目安です。
              </p>
            )}
            {dollar && (
              <RateNote rate={dollar.rate} today={today}>
                {hasYields && '利回りは、いまのレートで計算しています。'}
              </RateNote>
            )}
          </div>
        )}
        {complete && hasLots && (
          <section className="stack-groups" aria-label="内訳">
            <h2>内訳</h2>
            <div className="orders" role="group" aria-label="内訳の分け方">
              {(Object.keys(ASSET_WAYS) as AssetWay[]).map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={each === way}
                  onClick={() => {
                    onWay(each);
                  }}
                >
                  {ASSET_WAYS[each]}
                </button>
              ))}
            </div>
            {/* 四角の大きさからも色からも、額が分かる */}
            {!hidden && mappedValue !== undefined && mappedValue > 0 && (
              <>
                {canOmitCash && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={mapsCash}
                      onChange={({ target }) => {
                        onMapsCash(target.checked);
                      }}
                    />
                    図に現金・預金を入れる
                  </label>
                )}
                <AssetHeatmap
                  key={`${way} ${String(omitsCash)}`}
                  groups={mapped}
                  whole={{
                    value: mappedValue,
                    name: omitsCash ? '現金・預金を除いた分' : isNarrowed ? 'しぼった分' : '全体',
                  }}
                  Link={navigation.Link}
                />
              </>
            )}
            <ul className="asset-groups">
              {groups.map((group) => (
                <Group key={group.name} group={group} />
              ))}
            </ul>
            {way === 'type' && list.rows.some(({ entry }) => isUnsorted(entry.product.asset)) && (
              <p className="aside">
                「{UNSORTED_NAME}
                」は、まだ分けていないものです。それぞれの画面を開くと、「海外株」か「ETF」かを選べます。
              </p>
            )}
            {NOTES[way] && <p className="aside">{NOTES[way]}</p>}
          </section>
        )}
        {stale > 0 && (
          <ul className="rows">
            <li>
              <navigation.Link to={STALE_ASSETS_PATH}>
                <div>
                  <strong>
                    {['値段', rates > 0 && '利率', balances > 0 && '残高']
                      .filter(Boolean)
                      .join('か')}
                    の更新が要るもの {stale} 件
                  </strong>
                  <span>
                    確かめてから 18 時間（債券は 30
                    日）たったものと、まだ値段のないものと、積立・再投資の日のもの
                    {rates > 0 && 'と、利率の変わる債券'}
                    {balances > 0 && 'と、1 週間たった残高'}
                  </span>
                </div>
                <Icon name="forward" size={20} />
              </navigation.Link>
            </li>
          </ul>
        )}
        {complete && <DividendEntrances {...{ library, state, dividends, today, navigation }} />}
        {complete && <PlanEntrance rows={plans} Link={navigation.Link} />}
        <section aria-label="持っているもの">
          <h2>持っているもの</h2>
          {rows.length > 0 ? (
            <ul className="items">
              {rows.map((row) => (
                <Row key={row.entry.id} row={row} pane={pane} />
              ))}
            </ul>
          ) : (
            complete &&
            (isNarrowed ? (
              <>
                <p className="aside">しぼった条件に当てはまる資産は、ここにはありません。</p>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    conditions.current?.focus({ preventScroll: true });
                    narrowed.clear();
                  }}
                >
                  条件を外す
                </button>
              </>
            ) : (
              <p className="aside">
                {chosen.length > 0
                  ? '選んだ人の分は、ここにはありません。'
                  : 'この保管庫には、資産がありません。'}
              </p>
            ))
          )}
        </section>
        <button
          type="button"
          className="button button-main"
          aria-disabled={!writable}
          onClick={() => {
            if (writable) navigation.goTo(NEW_ASSET_PATH);
          }}
        >
          <Icon name="add" />
          資産を足す
        </button>
      </div>
    </>
  );
}

/** 入る予定のあるものだけで決める呼び方 */
const nameOfIncome = (rows: readonly DividendRow[]): string =>
  incomeName(rows.flatMap(({ entry, lots }) => (lots.length > 0 ? [entry.product] : [])));

/** 配当の画面への入口。予定も高配当の印も優待も、入った額の記録もなければ、出さない */
function DividendEntrances({
  library,
  state,
  dividends,
  today,
  navigation,
}: Pick<TopPaneProps, 'library' | 'state'> & {
  dividends: readonly DividendRow[];
  today: CalendarDate;
  navigation: TopPaneProps['navigation'];
}) {
  const hidden = useAmountsHidden();
  const { canChoose, counts } = benefitChoice(state);
  const high = listYields(dividends, 'high', counts);
  // 高配当の印がなくても、優待があれば、入れるかどうかを選んだ結果をここで見せる
  const isHigh = high.rows.length > 0 || !canChoose;
  const { rows, total, unplanned, benefits } = isHigh ? high : listYields(dividends, 'all', counts);
  const next = nextDividend(comingMonths(dividends, today, hidden));
  const isGiven = dividends.some(({ entry }) => hasBenefits(entry.product));
  // 全部売った後も、前に入った額を見られるようにする
  const vaultId = shownVaultOf(state)?.id;
  const isPaid = hasPaid(
    state.entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId),
    today,
  );
  const history = !next && (isPaid || isGiven) && (
    <navigation.Link to={DIVIDENDS_PATH} className="section-action">
      {isPaid ? '前に入った配当を月ごとに見る' : '優待を月ごとに見る'}
    </navigation.Link>
  );
  if (high.rows.length === 0 && !next && !isGiven) return history;
  const income = nameOfIncome(dividends);
  // 債券には、高配当の印を付けられない
  const canPick = dividends.some(({ entry }) => plansDividends(entry.product));
  const title = canPick && isHigh ? '高配当の銘柄' : '利回り';
  return (
    <>
      <section className="stack-tight" aria-label={title}>
        <SectionHead title={title}>
          <navigation.Link to={YIELDS_PATH} className="section-action">
            利回りの一覧
          </navigation.Link>
        </SectionHead>
        {canChoose && <BenefitSwitch {...{ library, counts, income }} />}
        {rows.length > 0 ? (
          <>
            <dl className="figures">
              <div>
                <dt>買った額での利回り</dt>
                <dd>
                  <strong>{yieldText(total.onCost)}</strong>
                </dd>
              </div>
              <div>
                <dt>いまの値段での利回り</dt>
                <dd>
                  <strong>{yieldText(total.onValue)}</strong>
                </dd>
              </div>
            </dl>
            <p className="aside">
              {canChoose && `${basisText(counts, income)}です。`}
              {isHigh
                ? `印を付けた ${String(rows.length)} 銘柄。`
                : `${income}${counts ? 'か優待' : ''}のある ${String(rows.length)} 銘柄。`}
              税を引く前。
            </p>
            <Excluded total={total} />
            <Unplanned count={unplanned} counts={counts} />
          </>
        ) : (
          <p className="aside">
            {canPick
              ? '「利回りの一覧」から、高配当の銘柄に印を付けられます。'
              : '買った額と、いまの値段での利回りを見られます。'}
          </p>
        )}
        {counts && <Unpriced count={benefits.unpriced} />}
      </section>
      {next && (
        <section aria-label={`次の${income}`}>
          <SectionHead title={`次の${income}`}>
            <navigation.Link to={DIVIDENDS_PATH} className="section-action">
              {income}の予定
            </navigation.Link>
          </SectionHead>
          <ul className="rows">
            <li>
              <navigation.Link to={productPath(next.entry.id)}>
                <div>
                  <strong>{calledName(next.entry.product)}</strong>
                  <span>{monthText(next.month)}ごろ 入る予定</span>
                  {next.others > 0 && <span>この月は、ほかに {next.others} 銘柄</span>}
                </div>
                <strong className="row-amount">
                  <Amount value={next.net} />
                  <span>税引き後の目安</span>
                </strong>
                <Icon name="forward" size={20} />
              </navigation.Link>
            </li>
          </ul>
        </section>
      )}
      {history}
    </>
  );
}

function totalLabel(
  options: readonly Holder[],
  chosen: readonly Holder[],
  /** しぼっていなければ null */
  narrowed: { readonly narrowing: Narrowing; readonly count: number } | null,
): string {
  if (narrowed) {
    const people = chosen.length > 0 ? chosen.map(holderName).join('と') : undefined;
    const title = narrowedTitle(narrowed.narrowing, people);
    // 全体の合計と、見間違えないようにする
    return title === undefined
      ? `しぼった ${String(narrowed.count)} 銘柄の評価額`
      : `${title}${/[!-~]$/.test(title) ? ' ' : ''}の評価額`;
  }
  if (options.length === 0) return 'いまの評価額';
  return `${chosen.length === 0 ? 'みんな' : chosen.map(holderName).join('と')}の評価額`;
}

function Group({ group: { name, value, share, unvalued, holdings } }: { group: AssetGroup }) {
  const hidden = useAmountsHidden();
  const holdsCash = holdings.every(({ entry }) => isCash(entry.product.asset));
  return (
    <li>
      <div className="breakdown-row">
        <strong>{name}</strong>{' '}
        <span className="whole">
          <strong>
            {value === undefined ? (
              holdsCash ? (
                NO_BALANCE
              ) : (
                '値段がまだです'
              )
            ) : (
              <Amount value={value} />
            )}
          </strong>
          {/* 割合からも、額が分かる */}
          {value !== undefined && !hidden && <span className="share">{shareText(share)}</span>}
        </span>
      </div>
      {value !== undefined && unvalued > 0 && (
        <p className="aside">ほかに、評価額の分からない持ち分が {unvalued} つ</p>
      )}
    </li>
  );
}

/** 少しでもあるものを「0%」としない */
export const shareText = (share: number): string =>
  share > 0 && share < 0.01 ? '1% 未満' : `${String(Math.round(share * 100))}%`;

function Row({
  row: { entry, lots, total, dollars },
  pane: { navigation, selected },
}: {
  row: AssetRow;
  pane: TopPaneProps;
}) {
  const hidden = useAmountsHidden();
  const countText = useCountText();
  const { asset } = entry.product;
  const [only, ...others] = lots;
  const { value, gain } = total;
  const holdsCash = isCash(asset);
  // 現金・預金の口座の名前は、題と同じ
  const place =
    only &&
    [only.holder, !holdsCash && only.account].flatMap((text) => (text ? [oneLine(text)] : []));
  return (
    <li>
      <navigation.Link
        to={productPath(entry.id)}
        aria-current={entry.id === selected ? 'page' : undefined}
      >
        <span className="item-text">
          <strong>{calledName(entry.product)}</strong>
          <span>
            {[
              typeName(asset),
              ...(only && !holdsCash ? [countText(heldText(asset, lots))] : []),
            ].join(SPACE)}
          </span>
          {!place ? (
            <span>持ち分がまだです</span>
          ) : others.length > 0 ? (
            <span>{lots.length} つの持ち分</span>
          ) : (
            place.length > 0 && <span>{place.join(SPACE)}</span>
          )}
        </span>
        {only && (
          <span className="asset-amount">
            <strong>
              {value !== undefined ? (
                <Amount value={value} />
              ) : holdsCash ? (
                NO_BALANCE
              ) : dollars?.value !== undefined ? (
                '円はまだです'
              ) : lots.every(({ quantity }) => quantity === undefined) ? (
                '出せません'
              ) : (
                '値段がまだです'
              )}
            </strong>
            {dollars?.value !== undefined && (
              <span>
                <Dollars cents={dollars.value} />
              </span>
            )}
            {gain?.rate !== undefined && !hidden && (
              <span>
                <span className="visually-hidden">買った額との差 </span>
                {rateText(gain.rate)}
              </span>
            )}
          </span>
        )}
        <Icon name="forward" size={20} />
      </navigation.Link>
    </li>
  );
}
