import { useEffect, useRef, useState } from 'react';
import { purgedAt } from '../application/library.ts';
import { listDeleted } from '../application/lists.ts';
import type { ProductEntry, WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, problemText, productTitle } from './messages.ts';
import { BackBar, Heading, ProblemText, useAction } from './parts.tsx';
import { ProductPicture } from './pictures.tsx';
import { WaitingMark, WaitingNote } from './waiting.tsx';

/** 消したもの。30 日の間は戻せる */
export function DeletedScreen({ library, state, navigation, writable, delivery }: ScreenProps) {
  const entries = listDeleted(state.entries);
  /** 行ごと消えることがあるので、結果は画面のほうで伝える */
  const [notice, setNotice] = useState<string | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // 押したボタンは、行ごと消える
    if (notice !== null) result.current?.focus();
  }, [notice]);
  const act = async (
    { product }: ProductEntry,
    done: string,
    action: Promise<WriteProblem | null>,
  ) => {
    setNotice(null);
    const problem = await action;
    if (problem === null) setNotice(`「${calledName(product)}」を${done}。`);
    if (problem === 'changed') {
      setNotice(`「${calledName(product)}」は、ほかで変わっていました。何も変えていません。`);
    }
    return problem === 'changed' ? null : problem;
  };
  return (
    <>
      <BackBar
        title={<Heading>消したもの</Heading>}
        onBack={() => {
          navigation.goBack('/settings');
        }}
      />
      <main className="column screen">
        <p className="text">
          消してから 30 日の間は戻せます。「完全に消す」と、すぐに消えて、戻せなくなります。
        </p>
        <div role="status">
          {notice && (
            <p ref={result} tabIndex={-1} className="note">
              {notice}
            </p>
          )}
        </div>
        {entries.length === 0 && state.complete && <p className="note">いまは何もありません。</p>}
        <ul className="items deleted">
          {entries.map((entry) => (
            // 確かめている間にほかの端末で変わったら、はじめからやり直してもらう
            <DeletedItem
              key={`${entry.id} ${String(entry.version)}`}
              library={library}
              navigation={navigation}
              delivery={delivery}
              entry={entry}
              writable={writable}
              restore={() =>
                act(
                  entry,
                  entry.product.disposedOn ? '「手放したもの」に戻しました' : '戻しました',
                  library.restore(entry),
                )
              }
              purge={() => act(entry, '完全に消しました', library.purge(entry))}
            />
          ))}
        </ul>
      </main>
    </>
  );
}

function DeletedItem({
  library,
  navigation,
  delivery,
  entry,
  writable,
  restore,
  purge,
}: Pick<ScreenProps, 'library' | 'navigation' | 'delivery' | 'writable'> & {
  entry: ProductEntry;
  restore: () => Promise<WriteProblem | null>;
  purge: () => Promise<WriteProblem | null>;
}) {
  const [busy, problem, run] = useAction();
  const title = productTitle(entry.product);
  const until = purgedAt(entry);
  const undecided = entry.waiting !== null && entry.waiting.step !== 'send';
  const cannotRestore = !writable || busy || entry.locked !== null || undecided;
  return (
    <li>
      <div className="deleted-item">
        <ProductPicture name={entry.product.name} width={58} />
        <span className="item-text">
          <strong>{title}</strong>
          {until !== null && (
            <span>
              {new Date(until).toLocaleDateString('ja-JP', { dateStyle: 'long' })}まで戻せます
            </span>
          )}
          <WaitingMark waiting={entry.waiting} delivery={delivery} />
        </span>
        <button
          type="button"
          className="button button-small"
          aria-label={`${title} を戻す`}
          aria-disabled={cannotRestore}
          onClick={() => {
            if (!cannotRestore) run(restore);
          }}
        >
          戻す
        </button>
      </div>
      <ProblemText problem={problem} />
      <WaitingNote
        library={library}
        entry={entry}
        Link={navigation.Link}
        onGone={() => undefined}
      />
      <Confirm
        label="完全に消す"
        name={`${title} を完全に消す`}
        question={`「${title}」を完全に消しますか。すべての端末から消え、もう戻せません。`}
        answer="完全に消す"
        // 控えだけを消しても戻ってしまうので、つながっているときだけ
        disabled={delivery !== 'now' || busy || undecided}
        problemText={problemText}
        action={purge}
      />
    </li>
  );
}
