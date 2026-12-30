import {
  accepts,
  actionOf,
  type CalendarDate,
  currentPrice,
  currentPriceEntry,
  hasDollars,
  isEqual,
  kindOf,
  oneLine,
  type Payment,
} from '@torisetsu/domain/library';
import { type ReactNode, useState } from 'react';
import {
  isBlankLoan,
  paymentInput,
  type PaymentInput,
  paymentMistake,
  type PriceInput,
  priceMistake,
  toPayment,
  toPriceEntry,
} from '../application/entry-input.ts';
import { currencyPart } from '../application/price.ts';
import type { Library } from '../application/library.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Amount } from './amount.tsx';
import { Confirm } from './confirm.tsx';
import {
  DateField,
  EntryPanel,
  EntryScreen,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { LoanFields, nextRepayment } from './loan.tsx';
import { dateText, everyText, problemTextFor } from './messages.ts';
import { historyPath, productPath } from './navigation.ts';
import {
  amountMistake,
  choosesDollars,
  CurrencyField,
  EnteredYen,
  PaymentAmountField,
  priceShown,
} from './payment-currency.tsx';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

const MISTAKES = {
  name: '何の支払いかを入れてください。',
  on: 'いつからかを入れてください。',
  stoppedOn: '止めた日を確かめてください。',
  balance: 'ローンの残高を、「25000000」のように数字だけで入れてください。',
  balanceOn: 'いつの残高かを、今日までの日で入れてください。',
  rate: 'ローンの金利を、「1.3」のように、小数 3 桁までの数字で入れてください。',
};
/** 選べる間隔 (月) */
const CYCLES = [1, 2, 3, 6, 12, 24, 36, 60];
export const cycleOptions = (current: number) =>
  [...new Set([...CYCLES, current])]
    .sort((a, b) => a - b)
    .map((months) => [String(months), everyText(months)] as const);

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  /** null なら足す */
  paymentId: string | null;
  today: CalendarDate;
};

/** 支払いを足すか、直す。金額は記録から求めるので、直すときは「金額が変わった」で足す */
export function PaymentScreen(props: Props) {
  const { entry, state, navigation, paymentId } = props;
  const shown = useShown();
  const found = entry?.product.payments?.find(({ id }) => id === paymentId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (paymentId !== null && !found) {
    return <NotFound text="この支払いは見つかりません" onBack={back} />;
  }
  if (paymentId === null && !accepts(kindOf(entry.product), 'payments')) {
    return <NotFound text="ここには、支払いを入れられません" onBack={back} />;
  }
  return (
    <PaymentForm
      {...props}
      key={JSON.stringify(found)}
      entry={entry}
      seen={found ?? null}
      isMoved={isMoved}
      saveBy={saveBy}
      onBack={back}
      onDone={() => {
        if (shown()) back();
      }}
    />
  );
}

function PaymentForm({
  library,
  navigation,
  writable,
  entry: { id, product },
  seen,
  isMoved,
  saveBy,
  today,
  onBack,
  onDone,
}: Props & {
  entry: ProductEntry;
  seen: Payment | null;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const [ids] = useState(() => ({
    payment: seen?.id ?? crypto.randomUUID(),
    history: crypto.randomUUID(),
  }));
  const [input, setInput] = useState<PaymentInput>(() => paymentInput(seen ?? undefined));
  const [price, setPrice] = useState<PriceInput>({ amount: '', every: 1, on: today });
  const set = (part: Partial<PaymentInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: { ...MISTAKES, amount: amountMistake(price.currency, '980') },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () =>
      paymentMistake(input, today, seen ?? undefined) ?? (seen ? null : priceMistake(price)),
    save: () =>
      saveBy(async () => {
        const payment = toPayment(ids.payment, input, today, seen ?? undefined);
        if (!payment) return 'invalid';
        if (seen) return finish(await library.entries.editPayment(id, seen, payment));
        const first = toPriceEntry(ids.history, payment.id, price);
        return first ? finish(await library.entries.addPayment(id, payment, first)) : 'invalid';
      }),
  });
  const { field } = form;
  const isLoanBlank = isBlankLoan(input.loan);
  const renewed = (product.deadlines ?? []).filter(
    (deadline) => actionOf(deadline) !== 'end' || deadline.id === input.deadlineId,
  );
  return (
    <EntryScreen
      title={seen ? '支払いを直す' : '支払いを足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この支払いを消す"
            question={`「${oneLine(seen.name)}」を、金額の記録ごと消しますか。元に戻せません。払うのをやめただけなら、「止めた日」を入れると、記録が残ります。`}
            answer="消す"
            disabled={!writable}
            action={async () => finish(await library.entries.removePayment(id, seen))}
          />
        )
      }
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      {seen && accepts(kindOf(product), 'payments') && (
        <CurrentPrice {...{ product, payment: seen, today }}>
          {(entryId) =>
            writable &&
            // 別の画面へ移ると、入れかけたものが消える
            (isEqual(input, paymentInput(seen)) ? (
              <navigation.Link to={historyPath(id, entryId)} className="section-action">
                金額を直す
              </navigation.Link>
            ) : (
              <span className="aside">先に、この画面を保存してください</span>
            ))
          }
        </CurrentPrice>
      )}
      <TextField
        {...field('name')}
        label="何の支払い"
        required
        placeholder="月額、保険料、自動車税 など"
        value={input.name}
        onChange={(name) => {
          set({ name });
        }}
      />
      {!seen && (
        <PriceFields
          field={field}
          price={price}
          choosesCurrency={choosesDollars(product, undefined) && isLoanBlank}
          today={today}
          onChange={setPrice}
        />
      )}
      {renewed.length > 0 && (
        <SelectField
          label="一緒に払う更新"
          value={input.deadlineId}
          options={[
            ['', 'なし'],
            ...renewed.map(({ id: deadlineId, name }) => [deadlineId, oneLine(name)] as const),
          ]}
          onChange={(deadlineId) => {
            set({ deadlineId });
          }}
        />
      )}
      {seen && (
        <DateField
          {...field('stoppedOn')}
          label="止めた日"
          hint="払うのをやめたら入れます。この日からは、合計に入れません。"
          value={input.stoppedOn}
          onChange={(stoppedOn) => {
            set({ stoppedOn });
          }}
        />
      )}
      {/* 元金と利息の計算は、円だけ */}
      {(!isLoanBlank || !(seen ? hasDollars(product, seen.id) : price.currency === 'usd')) && (
        <LoanFields
          field={field}
          loan={input.loan}
          isOpen={seen?.loan !== undefined}
          today={today}
          onChange={(loan) => {
            set({ loan });
          }}
        />
      )}
    </EntryScreen>
  );
}

/** いまの金額と、入れ間違いを直す画面への入り口 */
function CurrentPrice({
  product,
  payment,
  today,
  children,
}: {
  product: ProductEntry['product'];
  payment: Payment;
  today: CalendarDate;
  /** 金額の記録を直す画面へのリンク */
  children: (entryId: string) => ReactNode;
}) {
  const entry = currentPriceEntry(product, payment.id, today);
  if (!entry) {
    return (
      <p className="aside">金額は、まだありません。詳細の「金額が変わった」で入れられます。</p>
    );
  }
  const { id, on } = entry;
  return (
    <section className="current-price" aria-label="金額">
      <div>
        <p>
          <strong>
            <Amount {...priceShown(entry)} />
          </strong>
          （{dateText(on)}から）
        </p>
        {children(id)}
      </div>
      <p className="aside">
        入れ間違いは「金額を直す」で直します。値上げや値下げは、詳細の「金額が変わった」で足してください。
      </p>
    </section>
  );
}

function PriceFields({
  field,
  price,
  startHint,
  choosesCurrency,
  today,
  onChange,
}: {
  field: ReturnType<typeof useEntryForm>['field'];
  price: PriceInput;
  /** 「いつから」の下に出す説明 */
  startHint?: string | undefined;
  /** 円かドルかを選ばせる */
  choosesCurrency: boolean;
  today: CalendarDate;
  onChange: (price: PriceInput) => void;
}) {
  return (
    <>
      {choosesCurrency && (
        <CurrencyField
          value={price.currency}
          onChange={(currency) => {
            onChange({ ...price, currency });
          }}
        />
      )}
      <div className="field-pair">
        <PaymentAmountField
          {...field('amount')}
          currency={price.currency}
          required
          value={price.amount}
          onChange={(amount) => {
            onChange({ ...price, amount });
          }}
        />
        <SelectField
          label="払う間隔"
          value={String(price.every)}
          options={cycleOptions(price.every)}
          onChange={(every) => {
            onChange({ ...price, every: Number(every) });
          }}
        />
      </div>
      <EnteredYen amount={price.amount} currency={price.currency} today={today} />
      <DateField
        {...field('on')}
        label="いつから"
        required
        hint={startHint}
        value={price.on}
        onChange={(on) => {
          onChange({ ...price, on });
        }}
      />
    </>
  );
}

/** 「金額が変わった」。前の金額は、記録に残す */
export function PricePanel({
  library,
  entry: { id, product },
  payment,
  today,
  disabled,
  onClose,
}: {
  library: Library;
  entry: ProductEntry;
  payment: Payment;
  today: CalendarDate;
  disabled: boolean;
  onClose: () => void;
}) {
  const [historyId] = useState(() => crypto.randomUUID());
  const [price, setPrice] = useState<PriceInput>(() => ({
    amount: '',
    ...currencyPart(currentPriceEntry(product, payment.id, today)?.currency),
    every: currentPrice(product, payment.id, today)?.every ?? 1,
    // ローンは、この日から返済の日を数える。返済の日でない日にすると、1 回多く返した計算になる
    on: nextRepayment(product, payment, today) ?? today,
  }));
  const form = useEntryForm({
    mistakes: { ...MISTAKES, amount: amountMistake(price.currency, '980') },
    disabled,
    problemText: problemTextFor(product),
    check: () => priceMistake(price),
    save: async () => {
      const added = toPriceEntry(historyId, payment.id, price);
      if (!added) return 'invalid';
      const problem = await library.entries.addPrice(id, payment, added);
      if (!problem) onClose();
      return problem;
    },
  });
  return (
    <EntryPanel
      label={`${oneLine(payment.name)}の金額が変わった`}
      form={form}
      disabled={disabled}
      answer="保存する"
      intro={
        currentPriceEntry(product, payment.id, today)
          ? '新しい金額を入れてください。前の金額は、記録に残ります。入れ間違いなら、上の記録を押すと直せます。'
          : '新しい金額を入れてください。'
      }
      onClose={onClose}
    >
      <PriceFields
        field={form.field}
        price={price}
        choosesCurrency={choosesDollars(product, payment)}
        today={today}
        startHint={
          payment.loan &&
          '新しい金額で、はじめて返済する日を入れます。返済の日は、この日から数えます。'
        }
        onChange={setPrice}
      />
    </EntryPanel>
  );
}
