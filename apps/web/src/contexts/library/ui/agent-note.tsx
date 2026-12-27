import type { Library } from '../application/library.ts';
import { isUnchecked, type ProductEntry } from '../application/state.ts';
import { agentName, dateTimeText, problemTextFor, uncheckedText } from './messages.ts';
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
        <strong>{agentName(agent)} が登録</strong>
        <br />
        {dateTimeText(agent.at)}
      </p>
      <p>
        入れた項目：{uncheckedText(product)}
        <br />
        違う所があれば、「編集」で直してください。
      </p>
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
