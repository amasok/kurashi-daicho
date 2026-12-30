import {
  type CalendarDate,
  loanEstimate,
  type LoanProblem,
  type Payment,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import type { LoanInput } from '../application/entry-input.ts';
import { rateText } from '../application/price.ts';
import type { ProductEntry } from '../application/state.ts';
import { Amount } from './amount.tsx';
import { AmountField, DateField, type EntryForm, TextField } from './fields.tsx';
import { dateText, monthText } from './messages.ts';

const PROBLEMS: Record<LoanProblem, string> = {
  broken: '「支払いを直す」で、ローンの残高と金利を確かめてください。',
  future: '残高の日が、まだ来ていません。「支払いを直す」で確かめてください。',
  'no-price': '「金額が変わった」で返済額を入れると、元金と利息の目安が出ます。',
  dollars:
    'ローンの計算は円だけです。金額を円で入れ直すか、「支払いを直す」でローンの欄を空にしてください。',
  'not-decreasing':
    '返済額が利息以下で、残りが減らない計算です。返済額・ローンの残高・金利を確かめてください。',
  'too-many-rounds': '「支払いを直す」で、ローンの残高を新しいものにしてください。',
};

/** 畳んでおく、ローンの残高と金利の欄 */
export function LoanFields({
  field,
  loan,
  isOpen,
  today,
  onChange,
}: {
  field: EntryForm['field'];
  loan: LoanInput;
  /** はじめから開いておくか */
  isOpen: boolean;
  today: CalendarDate;
  onChange: (loan: LoanInput) => void;
}) {
  const [latest] = useState(() => (loan.on > today ? loan.on : today));
  const set = (part: Partial<LoanInput>) => {
    onChange({ ...loan, ...part });
  };
  return (
    <details className="more-fields" open={isOpen}>
      <summary>ローンの返済なら</summary>
      <div className="stack">
        <p className="aside">
          銀行の返済予定表を見て入れると、元金と利息と残りの目安が出ます。金利が変わったとき、繰り上げて返したときは、新しい残高と金利に直します。返済の日は、金額の「いつから」の日から数えます。
        </p>
        <AmountField
          {...field('balance')}
          label="ローンの残高"
          value={loan.balance}
          onChange={(balance) => {
            set({ balance });
          }}
        />
        <DateField
          {...field('balanceOn')}
          label="いつの残高か"
          hint="返済した後の残高なら、その返済の日を入れます。"
          // 前から入っている先の日は、触らなければ断らない
          max={latest}
          value={loan.on}
          onChange={(on) => {
            set({ on });
          }}
        />
        <TextField
          {...field('rate')}
          label="金利（年 %）"
          inputMode="decimal"
          placeholder="1.3"
          value={loan.rate}
          onChange={(rate) => {
            set({ rate });
          }}
        />
        <p className="aside">ローンでなくなったら、3 つとも空にします。</p>
      </div>
    </details>
  );
}

/** 次の返済の日。ローンでないか、計算できなければ undefined */
export function nextRepayment(
  product: ProductEntry['product'],
  payment: Payment,
  today: CalendarDate,
): CalendarDate | undefined {
  const estimate = loanEstimate(product, payment, today);
  return estimate?.status === 'repaying' ? estimate.next.on : undefined;
}

/** 次の返済の元金と利息と、残りの目安 */
export function LoanFigures({
  product,
  payment,
  today,
  canEdit,
}: {
  product: ProductEntry['product'];
  payment: Payment;
  today: CalendarDate;
  canEdit: boolean;
}) {
  const estimate = loanEstimate(product, payment, today);
  if (!estimate) return null;
  if (estimate.status === 'unknown') {
    // 直せないときに、直し方だけを見せない
    return canEdit ? <p className="aside">{PROBLEMS[estimate.problem]}</p> : null;
  }
  if (estimate.status === 'finished') {
    return (
      <p className="aside">
        {estimate.endedOn
          ? `ローンは、計算の上では ${monthText(estimate.endedOn)}に返し終わっています。`
          : 'ローンの残りはありません。'}
      </p>
    );
  }
  const { balance } = estimate;
  if (estimate.status === 'stopped') {
    const isStopping =
      product.disposedOn === undefined &&
      payment.stoppedOn !== undefined &&
      payment.stoppedOn > today;
    return (
      <>
        <dl className="figures">
          <Figure
            name={isStopping ? '止めるときの残り' : '止めたときの残り'}
            value={balance}
            isWide
          />
        </dl>
        <Rough loan={payment.loan} />
      </>
    );
  }
  const { next, endsOn } = estimate;
  return (
    <>
      <dl className="figures">
        <Figure name="次の返済の元金" value={next.principal} />
        <Figure name="利息" value={next.interest} />
        <Figure name="残り" value={balance} isWide />
      </dl>
      <p>
        次の返済は {dateText(next.on)}です。
        {endsOn && `このまま返すと ${monthText(endsOn)}に終わります。`}
      </p>
      <Rough loan={payment.loan} />
    </>
  );
}

const Figure = ({
  name,
  value,
  isWide = false,
}: {
  name: string;
  value: number;
  isWide?: boolean;
}) => (
  <div className={isWide ? 'figure-wide' : undefined}>
    <dt>{name}</dt>
    <dd>
      <strong>
        約 <Amount value={value} />
      </strong>
    </dd>
  </div>
);

/** 何から計算したか。エージェントが入れた値も、ここで確かめられる */
const Rough = ({ loan }: { loan: Payment['loan'] }) => (
  <p className="aside">
    {loan && (
      <>
        {dateText(loan.on)}の残高 <Amount value={loan.balance} />
        、年 {rateText(loan.rate)}% から計算しています。
      </>
    )}
    ローンの数字は目安です。端数やボーナス払いなどで、銀行の計算とは少しずれます。
  </p>
);
