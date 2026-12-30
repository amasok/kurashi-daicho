import {
  accepts,
  type CalendarDate,
  type Cancellation,
  currentPrice,
  daysBetween,
  type Deadline,
  deadlinesOf,
  historyOf,
  isKnownFormat,
  kindOf,
  linkHost,
  type ListedDeadline,
  nextDueOn,
  noticeDaysOf,
  oneLine,
  paidEstimate,
  type Payment,
  type Warranty,
  warrantyGroups,
} from '@torisetsu/domain/library';
import { CURRENCIES } from '@torisetsu/domain/rates';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { renewalPayment } from '../application/entry-input.ts';
import { isDisposed, type ProductEntry } from '../application/state.ts';
import { Amount } from './amount.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { LoanFigures } from './loan.tsx';
import { dateText, daysLeftText, deadlineDetail } from './messages.ts';
import { deadlinePath, historyPath, type Navigation, paymentPath } from './navigation.ts';
import { NoticePanel } from './notice.tsx';
import { PaymentRateNote, PriceInYen } from './payment-currency.tsx';
import { PricePanel } from './payment-form.tsx';
import { Icon } from './pictures.tsx';
import { RenewPanel } from './renew.tsx';

export type SectionProps = Pick<ScreenProps, 'library' | 'navigation'> & {
  entry: ProductEntry;
  today: CalendarDate;
  disabled: boolean;
  /** 「見るだけ」の保管庫のもの。押せないボタンも出さない */
  viewOnly: boolean;
};

/** 見出しと、右の端に置くもの */
export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="section-head">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** `deadlines` か保証のもの。「いつまで持つか」は、配当の所に、満期は、債券の所に出す */
export type DatedDeadline = ListedDeadline & { readonly item: 'deadline' | 'warranty' };
const isDated = (deadline: ListedDeadline): deadline is DatedDeadline =>
  deadline.item === 'deadline' || deadline.item === 'warranty';

/** 期限と保証。手放したものは、日付だけを見せる。「保証」のまとまりが出ていれば、保証の期限はそこで見せる */
export function Deadlines(props: SectionProps) {
  const { entry, today, disabled, navigation } = props;
  const { product } = entry;
  /** 更新した期限と、次の日付 */
  const [renewed, setRenewed] = useState<string | null>(null);
  const isGrouped = warrantyGroups(product).length > 0;
  const deadlines = deadlinesOf(product)
    .filter(isDated)
    .filter(({ item }) => item === 'deadline' || !isGrouped)
    .map((deadline) => ({ ...deadline, dueOn: nextDueOn(deadline, today) }))
    .sort((a, b) => {
      const isOver = ({ action, dueOn }: ListedDeadline) => action === 'end' && dueOn < today;
      return (
        Number(isOver(a)) - Number(isOver(b)) ||
        a.dueOn.localeCompare(b.dueOn) ||
        a.name.localeCompare(b.name, 'ja')
      );
    });
  const isWaiting =
    !isGrouped && product.warranties.length > 0 && product.purchasedOn === undefined;
  return (
    <section className="section" aria-label="期限">
      <SectionHead title="期限">
        {!disabled && !isDisposed(entry) && (
          <navigation.Link to={deadlinePath(entry.id)} className="section-action">
            期限を足す
          </navigation.Link>
        )}
      </SectionHead>
      <Done text={renewed} />
      {deadlines.map((deadline) => {
        const list: readonly (Deadline | Warranty)[] =
          (deadline.item === 'deadline' ? product.deadlines : product.warranties) ?? [];
        const seen = list.find(({ id }) => id === deadline.id);
        return (
          seen && (
            <DeadlineCard
              key={deadline.id}
              {...props}
              deadline={deadline}
              seen={seen}
              onRenewed={(dueOn) => {
                setRenewed(`次の${oneLine(deadline.name)}は ${dateText(dueOn)} です。`);
              }}
            />
          )
        );
      })}
      {deadlines.length === 0 && (
        <p className="aside">
          {isWaiting
            ? '購入日を入れると、保証の期限が出ます。'
            : `${isGrouped ? '保証のほかの' : ''}期限は、まだありません。`}
        </p>
      )}
    </section>
  );
}

function DeadlineCard({
  library,
  navigation,
  entry,
  today,
  disabled,
  viewOnly,
  deadline,
  seen,
  onRenewed,
}: SectionProps & {
  /** 自動で続くものの日付は、次の日にしてある */
  deadline: DatedDeadline;
  seen: Deadline | Warranty;
  onRenewed: (dueOn: CalendarDate) => void;
}) {
  const { id, item, action, dueOn } = deadline;
  const name = oneLine(deadline.name);
  const [card, panel, setPanel] = usePanel<'renew' | 'notice'>();
  const disposed = isDisposed(entry);
  const days = daysBetween(today, dueOn);
  const isOver = action === 'end' && days < 0;
  const close = () => {
    setPanel(null);
  };
  return (
    <div ref={card} className="deadline" data-soon={!disposed && action === 'renew' && days <= 30}>
      <div className="deadline-head">
        <h3>{name}</h3>
        {!disposed && <strong>{isOver ? '終わりました' : daysLeftText(days)}</strong>}
      </div>
      <p className="deadline-date">{dateText(dueOn)}</p>
      {!disposed && !isOver && (
        <p className="aside">{deadlineDetail(deadline, noticeDaysOf(entry.product, deadline))}</p>
      )}
      {!disposed && !viewOnly && panel === null && (
        <div className="deadline-actions">
          {action === 'renew' && (
            <button
              type="button"
              data-panel="renew"
              className="button button-main button-small"
              aria-label={`${name}を更新した`}
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) setPanel('renew');
              }}
            >
              更新した
            </button>
          )}
          {!isOver && (
            <button
              type="button"
              data-panel="notice"
              className="button button-small"
              aria-label={`${name}のお知らせ`}
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) setPanel('notice');
              }}
            >
              <Icon name="bell" size={20} />
              お知らせ
            </button>
          )}
          {item === 'deadline' && !disabled && (
            <navigation.Link
              to={deadlinePath(entry.id, id)}
              className="section-action"
              aria-label={`${name}を直す`}
            >
              直す
            </navigation.Link>
          )}
        </div>
      )}
      {panel === 'renew' && 'dueOn' in seen && (
        <RenewPanel
          // 開いている間に、ほかで更新されるか金額が変わったら、新しいものから計算し直す
          key={JSON.stringify([seen, renewalPayment(entry.product, id, today)])}
          {...{ library, entry, today, disabled }}
          deadline={seen}
          onClose={close}
          onDone={(next) => {
            setPanel(null, { returns: false });
            onRenewed(next);
          }}
        />
      )}
      {panel === 'notice' && (
        <NoticePanel
          key={JSON.stringify(seen)}
          {...{ library, entry, deadline, seen, disabled }}
          onClose={close}
        />
      )}
    </div>
  );
}

/** 小さな入力の枠を 1 つだけ開き、閉じたら、開いたボタン (`data-panel`) へフォーカスを戻す */
export function usePanel<Name extends string>() {
  const [panel, setPanel] = useState<Name | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const returning = useRef<Name | null>(null);
  useEffect(() => {
    if (panel !== null || returning.current === null) return;
    card.current?.querySelector<HTMLButtonElement>(`[data-panel='${returning.current}']`)?.focus();
    returning.current = null;
  }, [panel]);
  const change = (next: Name | null, { returns = true } = {}) => {
    returning.current = next === null && returns ? panel : null;
    setPanel(next);
  };
  return [card, panel, change] as const;
}

/** 更新したか、買った結果。押したボタンは消えるので、フォーカスをここへ移す */
export function Done({
  text,
  Tick,
}: {
  text: string | null;
  /** 「やった」の結果にだけ付ける、チェックの印 */
  Tick?: Navigation['Tick'] | undefined;
}) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (text !== null) notice.current?.focus();
  }, [text]);
  return (
    <div role="status">
      {text !== null && (
        <p ref={notice} tabIndex={-1} className="note">
          {Tick && <Tick />}
          {text}
        </p>
      )}
    </div>
  );
}

/** 続く支払い。金額は、記録から求める */
export function Payments(props: SectionProps) {
  const { entry, disabled, navigation, today } = props;
  const { product } = entry;
  const { payments = [] } = product;
  const canAdd = !disabled && !isDisposed(entry) && accepts(kindOf(product), 'payments');
  if (payments.length === 0 && !canAdd) return null;
  const paid = payments.some((payment) =>
    CURRENCIES.some((currency) => paidEstimate(product, payment, today, currency) > 0),
  );
  return (
    <section className="section" aria-label="お金">
      <SectionHead title="お金">
        {canAdd && (
          <navigation.Link to={paymentPath(entry.id)} className="section-action">
            支払いを足す
          </navigation.Link>
        )}
      </SectionHead>
      {payments.map((payment) => (
        <PaymentCard key={payment.id} {...props} payment={payment} />
      ))}
      {payments.length === 0 && <p className="aside">続く支払いは、まだありません。</p>}
      <PaymentRateNote product={product} today={today} />
      {paid && <p className="aside">「これまで」は、入れた金額からの目安です。</p>}
    </section>
  );
}

function PaymentCard({
  library,
  navigation,
  entry,
  today,
  disabled,
  viewOnly,
  payment,
}: SectionProps & { payment: Payment }) {
  const { product } = entry;
  const [card, panel, setPanel] = usePanel<'price'>();
  const name = oneLine(payment.name);
  const price = currentPrice(product, payment.id, today);
  const paid = CURRENCIES.flatMap((currency) => {
    const value = paidEstimate(product, payment, today, currency);
    return value > 0 ? [{ currency, value }] : [];
  });
  const isKnown = isKnownFormat(product);
  const amounts = historyOf(product)
    .filter(({ paymentId, amount }) => isKnown && paymentId === payment.id && amount !== undefined)
    .reverse();
  const canEdit = !disabled && !isDisposed(entry);
  const { stoppedOn } = payment;
  return (
    <div className="payment" ref={card}>
      <dl className="figures">
        <div>
          <dt>{name}</dt>
          <dd>
            {price ? (
              <>
                <strong>
                  <Amount value={price.amount} every={price.every} currency={price.currency} />
                </strong>
                <span>
                  <PriceInYen price={price} today={today} />
                </span>
              </>
            ) : isKnown ? (
              'まだありません'
            ) : (
              'アプリを新しくすると出ます'
            )}
          </dd>
        </div>
        {paid.length > 0 && (
          <div>
            <dt>これまで</dt>
            <dd>
              {paid.map((each) => (
                <strong key={each.currency}>
                  約 <Amount {...each} />
                </strong>
              ))}
            </dd>
          </div>
        )}
      </dl>
      {stoppedOn !== undefined && (
        <p className="aside">
          {dateText(stoppedOn)}に{stoppedOn > today ? '止めます' : '止めました'}。
        </p>
      )}
      <LoanFigures {...{ product, payment, today, canEdit }} />
      <ul className="rows">
        {amounts.map(({ id, on, amount = 0, currency, every }) => (
          <HistoryRow
            key={id}
            to={canEdit ? historyPath(entry.id, id) : null}
            Link={navigation.Link}
            title={`${dateText(on)}から`}
            amount={<Amount value={amount} every={every} currency={currency} />}
            isNamed
          />
        ))}
      </ul>
      {!isDisposed(entry) && !viewOnly && panel === null && (
        <div className="deadline-actions">
          <button
            type="button"
            className="button button-small"
            data-panel="price"
            aria-label={`${name}の金額が変わった`}
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) setPanel('price');
            }}
          >
            金額が変わった
          </button>
          {canEdit && (
            <navigation.Link
              to={paymentPath(entry.id, payment.id)}
              className="section-action"
              aria-label={`${name}の支払いを直す`}
            >
              支払いを直す
            </navigation.Link>
          )}
        </div>
      )}
      {panel === 'price' && (
        <PricePanel
          {...{ library, entry, payment, today, disabled }}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
    </div>
  );
}

/** 記録の 1 行。直せるときは、押すと直す画面へ移る */
export function HistoryRow({
  to,
  Link,
  title,
  details = [],
  amount,
  isNamed = false,
  mark,
}: {
  to: string | null;
  Link: SectionProps['navigation']['Link'];
  title: string;
  details?: readonly ReactNode[];
  amount?: ReactNode;
  /** 押すと直せることを、文で出す */
  isNamed?: boolean;
  /** 左の端に置く絵 */
  mark?: ReactNode;
}) {
  const row = (
    <>
      {mark}
      <div>
        <strong>{title}</strong>
        {details.map((detail, index) => (
          <span key={index}>{detail}</span>
        ))}
      </div>
      {amount && <strong className="row-amount">{amount}</strong>}
    </>
  );
  return (
    <li>
      {to === null ? (
        row
      ) : (
        <Link to={to}>
          {row}
          {isNamed ? <span className="row-hint">直す</span> : <Icon name="forward" size={20} />}
        </Link>
      )}
    </li>
  );
}

/**
 * 更新の記録。新しいものから。続く支払いの金額だけの記録は、「お金」に出す。
 * 支払いのほうが、ほかの端末で消えていたら、消せるようにここに出す
 */
export function Renewals({ entry, navigation, disabled }: SectionProps) {
  const { product } = entry;
  const isKnown = isKnownFormat(product);
  const renewals = historyOf(product)
    .filter(
      ({ deadlineId, paymentId }) =>
        deadlineId !== undefined ||
        !(product.payments ?? []).some((payment) => payment.id === paymentId),
    )
    .reverse();
  if (renewals.length === 0) return null;
  const canEdit = !disabled && !isDisposed(entry);
  const nameOf = (id: string | undefined, paymentId: string | undefined) => {
    if (id === undefined) return paymentId === undefined ? '記録' : '消した支払いの金額';
    const name = product.deadlines?.find((deadline) => deadline.id === id)?.name;
    return name === undefined ? '消した期限を更新' : `${oneLine(name)}を更新`;
  };
  return (
    <section className="section" aria-label="更新の記録">
      <SectionHead title="更新の記録" />
      <ul className="rows">
        {renewals.map(
          ({ id, on, deadlineId, paymentId, previousDueOn, amount, currency, note }) => (
            <HistoryRow
              key={id}
              to={canEdit ? historyPath(entry.id, id) : null}
              Link={navigation.Link}
              title={nameOf(deadlineId, paymentId)}
              details={[
                dateText(on),
                ...(note === undefined ? [] : [note]),
                ...(previousDueOn === undefined ? [] : [`前の期限 ${dateText(previousDueOn)}`]),
              ]}
              amount={
                isKnown && amount !== undefined && <Amount value={amount} currency={currency} />
              }
            />
          ),
        )}
      </ul>
    </section>
  );
}

/** 解約のしかた。契約でなくても、入っていれば見せる */
export function CancellationNote({
  cancellation,
  viewOnly,
}: {
  cancellation: Cancellation | undefined;
  viewOnly: boolean;
}) {
  const { web, url, phone, fee, note } = cancellation ?? {};
  const host = url === undefined ? undefined : linkHost(url);
  const texts = [
    ['電話', phone],
    ['違約金', fee],
    ['メモ', note],
  ] as const;
  return (
    <section className="section" aria-label="解約のしかた">
      <SectionHead title="解約のしかた" />
      {cancellation === undefined ? (
        <p className="aside">
          まだ入れていません。{!viewOnly && '「編集」から入れておくと、やめるときに迷いません。'}
        </p>
      ) : (
        <dl className="figures figures-written">
          {(web !== undefined || host !== undefined) && (
            <div>
              <dt>Web で</dt>
              <dd>
                {web !== undefined && (web ? 'できる' : 'できない')}
                {host !== undefined && (
                  <a href={url} target="_blank" rel="noopener noreferrer" className="site-link">
                    <Icon name="link" size={20} />
                    <span>{host}</span>
                    <span className="visually-hidden">新しいタブで開きます</span>
                  </a>
                )}
              </dd>
            </div>
          )}
          {texts.map(
            ([name, text]) =>
              text !== undefined && (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd className="written">{text}</dd>
                </div>
              ),
          )}
        </dl>
      )}
    </section>
  );
}
