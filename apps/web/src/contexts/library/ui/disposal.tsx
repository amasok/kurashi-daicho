import {
  type CalendarDate,
  DISPOSAL_NAMES,
  DISPOSAL_WAYS,
  disposalOf,
  bondOf,
  isBond,
  awaitsReturn,
  isPrice,
  kindOf,
  MAX_SHORT_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  oneLine,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type DisposalInput, disposalMistake, toDisposal } from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { isSupply } from '../application/supply-input.ts';
import { faceOf } from '../application/assets.ts';
import { Amount } from './amount.tsx';
import { Question } from './confirm.tsx';
import { usePanel } from './sections.tsx';
import { AmountField, DateField, EntryPanel, Radios, TextField, useEntryForm } from './fields.tsx';
import { dateText, howText, partingOf, problemTextFor } from './messages.ts';
import { ProblemText, useAction } from './parts.tsx';

const MISTAKES = {
  disposedOn: '手放した日を、今日までの日付で入れてください。',
  amount: '金額は、「12800」のように数字だけで入れてください。',
  to: `相手・店は ${String(MAX_TEXT_LENGTH)} 文字までです。`,
  note: `メモは ${String(MAX_SHORT_NOTE_LENGTH)} 文字までです。`,
};
const CONTRACT_MISTAKES = {
  ...MISTAKES,
  disposedOn:
    '解約した日を、今日までの日付で入れてください。これから終わる契約は、終わる日が来てから、「解約した」にしてください。',
};

/** 満期の来た債券で、手放したことにするボタン */
const BACK = '返ってきた';

interface Props {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onDone: () => void;
  /** 手放す前に知らせること */
  readonly notice?: ReactNode;
}

/** 手放したことにする。押すと、その場で日付などを聞く。消耗品は「もう買わない」とし、確かめるだけにする。契約は「解約した」とし、日付とメモだけを聞く。満期の来た債券は「返ってきた」とする */
export function Dispose(props: Props) {
  const [card, panel, setPanel] = usePanel<'dispose'>();
  const { disabled, entry } = props;
  const isSupplied = isSupply(entry.product);
  const isBack = awaitsReturn(entry.product, props.today);
  const close = () => {
    setPanel(null);
  };
  return (
    <div ref={card}>
      {panel === null ? (
        <button
          type="button"
          data-panel="dispose"
          className={isBack ? 'button' : 'button button-text'}
          aria-disabled={disabled}
          onClick={() => {
            if (!disabled) setPanel('dispose');
          }}
        >
          {isBack ? BACK : partingOf(entry.product).act}
        </button>
      ) : isSupplied ? (
        <Question
          question="もう買わないことにしますか。ふだんの一覧と期限の画面から外し、期限のお知らせも止まります。買った記録は残り、いつでも戻せます。"
          answer="もう買わない"
          disabled={disabled}
          problemText={problemTextFor(entry.product)}
          onClose={close}
          action={async () => {
            const problem = await props.library.dispose(entry, props.today);
            if (!problem) props.onDone();
            return problem;
          }}
        />
      ) : (
        <DisposePanel {...props} onClose={close} />
      )}
    </div>
  );
}

function DisposePanel({
  library,
  entry,
  today,
  disabled,
  onDone,
  notice,
  onClose,
}: Props & { onClose: () => void }) {
  const { product } = entry;
  const isBack = awaitsReturn(product, today);
  const face = isBack ? faceOf(product) : undefined;
  const [input, setInput] = useState<DisposalInput>(() => ({
    ...{ disposedOn: today, how: '', amount: '', to: '', note: '' },
    // 満期の日に、額面の合計が返ってくる。値段の上限を超える額は、入れておかない
    ...(isBack && { disposedOn: bondOf(product.asset)?.maturesOn ?? today, how: 'matured' }),
    ...(face !== undefined && isPrice(face) && { amount: String(face) }),
  }));
  const set = (part: Partial<DisposalInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const isContract = kindOf(entry.product) === 'contract';
  const words = partingOf(entry.product);
  const form = useEntryForm({
    mistakes: isContract ? CONTRACT_MISTAKES : MISTAKES,
    disabled,
    problemText: problemTextFor(entry.product),
    check: () => disposalMistake(input, today),
    save: async () => {
      const disposedOn = parseCalendarDate(input.disposedOn);
      if (!disposedOn) return 'invalid';
      const problem = await library.dispose(entry, disposedOn, toDisposal(input));
      if (!problem) onDone();
      return problem;
    },
  });
  const { field } = form;
  const date = (
    <DateField
      {...field('disposedOn')}
      label={words.on}
      required
      max={today}
      value={input.disposedOn}
      onChange={(disposedOn) => {
        set({ disposedOn });
      }}
    />
  );
  const panel = { label: isBack ? BACK : words.act, form, disabled, onClose };
  if (isContract) {
    return (
      <EntryPanel
        {...panel}
        answer="解約済みにする"
        intro="契約先への解約の手続きが済んだら、入れてください。ふだんの一覧と期限、お金の合計から外します。いつでも戻せます。"
      >
        {date}
        <TextField
          {...field('note')}
          label="メモ"
          maxLength={MAX_SHORT_NOTE_LENGTH}
          value={input.note}
          onChange={(note) => {
            set({ note });
          }}
        />
        <p className="aside">
          メモは、空でもかまいません。期限のお知らせは止まります。金額の記録と書類は残ります。
        </p>
      </EntryPanel>
    );
  }
  return (
    <EntryPanel
      {...panel}
      answer="手放したものに移す"
      intro="ふだんの一覧と期限から外します。いつでも戻せます。"
    >
      {notice}
      <Radios
        {...field('how')}
        legend="どうしましたか"
        value={input.how}
        options={DISPOSAL_WAYS.filter((way) => way !== 'matured' || isBond(product.asset)).map(
          (way) => [way, DISPOSAL_NAMES[way]] as const,
        )}
        onChange={(how) => {
          set({ how });
        }}
      />
      {date}
      <div className="field-pair">
        <AmountField
          {...field('amount')}
          label="いくらで"
          value={input.amount}
          onChange={(amount) => {
            set({ amount });
          }}
        />
        <TextField
          {...field('to')}
          label="相手・店"
          maxLength={MAX_TEXT_LENGTH}
          value={input.to}
          onChange={(to) => {
            set({ to });
          }}
        />
      </div>
      <p className="aside">
        日付のほかは、空でもかまいません。期限のお知らせは止まります。記録と書類は残ります。
      </p>
    </EntryPanel>
  );
}

/** 「2026年11月3日に手放しました（売った、5,000円、架空の店）」 */
export function DisposedNote({ product }: Pick<ProductEntry, 'product'>) {
  if (product.disposedOn === undefined) return null;
  const { how, amount, to, note } = disposalOf(product) ?? {};
  const facts: ReactNode[] = [
    how !== undefined && howText(how),
    amount !== undefined && <Amount value={amount} />,
    to !== undefined && oneLine(to),
  ].filter((fact) => fact !== false);
  return (
    <p className="note">
      {dateText(product.disposedOn)}
      {partingOf(product).done}
      {facts.length > 0 && (
        <>
          （
          {facts.map((fact, index) => (
            <span key={index}>
              {index > 0 && '、'}
              {fact}
            </span>
          ))}
          ）
        </>
      )}
      {note !== undefined && (
        <>
          <br />
          <span className="written">{note}</span>
        </>
      )}
    </p>
  );
}

/** 手放した製品を、一覧に戻す */
export function TakeBack({
  library,
  entry,
  disabled,
  onDone,
}: {
  library: Library;
  entry: ProductEntry;
  disabled: boolean;
  onDone: () => void;
}) {
  const [busy, problem, run] = useAction();
  return (
    <div className="stack">
      <ProblemText problem={problem} text={problemTextFor(entry.product)} />
      <button
        type="button"
        className="button"
        aria-disabled={disabled || busy}
        onClick={() => {
          if (disabled) return;
          run(async () => {
            const found = await library.dispose(entry, null);
            if (!found) onDone();
            return found;
          });
        }}
      >
        一覧に戻す
      </button>
    </div>
  );
}

/** 移した結果。押したボタンは消えるので、フォーカスをここへ移す */
export function MovedNotice({ text }: { text: string | null }) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (text !== null) notice.current?.focus();
  }, [text]);
  return (
    <div role="status">
      {text !== null && (
        <p ref={notice} tabIndex={-1} className="note">
          {text}
        </p>
      )}
    </div>
  );
}
