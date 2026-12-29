import {
  accepts,
  actionOf,
  type CalendarDate,
  careId,
  currentPrice,
  currentPriceEntry,
  kindOf,
  MAX_PAYMENT_ITEM_NAME_LENGTH,
  MAX_PAYMENT_ITEMS,
  oneLine,
  type Payment,
} from '@torisetsu/domain/library';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  enteredTotal,
  itemField,
  paymentInput,
  type PaymentInput,
  type PaymentItemInput,
  paymentMistake,
  type PriceInput,
  priceMistake,
  toPayment,
  toPriceEntry,
} from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import { parsePrice } from '../application/price.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Amount } from './amount.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  DateField,
  EntryPanel,
  EntryScreen,
  focusField,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, everyText, problemTextFor } from './messages.ts';
import { historyPath, productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { Missing } from './product.tsx';

const MISTAKES = {
  name: '何の支払いかを入れてください。',
  amount: '金額は、「980」のように数字だけで入れてください。',
  on: 'いつからかを入れてください。',
  stoppedOn: '止めた日を確かめてください。',
};
const mistakesWith = (items: readonly PaymentItemInput[]): Readonly<Record<string, string>> => ({
  ...MISTAKES,
  ...Object.fromEntries(
    items.flatMap(({ id }) => [
      [
        itemField('name', id),
        `内訳の名前を、${String(MAX_PAYMENT_ITEM_NAME_LENGTH)} 文字までで入れてください。`,
      ],
      [
        itemField('amount', id),
        '内訳の金額は、「980」のように数字だけで入れるか、空にしてください。',
      ],
    ]),
  ),
});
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
    mistakes: mistakesWith(input.items),
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const mistake = paymentMistake(input, seen ?? undefined);
      // 足すときは、名前の次に金額の欄がある
      return seen || mistake === 'name' ? mistake : (priceMistake(price) ?? mistake);
    },
    save: () =>
      saveBy(async () => {
        const payment = toPayment(ids.payment, input, seen ?? undefined);
        if (!payment) return 'invalid';
        if (seen) return finish(await library.entries.editPayment(id, seen, payment));
        const first = toPriceEntry(ids.history, payment.id, price);
        return first ? finish(await library.entries.addPayment(id, payment, first)) : 'invalid';
      }),
  });
  const { field } = form;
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
            writable && (
              <navigation.Link to={historyPath(id, entryId)} className="section-action">
                金額を直す
              </navigation.Link>
            )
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
      {!seen && <PriceFields field={field} price={price} onChange={setPrice} />}
      <PaymentItems
        field={field}
        items={input.items}
        onChange={(change) => {
          setInput((before) => ({ ...before, items: change(before.items) }));
        }}
      >
        {!seen && (
          <FillTotal
            total={enteredTotal(input.items)}
            amount={price.amount}
            onFill={(amount) => {
              setPrice((before) => ({ ...before, amount }));
            }}
          />
        )}
      </PaymentItems>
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
  const { id, on, amount, every } = entry;
  return (
    <section className="current-price" aria-label="金額">
      <div>
        <p>
          <strong>
            <Amount value={amount} every={every} />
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

/** 内訳を足す・直す・外す。1 回に払う額の中身で、合計には足さない */
function PaymentItems({
  field,
  items,
  onChange,
  children,
}: {
  field: ReturnType<typeof useEntryForm>['field'];
  items: readonly PaymentItemInput[];
  onChange: (change: (items: readonly PaymentItemInput[]) => readonly PaymentItemInput[]) => void;
  children: ReactNode;
}) {
  const hint = useId();
  const box = useRef<HTMLFieldSetElement>(null);
  const adder = useRef<HTMLButtonElement>(null);
  const set = (id: string, part: Partial<PaymentItemInput>) => {
    onChange((all) => all.map((item) => (item.id === id ? { ...item, ...part } : item)));
  };
  return (
    <fieldset ref={box} className="payment-items" aria-describedby={hint}>
      <legend>内訳</legend>
      <p id={hint} className="aside">
        1 回の支払いに複数のものが入っていれば、分けて残せます。「お金」の合計には、足しません。
      </p>
      {items.map(({ id, name, amount }, index) => (
        <div key={id} className="payment-item">
          <div className="field-pair">
            <TextField
              {...field(itemField('name', id))}
              label={`内訳 ${String(index + 1)} の名前`}
              maxLength={MAX_PAYMENT_ITEM_NAME_LENGTH}
              value={name}
              onChange={(text) => {
                set(id, { name: text });
              }}
            />
            <AmountField
              {...field(itemField('amount', id))}
              label="金額（なくてもよい）"
              value={amount}
              onChange={(text) => {
                set(id, { amount: text });
              }}
            />
          </div>
          <button
            type="button"
            className="section-action"
            aria-label={`内訳 ${String(index + 1)} を外す`}
            onClick={() => {
              // 押したボタンは消えるので、フォーカスを足すボタンへ移す
              flushSync(() => {
                onChange((all) => all.filter((item) => item.id !== id));
              });
              adder.current?.focus();
            }}
          >
            外す
          </button>
        </div>
      ))}
      {items.length < MAX_PAYMENT_ITEMS ? (
        <button
          ref={adder}
          type="button"
          className="button button-small"
          onClick={() => {
            const id = careId(crypto.randomUUID());
            flushSync(() => {
              onChange((all) => [...all, { id, name: '', amount: '' }]);
            });
            focusField(box.current?.form ?? null, itemField('name', id));
          }}
        >
          <Icon name="add" size={20} />
          内訳を足す
        </button>
      ) : (
        <p className="aside">内訳は {MAX_PAYMENT_ITEMS} 個までです。</p>
      )}
      {children}
    </fieldset>
  );
}

/** 内訳の合計を、金額の欄に入れるボタン。もう同じなら出さない */
function FillTotal({
  total,
  amount,
  onFill,
}: {
  total: number | undefined;
  /** 金額の欄に、いま入っているもの */
  amount: string;
  onFill: (amount: string) => void;
}) {
  const [filled, setFilled] = useState<number | null>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const isSame = total !== undefined && parsePrice(amount) === total;
  return (
    <>
      {total !== undefined && !isSame && (
        <button
          type="button"
          className="button button-small fill-total"
          onClick={() => {
            // 押したボタンは消えるので、フォーカスを結果へ移す
            flushSync(() => {
              onFill(String(total));
              setFilled(total);
            });
            done.current?.focus();
          }}
        >
          <span>
            内訳の合計{' '}
            <span className="whole">
              <Amount value={total} />
            </span>{' '}
            を金額に入れる
          </span>
        </button>
      )}
      <div role="status">
        {isSame && filled === total && (
          <p ref={done} tabIndex={-1} className="aside">
            内訳の合計を、金額に入れました。
          </p>
        )}
      </div>
    </>
  );
}

function PriceFields({
  field,
  price,
  onChange,
}: {
  field: ReturnType<typeof useEntryForm>['field'];
  price: PriceInput;
  onChange: (price: PriceInput) => void;
}) {
  return (
    <>
      <div className="field-pair">
        <AmountField
          {...field('amount')}
          label="金額"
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
      <DateField
        {...field('on')}
        label="いつから"
        required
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
  const current = currentPrice(product, payment.id, today);
  const total = enteredTotal(paymentInput(payment).items);
  const [price, setPrice] = useState<PriceInput>(() => ({
    amount: '',
    every: current?.every ?? 1,
    on: today,
  }));
  const form = useEntryForm({
    mistakes: MISTAKES,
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
      <PriceFields field={form.field} price={price} onChange={setPrice} />
      <FillTotal
        // いまの金額と同じなら、変わったことにならない
        total={total === current?.amount ? undefined : total}
        amount={price.amount}
        onFill={(amount) => {
          setPrice((before) => ({ ...before, amount }));
        }}
      />
    </EntryPanel>
  );
}
