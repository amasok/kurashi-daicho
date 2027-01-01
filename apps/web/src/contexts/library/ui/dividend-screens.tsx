import {
  type CalendarDate,
  interestOf,
  isUntaxed,
  oneLine,
  isMmf,
  plansDividends,
} from '@torisetsu/domain/library';
import { type ReactNode, useMemo, useState } from 'react';
import { currencyIn, holdingText, typeName } from '../application/asset-input.ts';
import { holderChoice, isInDollars, isKept, listAssets } from '../application/assets.ts';
import {
  benefitChoice,
  benefitsOfRows,
  comingMonths,
  type DividendRow,
  dividendRows,
  highChoices,
  incomeName,
  listHolds,
  listYields,
  shareRows,
  totalOfRows,
  type YieldRow,
} from '../application/dividends.ts';
import { listPaid, showsPaid } from '../application/dividend-year.ts';
import { rateText } from '../application/price.ts';
import { latestRate } from '@torisetsu/domain/rates';
import { shownVaultOf, type WriteProblem } from '../application/state.ts';
import { Amount, useAmountsHidden, useCountText } from './amount.tsx';
import { ActiveConditions, type AssetSearch, useNarrowing } from './asset-filter.tsx';
import { shareText } from './asset-money.tsx';
import { wrapperText } from './asset-fields.tsx';
import { taxNote } from './dividend-form.tsx';
import { DividendMonths } from './dividend-months.tsx';
import { basisText, BenefitSwitch, BenefitYen, Unpriced } from './benefits.tsx';
import { ExcludedList } from './dividends.tsx';
import { SectionHead } from './sections.tsx';
import { EntryScreen, useEntryForm } from './fields.tsx';
import { Filter, HolderFilter } from './filters.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  calledName,
  dateText,
  daysLeftText,
  monthText,
  problemText,
  vaultName,
} from './messages.ts';
import { HIGH_DIVIDENDS_PATH, MONEY_PATH, productPath, YIELDS_PATH } from './navigation.ts';
import { BackBar, Heading, useShown } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { RateNote, useRatesFor } from './rates.tsx';
import { yieldText } from './yield-text.ts';

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  today: CalendarDate;
  search: AssetSearch;
};

const SPACE = '\u3000';

/** 「お金」の資産と同じ、選んだ保管庫と、選んだ人の、条件に当てはまる持ち分だけ */
export function useDividendRows({
  library,
  state,
  today,
  search,
}: Pick<Props, 'library' | 'state' | 'today' | 'search'>) {
  const { entries, holders } = state;
  const vault = shownVaultOf(state);
  const vaultId = vault?.id;
  const hidden = useAmountsHidden();
  const { options, chosen } = useMemo(() => holderChoice({ entries, holders }), [entries, holders]);
  const { rates, isReady } = useRatesFor(entries);
  const narrowed = useNarrowing(library, state, search);
  const { keeps } = narrowed;
  const listed = useMemo(
    () => entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId),
    [entries, vaultId],
  );
  const rows = useMemo(
    () => dividendRows(listAssets(listed, chosen, today, hidden, rates, keeps)),
    [listed, chosen, today, hidden, rates, keeps],
  );
  const income = incomeName(
    rows.flatMap(({ entry, lots }) => (lots.length > 0 ? [entry.product] : [])),
  );
  const rateNote = rows.some(({ entry }) => isInDollars(entry)) && (
    <RateNote rate={latestRate(rates, today)} today={today}>
      ドル建ての配当は、いまのレートで計算しています。利回りも同じです。
    </RateNote>
  );
  return {
    ...{ options, chosen, narrowed, listed, rates, rows },
    ...{ vault, hidden, income, isReady, rateNote },
  };
}

export function Frame({
  title,
  library,
  state,
  navigation,
  choice: { options, chosen, narrowed, vault, isReady, rateNote },
  children,
}: Omit<Props, 'today' | 'search'> & {
  title: string;
  choice: Pick<
    ReturnType<typeof useDividendRows>,
    'options' | 'chosen' | 'narrowed' | 'vault' | 'isReady' | 'rateNote'
  >;
  children: ReactNode;
}) {
  return (
    <>
      <BackBar
        title={<Heading>{title}</Heading>}
        onBack={() => {
          navigation.goBack(MONEY_PATH);
        }}
      />
      <main className="column screen dividends">
        {/* 受け取り終わるまでは、いる人も合計も分からない */}
        {state.complete && isReady ? (
          <>
            {vault && state.vaults.length > 1 && (
              <p className="aside">「{vaultName(vault)}」の保管庫の分だけです。</p>
            )}
            <HolderFilter
              options={options}
              chosen={chosen}
              onChoose={(holders) => {
                library.prefer({ holders });
              }}
            />
            <ActiveConditions narrowed={narrowed} text="しぼった分だけで計算しています。" />
            {children}
            {rateNote}
          </>
        ) : (
          <p className="aside">受け取っています。</p>
        )}
      </main>
    </>
  );
}

/** 配当の予定。いつ、いくら入るか */
export function DividendPlanScreen({ today, search, ...props }: Props) {
  const { navigation } = props;
  const choice = useDividendRows({ ...props, today, search });
  const { rows, hidden, income, narrowed, listed, rates, chosen } = choice;
  const { keeps } = narrowed;
  const paid = useMemo(
    () => listPaid(listed, chosen, today, rates, keeps),
    [listed, chosen, today, rates, keeps],
  );
  const months = useMemo(() => comingMonths(rows, today, hidden), [rows, today, hidden]);
  const shares = shareRows(rows, hidden);
  const holds = listHolds(rows, today);
  const { gross, net } = totalOfRows(rows);
  const { yen } = benefitsOfRows(rows);
  const monthly = <DividendMonths {...props} {...{ rows, paid, today }} />;
  return (
    <Frame {...props} title={`${income}の予定`} choice={choice}>
      {months.length === 0 ? (
        <>
          <p className="text">
            {narrowed.isNarrowed
              ? 'しぼった条件に当てはまる配当の予定は、ありません。'
              : '配当の予定は、まだありません。株・ETF・投資信託の画面の「配当を足す」から入れます。MMF の分配金は、年の利回りを入れると計算します。債券の利子は、利率と月から計算します。'}
          </p>
          {/* 全部売った後も、前に入った額は見られる */}
          {(showsPaid(paid) || yen > 0) && monthly}
        </>
      ) : (
        <>
          <dl className="totals asset-totals">
            <div>
              <dt>これから 1 年に入る予定</dt>
              <dd>
                <Amount value={net} />
                <span>税引き後の目安</span>
              </dd>
            </div>
            <div>
              <dt>税を引く前</dt>
              <dd>
                <Amount value={gross} />
              </dd>
            </div>
          </dl>
          {yen > 0 && (
            <p className="aside">
              ほかに、優待が 1 年で <BenefitYen yen={yen} />
              あります。上の額と、下の「入る予定」には、入れていません。
            </p>
          )}
          {monthly}
          <section className="section" aria-label="銘柄ごとの割合">
            <SectionHead title="銘柄ごとの割合">
              <navigation.Link to={YIELDS_PATH} className="section-action">
                利回りの一覧
              </navigation.Link>
            </SectionHead>
            <ul className="asset-groups">
              {shares.map(({ entry, total, share }) => (
                <li key={entry.id}>
                  <div className="breakdown-row">
                    <strong>{calledName(entry.product)}</strong>{' '}
                    <span className="whole">
                      <strong>
                        <Amount value={total.gross} />
                      </strong>
                      {!hidden && <span className="share">{shareText(share)}</span>}
                    </span>
                  </div>
                  {!hidden && (
                    <span className="meter" aria-hidden="true">
                      <span style={{ width: `${String(share * 100)}%` }} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="aside">税を引く前の、これから 1 年に入る額です。</p>
          </section>
          {holds.length > 0 && (
            <section className="section" aria-label="近いうちに決まる日">
              <h2>近いうちに決まる日</h2>
              <ul className="rows">
                {holds.map(({ entry, dividend, on, daysLeft }) => (
                  <li key={`${entry.id} ${dividend.id}`}>
                    <navigation.Link to={productPath(entry.id)}>
                      <div>
                        <strong>{calledName(entry.product)}</strong>
                        <span>
                          {dateText(on)}まで持っていると、{dividend.month}
                          月ごろの配当がもらえます
                        </span>
                      </div>
                      <strong className="days-left">{daysLeftText(daysLeft)}</strong>
                      <Icon name="forward" size={20} />
                    </navigation.Link>
                  </li>
                ))}
              </ul>
              <p className="aside">
                日付は目安です。知らせるものは、「期限」の画面と通知にも出ます。
              </p>
            </section>
          )}
          <section className="section" aria-label="入る予定">
            <h2>入る予定</h2>
            {months.map(({ month, net, payments }) => (
              <section key={month} aria-label={`${monthText(month)}ごろ`}>
                <div className="month-head">
                  <h3>{monthText(month)}ごろ</h3>
                  <strong>
                    <Amount value={net} />
                  </strong>
                </div>
                <ul className="rows">
                  {payments.map((payment) => (
                    <PaymentRow
                      key={`${payment.entry.id} ${payment.lot.id} ${payment.dividend.id}`}
                      payment={payment}
                      navigation={navigation}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </section>
          <div className="note">
            <p>登録した額で計算した目安です。配当は、変わったり、なくなったりします。</p>
            {months.some(({ payments }) =>
              payments.some(({ entry }) => isMmf(entry.product.asset)),
            ) && <p>MMF の分配金は、いまの残高と利回りが 1 年続くとみなしています。</p>}
            {income !== '配当' && (
              <p>
                利子は、いまの利率で計算しています。満期の後の分は入れていません。途中で買ったときの経過利子と、為替は計算していません。
              </p>
            )}
            <p>{taxNote(income !== '配当')}</p>
          </div>
        </>
      )}
    </Frame>
  );
}

function PaymentRow({
  payment: { entry, lot, dividend, net },
  navigation,
}: {
  payment: ReturnType<typeof comingMonths>[number]['payments'][number];
  navigation: Props['navigation'];
}) {
  const countText = useCountText();
  const { product } = entry;
  const interest = interestOf(product.asset);
  const place = [lot.holder && oneLine(lot.holder), lot.wrapper && wrapperText(lot.wrapper)]
    .filter(Boolean)
    .join(SPACE);
  return (
    <li>
      <navigation.Link to={productPath(entry.id)}>
        <div>
          <strong>{calledName(product)}</strong>
          {place !== '' && <span>{place}</span>}
          <span>
            {!isMmf(product.asset) && `${countText(holdingText(product.asset, lot))} `}
            {isMmf(product.asset) ? (
              <span className="whole">
                残高 × 年 {rateText(product.asset?.yieldRate ?? 0)}% ÷ 12 か月
              </span>
            ) : interest ? (
              <span className="whole">
                × 年 {rateText(interest.rate)}% ÷ {interest.months.length} 回
              </span>
            ) : (
              <>
                × <Amount value={dividend.amount} currency={currencyIn(product.asset)} />
              </>
            )}
          </span>
        </div>
        <strong className="row-amount">
          <Amount value={net} />
          <span>{isUntaxed(product.asset, lot) ? '税なし' : '税引き後'}</span>
        </strong>
        <Icon name="forward" size={20} />
      </navigation.Link>
    </li>
  );
}

/** 利回りの一覧 */
export function YieldScreen({ today, search, ...props }: Props) {
  const { library, state, navigation, writable } = props;
  const choice = useDividendRows({ ...props, today, search });
  const { rows, hidden, income } = choice;
  const hasHigh = rows.some(({ isHigh }) => isHigh);
  const [picked, setOnly] = useState<'high' | 'all' | null>(null);
  // 1 つも印がなければ、空の一覧から始めない
  const only = picked ?? (hasHigh ? 'high' : 'all');
  // 債券しか持っていなければ、印を付けるものがない
  const canPick = rows.length === 0 || rows.some(({ entry }) => plansDividends(entry.product));
  const { canChoose, counts } = benefitChoice(state);
  const list = listYields(rows, only, counts);
  const { total, paid, benefits } = list;
  const basis = canChoose ? basisText(counts, income) : null;
  const unpriced = counts && (
    <Unpriced benefits={benefits.unpriced} {...{ state, writable }} Link={navigation.Link} />
  );
  return (
    <Frame {...props} title={income === '配当' ? '配当利回り' : '利回り'} choice={choice}>
      {canChoose && <BenefitSwitch {...{ library, counts, income }} />}
      {canPick && (
        <Filter
          label="どの銘柄"
          options={[
            ['high', '高配当だけ'],
            ['all', `${income}${counts ? 'か優待' : ''}のあるものすべて`],
          ]}
          chosen={only}
          onChoose={setOnly}
        />
      )}
      {list.rows.length === 0 ? (
        <>
          <p className="text">
            {only === 'high'
              ? '高配当の印を付けた銘柄が、ここにはありません。'
              : `配当の予定${counts ? 'か、円に直せる優待' : ''}を入れた銘柄が、ここにはありません。`}
          </p>
          {unpriced}
        </>
      ) : (
        <>
          <YieldTotals total={total} basis={basis}>
            <p>
              {list.rows.length} 銘柄{SPACE}
              <span className="whole">
                1 年の{income} <Amount value={paid} />
                （税を引く前）
              </span>
              {counts && (
                <>
                  {SPACE}
                  <span className="whole">
                    優待 <BenefitYen yen={benefits.yen} />
                  </span>
                </>
              )}
            </p>
          </YieldTotals>
          <ExcludedList {...{ list, counts, today, state, writable }} Link={navigation.Link} />
          {unpriced}
          <table className="yield-table">
            {basis && <caption>{basis}</caption>}
            <thead>
              <tr>
                <th scope="col">銘柄</th>
                <th scope="col">取得額で</th>
                <th scope="col">いまの値段で</th>
                {!hidden && (
                  <th scope="col">{income === '配当' && !counts ? '配当の割合' : '割合'}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <YieldLine key={row.entry.id} {...{ row, counts, navigation }} />
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">全体</th>
                <td>{yieldText(total.onCost)}</td>
                <td>{yieldText(total.onValue)}</td>
                {!hidden && <td>{total.yearly > 0 ? '100%' : 'まだ'}</td>}
              </tr>
            </tfoot>
          </table>
        </>
      )}
      {canPick && (
        <button
          type="button"
          className="button"
          onClick={() => {
            navigation.goTo(HIGH_DIVIDENDS_PATH);
          }}
        >
          高配当の銘柄を選ぶ
        </button>
      )}
      <div className="note">
        <p>
          取得額での利回りは、1 年の{income}
          {counts && 'と優待'} ÷ 取得額。
        </p>
        <p>
          いまの値段での利回りは、1 年の{income}
          {counts && 'と優待'} ÷ いまの評価額。
        </p>
        {counts && (
          <p>
            優待は、入力した額と、使う前提の額で計算した目安です。買値か値段のない持ち分は、その株数の分の優待も外しています。
          </p>
        )}
        {income !== '配当' && <p>債券は、満期が近くても、利率どおりの 1 年分で計算します。</p>}
        <p>どちらも税を引く前で、全体は、合計どうしで割っています。</p>
      </div>
    </Frame>
  );
}

/** 2 つの利回りの帯 */
function YieldTotals({
  total: { onCost, onValue },
  basis,
  children,
}: {
  /** どちらの数か。優待の記録がなければ null */
  basis: string | null;
  total: Pick<DividendRow['total'], 'onCost' | 'onValue'>;
  children: ReactNode;
}) {
  return (
    <div className="yield-totals">
      <dl className="totals">
        <div>
          <dt>取得額での利回り</dt>
          <dd>{yieldText(onCost)}</dd>
        </div>
        <div>
          <dt>いまの値段での利回り</dt>
          <dd>{yieldText(onValue)}</dd>
        </div>
      </dl>
      {basis && <p>{basis}</p>}
      {children}
    </div>
  );
}

function YieldLine({
  row: { entry, lots, total, shown, isCounted, benefits, share },
  counts,
  navigation,
}: {
  row: YieldRow;
  counts: boolean;
  navigation: Props['navigation'];
}) {
  const hidden = useAmountsHidden();
  return (
    <tr>
      <th scope="row">
        <navigation.Link to={productPath(entry.id)}>{calledName(entry.product)}</navigation.Link>
        <span>
          {lots.length > 0 ? (
            <>
              1 年 <Amount value={total.yearly} />
            </>
          ) : (
            '配当の予定なし'
          )}
        </span>
        <span>
          {counts && benefits.yen > 0 && (
            <>
              優待 <BenefitYen yen={benefits.yen} />
            </>
          )}
        </span>
      </th>
      <td>{yieldText(shown.onCost)}</td>
      <td>{yieldText(shown.onValue)}</td>
      {!hidden && <td className="yield-share">{isCounted ? shareText(share) : 'まだ'}</td>}
    </tr>
  );
}

/** 高配当の銘柄を、まとめて選ぶ */
export function HighDividendScreen({
  library,
  state,
  navigation,
  writable,
  today,
  search,
}: Props & Pick<ScreenProps, 'writable'>) {
  const shown = useShown();
  const { rates } = useRatesFor(state.entries);
  const choices = useMemo(() => highChoices(state, today, rates), [state, today, rates]);
  const narrowed = useNarrowing(library, state, search);
  const { keeps, isNarrowed } = narrowed;
  // 印を替えた後でしぼっても保存できるように、`choices` からは外さない
  const shownChoices = useMemo(
    () => choices.filter(({ entry }) => isKept(entry.product, keeps)),
    [choices, keeps],
  );
  const { canChoose, counts } = benefitChoice(state);
  /** 替えたものだけ。ほかの端末で変わったものを、前の印で上書きしない */
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  const back = () => {
    navigation.goBack(YIELDS_PATH);
  };
  const form = useEntryForm({
    mistakes: {},
    check: () => null,
    disabled: !writable,
    problemText,
    save: async (): Promise<WriteProblem | null> => {
      for (const { entry, isHigh } of choices) {
        const next = changes.get(entry.id);
        if (next === undefined || next === isHigh) continue;
        // 記録は 1 つずつ別なので、途中で断られたら、済んだ分は残して伝える
        const problem = await library.entries.setHighDividend(entry.id, next);
        if (problem) return problem;
      }
      if (shown()) back();
      return null;
    },
  });
  return (
    <EntryScreen title="高配当の銘柄を選ぶ" form={form} disabled={!writable} onBack={back}>
      <p className="aside">印を付けた銘柄だけで、全体の利回りを出します。</p>
      {canChoose && <p className="aside">ここの利回りは、{basisText(counts)}です。</p>}
      <ActiveConditions narrowed={narrowed} text="しぼった銘柄だけを出しています。" />
      {shownChoices.length > 0 ? (
        <div className="high-choices">
          {shownChoices.map(({ entry, isHigh, onCost, isPlanned, hasBenefits }) => (
            <label key={entry.id} className="check-row">
              <input
                type="checkbox"
                checked={changes.get(entry.id) ?? isHigh}
                onChange={({ target }) => {
                  setChanges((all) => new Map(all).set(entry.id, target.checked));
                }}
              />
              <span>
                <strong>{calledName(entry.product)}</strong>
                <span className="aside">
                  {[
                    typeName(entry.product.asset),
                    isPlanned
                      ? onCost !== undefined &&
                        `取得額で ${yieldText(onCost)}${hasBenefits ? '（優待も入れて）' : ''}`
                      : '配当の登録なし',
                  ]
                    .filter(Boolean)
                    .join(SPACE)}
                </span>
              </span>
            </label>
          ))}
        </div>
      ) : (
        state.complete && (
          <p className="text">
            {isNarrowed && choices.length > 0
              ? 'しぼった条件に当てはまる銘柄は、ありません。'
              : '選べる株・ETF・投資信託は、まだありません。'}
          </p>
        )
      )}
    </EntryScreen>
  );
}
