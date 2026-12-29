import {
  type CalendarDate,
  type EmptyRound,
  emptyRounds,
  MANUAL_ITEM,
  oneLine,
  uncheckedItems,
} from '@torisetsu/domain/library';
import type { Library } from '../application/library.ts';
import { isUnchecked, type ProductEntry } from '../application/state.ts';
import { monthName } from '../application/plan-input.ts';
import { agentDeed, dateTimeText, problemTextFor, uncheckedText } from './messages.ts';
import { ManualSource } from './manual.tsx';
import { ProblemText, useAction } from './parts.tsx';

/** エージェントが入れて、まだ人が確かめていない内容。直すなら、編集の画面で保存する */
export function AgentNote({
  library,
  entry,
  disabled,
  onDone,
  onAsk,
}: {
  library: Library;
  entry: ProductEntry;
  disabled: boolean;
  onDone: () => void;
  /** もう一度入れることにした日の、値段の画面を開く */
  onAsk?: (on: CalendarDate) => void;
}) {
  const [busy, problem, run] = useAction();
  const { product } = entry;
  const { agent } = product;
  if (!agent || !isUnchecked(entry)) return null;
  return (
    <section className="note stack" aria-label="エージェントが入れた内容">
      <p>
        <strong>{agentDeed(agent)}</strong>
        <br />
        {dateTimeText(agent.at)}
      </p>
      <p>
        {agent.action === 'added' ? '入れた項目' : '入れたか、変えた項目'}：{uncheckedText(product)}
        <br />
        {agent.action === 'edited' && '前の内容は残っていません。'}
        違う所があれば、「編集」か、それぞれの欄で直してください。
      </p>
      {uncheckedItems(product).includes(MANUAL_ITEM) && <ManualSource product={product} />}
      {emptyRounds(product).map((round) => {
        const { lotId, month, on } = round;
        const name = emptyRoundName(product, round);
        return (
          <div key={`${lotId} ${month}`} className="stack">
            <p>
              {name}は、分配金が 0 か、1 口に足りないとして、買い増しを足さずに済ませました。
              {on === undefined &&
                (product.disposedOn === undefined
                  ? '違うときは、「買った・売った」で足してから、「合っています」を押してください。'
                  : '手放したものなので、もう一度入れるには、先に一覧に戻してください。')}
            </p>
            {on !== undefined && (
              <button
                type="button"
                className="button"
                aria-label={`${name}を、もう一度入れる`}
                aria-disabled={disabled || busy}
                onClick={() => {
                  if (disabled) return;
                  run(async () => {
                    const found = await library.entries.reopenRound(entry.id, { lotId, month });
                    if (!found) onAsk?.(on);
                    return found;
                  });
                }}
              >
                もう一度入れる
              </button>
            )}
          </div>
        );
      })}
      <ProblemText problem={problem} text={problemTextFor(product)} />
      <button
        type="button"
        className="button"
        aria-disabled={disabled || busy}
        onClick={() => {
          if (disabled) return;
          run(async () => {
            const found = await library.confirm(entry);
            if (!found) onDone();
            return found;
          });
        }}
      >
        合っています
      </button>
    </section>
  );
}

/** 「はるとの分の、2026年12月の再投資」 */
function emptyRoundName({ lots }: ProductEntry['product'], { lotId, month }: EmptyRound): string {
  const holder = lots?.find(({ id }) => id === lotId)?.holder;
  return `${holder === undefined ? '' : `${oneLine(holder)}の分の、`}${monthName(month)}の再投資`;
}
