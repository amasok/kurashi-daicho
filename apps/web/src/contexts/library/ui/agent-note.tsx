import { MANUAL_ITEM, uncheckedItems } from '@torisetsu/domain/library';
import type { Library } from '../application/library.ts';
import { isUnchecked, type ProductEntry } from '../application/state.ts';
import { agentDeed, dateTimeText, problemTextFor, uncheckedText } from './messages.ts';
import { ManualSource } from './manual.tsx';
import { ProblemText, useAction } from './parts.tsx';

/** エージェントが入れて、まだ人が確かめていない内容。直すなら、編集の画面で保存する */
export function AgentNote({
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
