import {
  type CalendarDate,
  changesToCheck,
  type EmptyRound,
  emptyRounds,
  MANUAL_ITEM,
  oneLine,
  quoteKey,
  askKey,
  balanceKey,
  itemsToCheck,
  uncheckedItems,
  undoGroups,
  kindOf,
} from '@torisetsu/domain/library';
import type { Library } from '../application/library.ts';
import { isUnchecked, type ProductEntry } from '../application/state.ts';
import { monthName } from '../application/plan-input.ts';
import { ChangedItems } from './changed-items.tsx';
import {
  agentDeed,
  agentName,
  dateText,
  dateTimeText,
  nounOf,
  problemTextFor,
  uncheckedText,
} from './messages.ts';
import { ManualSource } from './manual.tsx';
import { ProblemText, useAction } from './parts.tsx';
import { UndoButton } from './undo.tsx';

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
  onDone: (text: string) => void;
  /** もう一度入れることにした日の、値段の画面を開く */
  onAsk?: (on: CalendarDate) => void;
}) {
  const [busy, problem, run] = useAction();
  const { product } = entry;
  const { agent } = product;
  if (!agent || !isUnchecked(entry)) return null;
  const groups = undoGroups(product);
  const isTodo = kindOf(product) === 'todo';
  const undo = {
    ...{ library, entry, disabled: disabled || busy },
    onUndone: () => {
      onDone('元に戻しました。');
    },
  };
  return (
    <section className="note stack" aria-label="エージェントが入れた内容">
      <p>
        <strong>{agentDeed(agent)}</strong>
        <br />
        {dateTimeText(agent.at)}
      </p>
      {agent.action === 'added' ? (
        <p>入れた項目：{uncheckedText(product)}</p>
      ) : (
        <ChangedItems product={product} undo={undo} />
      )}
      <p>
        違う所があれば、「編集」か、それぞれの欄で直してください。
        {changesToCheck(product).isNew &&
          `要らなければ、下の「この${isTodo ? 'リマインダー' : nounOf(product)}を消す」で消せます。`}
      </p>
      <AskedDays product={product} />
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
                  ? '違うときは、「売買を足す」で足してから、「合っています」を押してください。'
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
            if (!found) onDone('確かめました。');
            return found;
          });
        }}
      >
        合っています
      </button>
      {groups.some(({ problem }) => !problem) && <UndoButton {...undo} label="元に戻す" />}
    </section>
  );
}

/** 確かめてもらう、値段か残高の日と、その理由 */
function AskedDays({ product }: { product: ProductEntry['product'] }) {
  const { quotes = [], balances = [] } = product;
  const keys = itemsToCheck(product);
  const daysOf = (all: readonly { readonly on: CalendarDate }[], keyOf: typeof quoteKey) =>
    all
      .filter((each) => keys.includes(askKey(keyOf(each))))
      .map(({ on }) => dateText(on))
      .join('、');
  const [priced, held] = [daysOf(quotes, quoteKey), daysOf(balances, balanceKey)];
  return (
    <>
      {priced && <p>{priced}の値段は、前と大きく違うか、手で入れたものを書き換えています。</p>}
      {held && <p>{held}の残高は、手で入れたものを書き換えています。</p>}
    </>
  );
}

/** 「はるとの分の、2026年12月の再投資」 */
function emptyRoundName({ lots }: ProductEntry['product'], { lotId, month }: EmptyRound): string {
  const holder = lots?.find(({ id }) => id === lotId)?.holder;
  return `${holder === undefined ? '' : `${oneLine(holder)}の分の、`}${monthName(month)}の再投資`;
}

/** 値段か残高の記録に添える、だれが入れたか。人が入れたか確かめたものには、何も出さない */
export const enteredBy = (product: ProductEntry['product'], key: string): readonly string[] =>
  uncheckedItems(product).includes(key) ? ['エージェントが入れた'] : [];

/** 確かめてもらうもののない更新を、いつ、どのエージェントがしたか。その後に人が直していれば出さない */
export function LastUpdate({ product: { agent, editedAt } }: { product: ProductEntry['product'] }) {
  if (agent?.action !== 'edited' || agent.at < editedAt) return null;
  return (
    <p>
      {agentName(agent)} が更新（{dateTimeText(agent.at)}）
    </p>
  );
}
