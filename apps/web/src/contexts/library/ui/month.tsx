import { type CalendarDate, isInUsd, oneLine, toYen } from '@torisetsu/domain/library';
import { latestRate } from '@torisetsu/domain/rates';
import { createContext, type ReactNode, use, useMemo } from 'react';
import { listPaid, type UnpaidReason } from '../application/dividend-year.ts';
import { hasAssets } from '../application/lists.ts';
import {
  isExact,
  type Month,
  type MonthChange,
  monthChanges,
  type MonthDividends,
  monthDividends,
  monthOf,
  type MonthPayment,
  type MonthPayments,
  monthPayments,
  type MonthTask,
  monthTasks,
  yenOf,
} from '../application/month.ts';
import type { ProductEntry } from '../application/state.ts';
import { namedWithTarget } from '../application/target-names.ts';
import { AboutYen, Amount } from './amount.tsx';
import { ActiveConditions, type AssetSearch } from './asset-filter.tsx';
import { useDividendRows } from './dividend-screens.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, monthText, vaultName } from './messages.ts';
import { MONEY_PATH, monthPath, type Navigation, productPath } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';
import { CARD_NOTE, priceShown } from './payment-currency.tsx';
import { Icon } from './pictures.tsx';
import { RateNote, useUsdRates } from './rates.tsx';
import { useNow, useReminders } from './reminders.tsx';

const SPACE = '\u3000';
const dayText = (on: CalendarDate): string => `${String(Number(on.slice(8)))}日`;

/** 1 か月のまとめ。見るだけで、直すのは、それぞれの記録で行う */
export function MonthScreen({
  library,
  state,
  navigation,
  month: asked,
  today,
  search,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation'> & {
  /** `2027-02` の形。なければ今月 */
  month: string | undefined;
  today: CalendarDate;
  search: AssetSearch;
}) {
  const { Link } = navigation;
  const month = useMemo(() => monthOf(asked, today), [asked, today]);
  const choice = useDividendRows({ library, state, today, search });
  const { listed, chosen, narrowed, rows, rates: assetRates, vault } = choice;
  const { keeps } = narrowed;
  const hasDollars = useMemo(
    () => listed.some(({ product }) => (product.history ?? []).some(isInUsd)),
    [listed],
  );
  const { status, rates } = useUsdRates(hasDollars);
  const rate = hasDollars ? latestRate(rates, today) : undefined;
  const payments = useMemo(
    () => monthPayments(listed, month, today, rate?.sen),
    [listed, month, today, rate?.sen],
  );
  const changes = useMemo(() => monthChanges(listed, month, rate?.sen), [listed, month, rate?.sen]);
  const paid = useMemo(
    () => listPaid(listed, chosen, today, assetRates, keeps),
    [listed, chosen, today, assetRates, keeps],
  );
  const dividends = useMemo(
    () => monthDividends(rows, paid, month, today),
    [rows, paid, month, today],
  );
  const { state: signals, accountId } = useReminders();
  const now = useNow();
  const tasks = useMemo(
    () =>
      monthTasks(
        listed,
        month,
        today,
        signals.enabled ? { accountId, done: signals.done, now } : undefined,
      ),
    [listed, month, today, signals.enabled, signals.done, accountId, now],
  );
  const showsDividends = hasAssets(state.entries) || paid.length > 0;
  const hasPaid =
    dividends.paidRows.length > 0 || dividends.plannedRows.length > 0 || dividends.lacksDollars;
  const showsYen = ({ currency, previous }: MonthChange) => currency !== previous.currency;
  const hasPayments = payments.all.rows.length > 0 || payments.unknown.length > 0;
  const empty = [
    ...(hasPayments ? [] : ['支払い']),
    ...(hasPaid || !showsDividends ? [] : ['配当・分配金']),
    ...(tasks.length > 0 ? [] : ['期限とやること']),
    ...(changes.length > 0 ? [] : ['値段が変わった契約']),
  ];
  return (
    <AllEntries value={state.entries}>
      <BackBar
        title={
          <Heading>
            {month.when === 'now' ? '今月のまとめ' : `${monthText(month.first)}のまとめ`}
          </Heading>
        }
        onBack={() => {
          navigation.goBack(MONEY_PATH);
        }}
      />
      <main className="column screen dividends">
        <MonthSwitch month={month} goTo={navigation.goTo} />
        {/* 受け取り終わるまでと、レートを読み終わるまでは、途中の額を見せない */}
        {state.complete && choice.isReady && (!hasDollars || status !== 'waiting') ? (
          <>
            {vault && <p className="aside">「{vaultName(vault)}」の保管庫の分だけです。</p>}
            {hasPayments && (
              <Payments payments={payments} isNow={month.when === 'now'} Link={Link}>
                {payments.all.rows.some(isInUsd) &&
                  (rate ? (
                    <RateNote rate={rate} today={today}>
                      {CARD_NOTE}
                    </RateNote>
                  ) : (
                    <p className="aside">
                      ドル円のレートを読めなかったので、ドルの支払いを円にできず、合計を出していません。
                    </p>
                  ))}
              </Payments>
            )}
            {showsDividends && (hasPaid || narrowed.isNarrowed || chosen.length > 0) && (
              <section className="section" aria-label="配当・分配金">
                <h2>配当・分配金</h2>
                {chosen.length > 0 && (
                  <p className="aside">「お金」の資産で選んだ人の分だけです。</p>
                )}
                <ActiveConditions narrowed={narrowed} text="しぼった分だけで計算しています。" />
                <Dividends dividends={dividends} Link={Link} />
                {/* 入った分は、その日のレートで円にしてある */}
                {(dividends.plannedRows.length > 0 || dividends.lacksDollars) && choice.rateNote}
              </section>
            )}
            {tasks.length > 0 && (
              <section className="section" aria-label="期限とやること">
                <h2>期限とやること</h2>
                <ul className="rows">
                  {tasks.map((task) => (
                    <TaskRow
                      key={`${task.entry.id} ${task.what} ${task.id}`}
                      task={task}
                      Link={Link}
                    />
                  ))}
                </ul>
              </section>
            )}
            {changes.length > 0 && (
              <section className="section" aria-label="値段が変わった契約">
                <h2>値段が変わった契約</h2>
                <ul className="rows">
                  {changes.map((change) => (
                    <ChangeRow
                      key={`${change.entry.id} ${change.id}`}
                      change={change}
                      Link={Link}
                    />
                  ))}
                </ul>
                {changes.some(showsYen) &&
                  (rate ? (
                    <RateNote rate={rate} today={today}>
                      {CARD_NOTE}
                    </RateNote>
                  ) : (
                    <p className="aside">
                      ドル円のレートを読めなかったので、通貨が替わった契約の差を出していません。
                    </p>
                  ))}
              </section>
            )}
            {empty.length > 0 && (
              <p className="aside">この月の{empty.join('・')}は、ありません。</p>
            )}
            {month.when === 'past' && (
              <p className="aside">過ぎた月の期限とやることは、記録に残っているものだけです。</p>
            )}
          </>
        ) : (
          <p className="aside">受け取っています。</p>
        )}
      </main>
    </AllEntries>
  );
}

/** 前の月と次の月。何度移っても、「戻る」の 1 回で「お金」に戻れるように、履歴は増やさない */
function MonthSwitch({
  month: { first, before, after },
  goTo,
}: {
  month: Month;
  goTo: Navigation['goTo'];
}) {
  const button = (text: string, to: string | undefined) => (
    <button
      type="button"
      className="button button-small"
      aria-disabled={to === undefined}
      onClick={() => {
        if (to !== undefined) goTo(monthPath(to === 'now' ? undefined : to), { replace: true });
      }}
    >
      {text}
    </button>
  );
  return (
    <div className="month-switch" role="group" aria-label="見る月">
      {button('前の月', before)}
      <strong role="status">{monthText(first)}</strong>
      {button('次の月', after)}
    </div>
  );
}

/** 契約の名前に添える対象を引く、すべての記録 */
const AllEntries = createContext<readonly ProductEntry[]>([]);

/** 押すと、その記録を開く行 */
const Row = ({
  entry,
  Link,
  lines,
  children,
}: {
  entry: ProductEntry;
  Link: Navigation['Link'];
  lines: readonly ReactNode[];
  /** 右の端に出すもの */
  children?: ReactNode;
}) => (
  <li>
    <Link to={productPath(entry.id)}>
      <div>
        <strong>{namedWithTarget(entry, use(AllEntries))}</strong>
        {lines.map((line, index) => (
          <span key={index}>{line}</span>
        ))}
      </div>
      {children !== undefined && <strong className="row-amount">{children}</strong>}
      <Icon name="forward" size={20} />
    </Link>
  </li>
);

function Payments({
  payments: { all, past, coming, unknown },
  isNow,
  Link,
  children,
}: {
  payments: MonthPayments;
  isNow: boolean;
  Link: Navigation['Link'];
  /** レートの注意書き */
  children: ReactNode;
}) {
  const sum = ({ rows, total }: MonthPayments['all']) =>
    total !== undefined &&
    (rows.some(isInUsd) ? <AboutYen value={total} /> : <Amount value={total} />);
  const list = (rows: readonly MonthPayment[]) => (
    <ul className="rows">
      {rows.map((row) => (
        <Row
          key={`${row.entry.id} ${row.payment.id} ${row.on}`}
          entry={row.entry}
          Link={Link}
          lines={[`${dayText(row.on)}${SPACE}${oneLine(row.payment.name)}`]}
        >
          <Amount value={row.amount} currency={row.currency} />
          {isInUsd(row) && row.yen !== undefined && (
            <span>
              <AboutYen value={toYen(row.yen)} />
            </span>
          )}
        </Row>
      ))}
    </ul>
  );
  return (
    <section className="section" aria-label="支払い">
      <h2>支払い</h2>
      {all.rows.length > 0 &&
        (all.total !== undefined || (isNow && coming.total !== undefined)) && (
          <dl className="totals asset-totals">
            {all.total !== undefined && (
              <div>
                <dt>この月の合計</dt>
                <dd>{sum(all)}</dd>
              </div>
            )}
            {isNow && coming.total !== undefined && (
              <div>
                <dt>あと（今日から月末まで）</dt>
                <dd>{sum(coming)}</dd>
              </div>
            )}
          </dl>
        )}
      {isNow
        ? (
            [
              ['昨日までの分', past],
              ['これからの分', coming],
            ] as const
          ).map(
            ([title, each]) =>
              each.rows.length > 0 && (
                <section key={title} aria-label={title}>
                  <div className="month-head">
                    <h3>{title}</h3>
                    <strong>{sum(each)}</strong>
                  </div>
                  {list(each.rows)}
                </section>
              ),
          )
        : list(all.rows)}
      {unknown.length > 0 && (
        <section aria-label="額か日の分からない支払い">
          <div className="month-head">
            <h3>額か日の分からない支払い {unknown.length} 件</h3>
          </div>
          <ul className="rows">
            {unknown.map(({ entry, payment }) => (
              <Row
                key={`${entry.id} ${payment.id}`}
                entry={entry}
                Link={Link}
                lines={[oneLine(payment.name), '合計に入れていません']}
              />
            ))}
          </ul>
        </section>
      )}
      {all.rows.length > 0 && (
        <p className="aside">
          記録した「いつから」と払う間隔からの目安です。引き落とされたかどうかは、分かりません。
        </p>
      )}
      {children}
    </section>
  );
}

const REASONS: Record<UnpaidReason, string> = {
  count: 'もらえる日の株数が分かりません',
  rate: '入った日のレートが分かりません',
  share: 'しぼった分がいくらか分かりません',
  past: '入った額の記録がありません',
};

function Dividends({
  dividends: { paid, planned, isAbout, paidRows, plannedRows },
  Link,
}: {
  dividends: MonthDividends;
  Link: Navigation['Link'];
}) {
  return (
    <>
      {paidRows.length > 0 && (
        <section aria-label="入ったもの">
          <div className="month-head">
            <h3>入ったもの</h3>
            <strong>{isAbout ? <AboutYen value={paid} /> : <Amount value={paid} />}</strong>
          </div>
          <ul className="rows">
            {paidRows.map((each) => {
              const { entry, on, recordId, found } = each;
              const lines = [
                // 記録がなければ、`on` は予定の月の終わりの日で、入った日ではない
                recordId === undefined ? '記録がないので、予定からの目安です' : dayText(on),
                ...('reason' in found ? [`${REASONS[found.reason]}。上の額に入れていません`] : []),
              ];
              return (
                <Row key={`${entry.id} ${recordId ?? on}`} {...{ entry, Link, lines }}>
                  {'reason' in found ? undefined : isExact(each) ? (
                    <Amount value={yenOf(each)} />
                  ) : (
                    <AboutYen value={yenOf(each)} />
                  )}
                </Row>
              );
            })}
          </ul>
        </section>
      )}
      {plannedRows.length > 0 && (
        <section aria-label="見込み">
          <div className="month-head">
            <h3>見込み（税引き後の目安）</h3>
            <strong>
              <AboutYen value={planned} />
            </strong>
          </div>
          <ul className="rows">
            {plannedRows.map(({ entry, yen }) => (
              <Row key={entry.id} entry={entry} Link={Link} lines={[]}>
                <AboutYen value={yen} />
              </Row>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function TaskRow({ task, Link }: { task: MonthTask; Link: Navigation['Link'] }) {
  const { entry, name, on, what, doneOn, more = 0 } = task;
  const note = {
    due: '',
    renewed: doneOn === undefined ? '' : `${dateText(doneOn)}に更新`,
    care: '目安',
    cared: 'やった',
    reminder: more > 0 ? `この月に、ほか ${String(more)} 回` : '',
  }[what];
  const line = [dayText(on), ...(name === undefined ? [] : [oneLine(name)])].join(SPACE);
  return <Row entry={entry} Link={Link} lines={[line, ...(note === '' ? [] : [note])]} />;
}

function ChangeRow({
  change: { entry, payment, on, previous, yearly, ...price },
  Link,
}: {
  change: MonthChange;
  Link: Navigation['Link'];
}) {
  const isSwitched = price.currency !== previous.currency;
  return (
    <Row
      entry={entry}
      Link={Link}
      lines={[
        `${dayText(on)}から${SPACE}${oneLine(payment.name)}`,
        <>
          <span className="whole">
            <Amount {...priceShown(previous)} /> →
          </span>{' '}
          <span className="whole">
            <Amount {...priceShown(price)} />
          </span>
        </>,
      ]}
    >
      {yearly && (
        <>
          {isSwitched && `約\u00a0`}
          <Amount value={yearly.amount} currency={yearly.currency} isSigned />
          <span>1 年あたり</span>
        </>
      )}
    </Row>
  );
}
