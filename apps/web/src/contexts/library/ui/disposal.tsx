import {
  type CalendarDate,
  DISPOSAL_NAMES,
  DISPOSAL_WAYS,
  disposalOf,
  MAX_TEXT_LENGTH,
  oneLine,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type DisposalInput, disposalMistake, toDisposal } from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { isSupply } from '../application/supply-input.ts';
import { Amount } from './amount.tsx';
import { Question } from './confirm.tsx';
import { usePanel } from './entry-sections.tsx';
import { AmountField, DateField, EntryPanel, Radios, TextField, useEntryForm } from './fields.tsx';
import { dateText, howText, ITEM_NAMES, problemTextFor } from './messages.ts';
import { ProblemText, useAction } from './parts.tsx';

const MISTAKES = {
  disposedOn: '手放した日を、今日までの日付で入れてください。',
  amount: '金額は、「12800」のように数字だけで入れてください。',
  to: `相手・店は ${String(MAX_TEXT_LENGTH)} 文字までです。`,
};

interface Props {
  readonly library: Library;
  readonly entry: ProductEntry;
  readonly today: CalendarDate;
  readonly disabled: boolean;
  readonly onDone: () => void;
}

/** 手放したことにする。押すと、その場で日付などを聞く。消耗品は「もう買わない」とし、確かめるだけにする */
export function Dispose(props: Props) {
  const [card, panel, setPanel] = usePanel<'dispose'>();
  const { disabled, entry } = props;
  const isSupplied = isSupply(entry.product);
  const close = () => {
    setPanel(null);
  };
  return (
    <div ref={card}>
      {panel === null ? (
        <button
          type="button"
          data-panel="dispose"
          className="button button-text"
          aria-disabled={disabled}
          onClick={() => {
            if (!disabled) setPanel('dispose');
          }}
        >
          {isSupplied ? 'もう買わない' : '手放した'}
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
  onClose,
}: Props & { onClose: () => void }) {
  const [input, setInput] = useState<DisposalInput>({
    ...{ disposedOn: today, how: '', amount: '', to: '' },
  });
  const set = (part: Partial<DisposalInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const form = useEntryForm({
    mistakes: MISTAKES,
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
  return (
    <EntryPanel
      label="手放した"
      form={form}
      disabled={disabled}
      answer="手放したものに移す"
      intro="ふだんの一覧と期限から外します。いつでも戻せます。"
      onClose={onClose}
    >
      <Radios
        {...field('how')}
        legend="どうしましたか"
        value={input.how}
        options={DISPOSAL_WAYS.map((way) => [way, DISPOSAL_NAMES[way]] as const)}
        onChange={(how) => {
          set({ how });
        }}
      />
      <DateField
        {...field('disposedOn')}
        label={ITEM_NAMES.disposedOn}
        required
        max={today}
        value={input.disposedOn}
        onChange={(disposedOn) => {
          set({ disposedOn });
        }}
      />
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
  if (isSupply(product)) {
    return <p className="note">{dateText(product.disposedOn)}に、買うのをやめました</p>;
  }
  const { how, amount, to } = disposalOf(product) ?? {};
  const facts: ReactNode[] = [
    how !== undefined && howText(how),
    amount !== undefined && <Amount value={amount} />,
    to !== undefined && oneLine(to),
  ].filter((fact) => fact !== false);
  return (
    <p className="note">
      {dateText(product.disposedOn)}に手放しました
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
