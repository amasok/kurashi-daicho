import {
  type CalendarDate,
  careSpending,
  fuelSpending,
  isInUsd,
  oneLine,
  type Spending,
  supplySpending,
  toYen,
} from '@torisetsu/domain/library';
import { latestRate } from '@torisetsu/domain/rates';
import { type ReactNode, useMemo } from 'react';
import {
  type ChangeRow,
  dollarPayments,
  hasAssets,
  hasPayments,
  type ListItem,
  listMoney,
  type PayingRow,
} from '../application/lists.ts';
import { shownVaultOf, vaultOf } from '../application/state.ts';
import { AboutYen, Amount, useAmountsHidden } from './amount.tsx';
import { AssetMoney } from './asset-money.tsx';
import type { AssetSearch } from './asset-filter.tsx';
import { VaultFilter } from './filters.tsx';
import { calledName, dateText } from './messages.ts';
import type { MoneyChoice } from './money-choice.ts';
import { historyPath, monthPath, productPath } from './navigation.ts';
import { Heading } from './parts.tsx';
import { CARD_NOTE, priceShown } from './payment-currency.tsx';
import { Icon } from './pictures.tsx';
import { RateNote, useUsdRates } from './rates.tsx';
import { Receiving, type TopPaneProps } from './top-pane.tsx';

interface MoneyProps {
  /** 選んだ保管庫の、使っているもの */
  readonly shown: readonly ListItem[];
  readonly today: CalendarDate;
}

const VIEWS = [
  ['payments', '支払い'],
  ['assets', '資産'],
] as const;

/** お金。支払いと資産を切り替える。資産がなければ、支払いだけを出す */
export function MoneyPane({
  shown,
  today,
  search,
  Sheet,
  choice,
  onChoice,
  ...pane
}: TopPaneProps &
  MoneyProps & {
    search: AssetSearch;
    /** 狭い画面で、しぼる条件を開くシート */
    Sheet: TopPaneProps['navigation']['Sheet'] | undefined;
    choice: MoneyChoice;
    onChoice: (choice: MoneyChoice) => void;
  }) {
  const { library, state, items, online, bars, notice } = pane;
  // 絞り込みでは消さない
  const canSwitch = useMemo(() => hasAssets(state.entries), [state.entries]);
  const first = useMemo(
    () => (hasPayments(state.entries) ? 'payments' : 'assets'),
    [state.entries],
  );
  const view = canSwitch ? (choice.view ?? first) : 'payments';
  return (
    <>
      <header className="list-header">
        <Heading className="top-title">お金</Heading>
      </header>
      {bars}
      <div className="notices">
        <div role="status">{notice && <p className="note">{notice}</p>}</div>
        <Receiving
          state={state}
          online={online}
          onRetry={() => {
            void library.sync({ resend: true });
          }}
        />
      </div>
      {canSwitch && (
        <div className="view-switch" role="group" aria-label="お金の種類">
          {VIEWS.map(([each, text]) => (
            <button
              key={each}
              type="button"
              aria-pressed={each === view}
              onClick={() => {
                onChoice({ ...choice, view: each });
              }}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      <VaultFilter
        state={state}
        items={items}
        onChoose={(shownVault) => {
          library.prefer({ shownVault });
        }}
      />
      {view === 'assets' ? (
        <AssetMoney
          pane={pane}
          today={today}
          search={search}
          Sheet={Sheet}
          way={choice.way}
          onWay={(way) => {
            onChoice({ ...choice, way });
          }}
          mapsCash={choice.mapsCash}
          onMapsCash={(mapsCash) => {
            onChoice({ ...choice, mapsCash });
          }}
        />
      ) : (
        <Payments pane={pane} shown={shown} today={today} />
      )}
    </>
  );
}

/** 続く支払いの合計と、払っているものと、金額が変わった記録 */
function Payments({ shown, today, pane }: MoneyProps & { pane: TopPaneProps }) {
  const { state } = pane;
  const vaultId = shownVaultOf(state)?.id;
  const paid = useMemo(() => {
    const products = state.entries
      .filter((entry) => vaultId === undefined || entry.vaultId === vaultId)
      .map(({ product }) => product);
    return {
      supply: supplySpending(products, today),
      care: careSpending(products, today),
      fuel: fuelSpending(products, today),
    };
  }, [state.entries, today, vaultId]);
  const isInDollars = useMemo(() => dollarPayments(shown, today) > 0, [shown, today]);
  const { status, rates } = useUsdRates(isInDollars);
  const rate = isInDollars ? latestRate(rates, today) : undefined;
  const { monthly, yearly, paying, changes, unknown, dollars } = useMemo(
    () => listMoney(shown, today, rate?.sen),
    [shown, today, rate?.sen],
  );
  const isReady = state.complete && (!isInDollars || status !== 'waiting');
  return (
    <>
      {/* 受け取り終わるまでは、途中の額を合計として見せない。レートを読めないときも同じ。額の分からないものだけのときも、0 円と見せない */}
      {isReady &&
        monthly !== undefined &&
        yearly !== undefined &&
        (paying.length > 0 || unknown === 0) && (
          <dl className="totals">
            <div>
              <dt>毎月あたり</dt>
              <dd>{dollars > 0 ? <AboutYen value={monthly} /> : <Amount value={monthly} />}</dd>
            </div>
            <div>
              <dt>1 年あたり</dt>
              <dd>{dollars > 0 ? <AboutYen value={yearly} /> : <Amount value={yearly} />}</dd>
            </div>
          </dl>
        )}
      <div className="list">
        <ul className="rows">
          <li>
            <pane.navigation.Link to={monthPath()}>
              <div>
                <strong>今月のまとめ</strong>
                <span>支払い・期限などを、月ごとに見る</span>
              </div>
              <Icon name="forward" size={20} />
            </pane.navigation.Link>
          </li>
        </ul>
        {isReady && isInDollars && (
          <div className="stack-tight">
            {rate ? (
              <RateNote rate={rate} today={today}>
                {CARD_NOTE}
              </RateNote>
            ) : (
              <p className="aside">
                ドル円のレートを読めなかったので、ドルの支払い {dollars}{' '}
                つを円にできず、合計を出していません。
              </p>
            )}
          </div>
        )}
        {state.complete && paid.supply && <Spent title="消耗品（実績）" spending={paid.supply} />}
        {state.complete && paid.care && <Spent title="メンテ（実績）" spending={paid.care} />}
        {state.complete && paid.fuel && <Spent title="給油（実績）" spending={paid.fuel} />}
        <section aria-label="払っているもの">
          <h2>払っているもの</h2>
          {state.complete && unknown > 0 && (
            <p className="aside">
              金額の分からない支払いが {unknown} つあり、
              {paying.length > 0 && '合計に入れていません。'}
              アプリを新しくすると出ます。
            </p>
          )}
          {paying.length > 0 ? (
            <ul className="items">
              {paying.map((row) => (
                <PayingItem key={row.entry.id} row={row} pane={pane} />
              ))}
            </ul>
          ) : (
            state.complete &&
            unknown === 0 && (
              <p className="aside">
                {shownVaultOf(state)
                  ? 'この保管庫には、いま払っているものがありません。'
                  : hasPayments(state.entries)
                    ? 'いま払っているものはありません。'
                    : 'まだありません。契約を登録すると、合計が出ます。'}
              </p>
            )
          )}
        </section>
        {changes.length > 0 && (
          <section aria-label="金額が変わった記録">
            <h2>金額が変わった記録</h2>
            <ul className="rows">
              {changes.map((change, index) => (
                <ChangeItem key={index} change={change} pane={pane} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

/** 消耗品か、メンテか、給油に払った額の平均。これから払う決まった額ではないので、上の合計には足さない */
function Spent({
  title,
  spending: { monthly, months, unpriced = 0 },
}: {
  title: string;
  /** `unpriced` は、金額が分からなくて、平均に入れていない記録の数 */
  spending: Spending & { readonly unpriced?: number };
}) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <p className="spending">
        月あたり{' '}
        <strong className="whole">
          <Amount value={monthly} />
        </strong>
      </p>
      <p className="aside">
        {months === 1 ? 'この 1 か月に払った額' : `直近 ${String(months)} か月に払った額の平均`}
        です。上の「毎月あたり」と「1 年あたり」には足していません。
        {unpriced > 0 && `金額のない記録 ${String(unpriced)} 回は、入っていません。`}
      </p>
    </section>
  );
}

/** 1 つの記録。支払いが 2 つ以上なら、合計の下に内訳を並べる */
function PayingItem({
  row: { entry, payments, monthly, price, share },
  pane: { navigation, selected },
}: {
  row: PayingRow;
  pane: TopPaneProps;
}) {
  const hidden = useAmountsHidden();
  const [only, ...others] = payments;
  const isGroup = others.length > 0;
  const hasDollars = payments.some(isInUsd);
  const inMonth =
    monthly === undefined ? undefined : hasDollars ? (
      <AboutYen value={toYen(monthly)} />
    ) : (
      <Amount value={toYen(monthly)} />
    );
  const total = price ? (
    <>
      <Whole>
        <Amount {...priceShown(price)} />
      </Whole>
      {inMonth && (hasDollars || price.every !== 1) && (
        <Whole>
          （{price.every !== 1 && '月あたり '}
          {inMonth}）
        </Whole>
      )}
    </>
  ) : inMonth ? (
    <Whole>月あたり {inMonth}</Whole>
  ) : (
    <Whole>合計は、レートを読めたら出ます</Whole>
  );
  return (
    <li>
      <navigation.Link
        to={productPath(entry.id)}
        aria-current={entry.id === selected ? 'page' : undefined}
      >
        <span className="item-text">
          <strong>{calledName(entry.product)}</strong>
          <span className={isGroup ? 'paying-total' : undefined}>
            {`${isGroup ? '合計' : oneLine(only?.payment.name ?? '')}\u3000`}
            {total}
          </span>
          {/* 長さから金額の割合が分かるので、隠している間は出さない */}
          {!hidden && share !== undefined && (
            <span className="meter" aria-hidden="true">
              <span style={{ width: `${String(share * 100)}%` }} />
            </span>
          )}
          {isGroup && (
            <span className="breakdown">
              <span className="visually-hidden">内訳</span>
              {payments.map((each) => (
                <span key={each.payment.id} className="breakdown-row">
                  <span>{oneLine(each.payment.name)}</span>{' '}
                  <Whole>
                    <Amount {...priceShown(each)} />
                  </Whole>
                </span>
              ))}
            </span>
          )}
        </span>
        <Icon name="forward" size={20} />
      </navigation.Link>
    </li>
  );
}

/** 前の金額と、いまの金額と、その差。周期か通貨も変わっていれば、差は比べられないので、周期を添える */
function ChangeItem({
  change: { entry, id, payment, on, amount, currency, every, previous, difference },
  pane: { state, navigation, writable },
}: {
  change: ChangeRow;
  pane: TopPaneProps;
}) {
  // 見るだけの保管庫のものなど、直せないときは、詳細を見せる
  const canEdit = writable && entry.locked === null && vaultOf(state, entry)?.canChange !== false;
  const isSwitched = currency !== previous.currency;
  const cycle = (months: number) => (every !== previous.every ? months : undefined);
  return (
    <li>
      <navigation.Link to={canEdit ? historyPath(entry.id, id) : productPath(entry.id)}>
        <div>
          <strong>{calledName(entry.product)}</strong>
          <span>
            {`${oneLine(payment.name)}\u3000`}
            <Whole>{dateText(on)}から</Whole>
          </span>
          {difference !== undefined && (
            <span>
              <Amount value={Math.abs(difference)} currency={currency} />
              {difference > 0 ? 'の値上げ' : 'の値下げ'}
            </span>
          )}
          {isSwitched && (
            <span>{currency === 'usd' ? '円からドルに替えた' : 'ドルから円に替えた'}</span>
          )}
        </div>
        <strong className="row-amount">
          <Whole>
            <Amount {...priceShown(previous)} every={cycle(previous.every)} /> →
          </Whole>{' '}
          <Whole>
            <Amount value={amount} every={cycle(every)} currency={currency} />
          </Whole>
        </strong>
        <Icon name="forward" size={20} />
      </navigation.Link>
    </li>
  );
}

/** 金額や日付を、途中で折り返さない */
const Whole = ({ children }: { children: ReactNode }) => <span className="whole">{children}</span>;
