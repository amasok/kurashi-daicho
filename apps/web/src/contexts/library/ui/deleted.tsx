import { useEffect, useRef, useState } from 'react';
import {
  DELETED_LIFETIME,
  deleterOf,
  oneLine,
  type ProductDocument,
} from '@torisetsu/domain/library';
import { purgedAt } from '../application/library.ts';
import { type DeletedDocument, listDeleted, listDeletedDocuments } from '../application/lists.ts';
import {
  canErase,
  type ProductEntry,
  type VaultChoice,
  vaultOf,
  type WriteProblem,
} from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import { ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  agentName,
  calledName,
  creatorText,
  partingOf,
  problemText,
  productTitle,
  vaultName,
  viewOnlyText,
} from './messages.ts';
import { BackBar, Heading, ProblemText, useAction } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { WaitingNote } from './waiting.tsx';
import { WaitingMark } from './waiting-mark.tsx';

/** 消したもの。30 日の間は戻せる */
export function DeletedScreen({ library, state, navigation, writable, delivery }: ScreenProps) {
  const entries = listDeleted(state.entries);
  const [openedAt] = useState(Date.now);
  const documents = listDeletedDocuments(state.entries);
  const holderOf = (entry: ProductEntry) => vaultOf(state, entry);
  /** 1 つしかなければ、どこのものかは書かない */
  const named = state.vaults.length > 1;
  /** 行ごと消えることがあるので、結果は画面のほうで伝える */
  const [notice, setNotice] = useState<string | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // 押したボタンは、行ごと消える
    if (notice !== null) result.current?.focus();
  }, [notice]);
  const act = async (name: string, done: string, action: Promise<WriteProblem | null>) => {
    setNotice(null);
    const problem = await action;
    if (problem === null) setNotice(`「${name}」を${done}。`);
    if (problem === 'changed') {
      setNotice(`「${name}」は、ほかで変わっていました。何も変えていません。`);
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
        {entries.length + documents.length === 0 && state.complete && (
          <p className="note">いまは何もありません。</p>
        )}
        <ul className="items deleted">
          {entries.map((entry) => (
            // 確かめている間にほかの端末で変わったら、はじめからやり直してもらう
            <DeletedItem
              key={`${entry.id} ${String(entry.version)}`}
              library={library}
              navigation={navigation}
              delivery={delivery}
              entry={entry}
              vault={holderOf(entry)}
              named={named}
              writable={writable}
              restore={() =>
                act(
                  calledName(entry.product),
                  entry.product.disposedOn
                    ? `「${partingOf(entry.product).group}」に戻しました`
                    : '戻しました',
                  library.restore(entry),
                )
              }
              purge={() => act(calledName(entry.product), '完全に消しました', library.purge(entry))}
            />
          ))}
        </ul>
        {documents.length > 0 && (
          <section className="section">
            <h2>書類</h2>
            <ul className="items deleted">
              {documents.map(({ entry, document }) => {
                const title = `${calledName(entry.product)}の${oneLine(document.name)}`;
                return (
                  <DeletedDocumentItem
                    key={`${document.id} ${String(document.deletedAt)}`}
                    deleted={{ entry, document }}
                    title={title}
                    vault={holderOf(entry)}
                    named={named}
                    openedAt={openedAt}
                    writable={writable}
                    online={delivery === 'now'}
                    restore={() =>
                      act(title, '戻しました', library.restoreDocument(entry.id, document.id))
                    }
                    purge={() =>
                      act(title, '完全に消しました', library.purgeDocument(entry.id, document.id))
                    }
                  />
                );
              })}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}

function DeletedDocumentItem({
  deleted: { entry, document },
  title,
  vault,
  named,
  openedAt,
  writable,
  online,
  restore,
  purge,
}: {
  vault: VaultChoice | undefined;
  /** 保管庫の名前も出す */
  named: boolean;
  deleted: DeletedDocument;
  title: string;
  openedAt: number;
  writable: boolean;
  online: boolean;
  restore: () => Promise<WriteProblem | null>;
  purge: () => Promise<WriteProblem | null>;
}) {
  const [busy, problem, run] = useAction();
  const undecided = entry.waiting !== null && entry.waiting.step !== 'send';
  const viewOnly = vault?.canChange === false;
  const disabled = !writable || busy || entry.locked !== null || undecided;
  return (
    <li>
      <div className="deleted-item">
        <Icon name="document" />
        <span className="item-text">
          <strong>{title}</strong>
          <span>{untilText(document, openedAt)}</span>
          {named && vault && <span>{vaultName(vault)}</span>}
        </span>
        {!viewOnly && (
          <button
            type="button"
            className="button button-small"
            aria-label={`${title} を戻す`}
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) run(restore);
            }}
          >
            戻す
          </button>
        )}
      </div>
      <ProblemText problem={problem} />
      {viewOnly ? (
        <p className="aside">{viewOnlyText(vault)}</p>
      ) : (
        // だれが入れた書類かは、端末では分からない。ほかの人のものなら、サーバーが断る
        <Confirm
          label="完全に消す"
          name={`${title} を完全に消す`}
          question={`「${title}」を完全に消しますか。すべての端末から消え、もう戻せません。`}
          answer="完全に消す"
          disabled={disabled || !online}
          problemText={problemText}
          action={purge}
        />
      )}
    </li>
  );
}

/** 日時は端末の時計なので、過ぎていても、まだ戻せることがある */
const untilText = ({ deletedAt = 0 }: ProductDocument, now: number): string =>
  now >= deletedAt + DELETED_LIFETIME
    ? '戻せる日を過ぎているかもしれません'
    : `${new Date(deletedAt + DELETED_LIFETIME).toLocaleDateString('ja-JP', { dateStyle: 'long' })}まで戻せます`;

function DeletedItem({
  library,
  navigation,
  delivery,
  entry,
  vault,
  named,
  writable,
  restore,
  purge,
}: Pick<ScreenProps, 'library' | 'navigation' | 'delivery' | 'writable'> & {
  entry: ProductEntry;
  vault: VaultChoice | undefined;
  /** 保管庫の名前も出す */
  named: boolean;
  restore: () => Promise<WriteProblem | null>;
  purge: () => Promise<WriteProblem | null>;
}) {
  const [busy, problem, run] = useAction();
  const title = productTitle(entry.product);
  const until = purgedAt(entry);
  const deleter = deleterOf(entry.product);
  const undecided = entry.waiting !== null && entry.waiting.step !== 'send';
  const viewOnly = vault?.canChange === false;
  const creator = vault && creatorText(entry, vault);
  const cannotRestore = !writable || busy || entry.locked !== null || undecided;
  return (
    <li>
      <div className="deleted-item">
        <ProductImage product={entry.product} width={58} />
        <span className="item-text">
          <strong>{title}</strong>
          {until !== null && (
            <span>
              {new Date(until).toLocaleDateString('ja-JP', { dateStyle: 'long' })}まで戻せます
            </span>
          )}
          {named && vault && <span>{vaultName(vault)}</span>}
          {deleter && <span className="unchecked">{agentName(deleter)} が消した</span>}
          <WaitingMark waiting={entry.waiting} delivery={delivery} />
        </span>
        {!viewOnly && (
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
        )}
      </div>
      <ProblemText problem={problem} />
      <WaitingNote
        library={library}
        entry={entry}
        viewOnly={viewOnly}
        Link={navigation.Link}
        onGone={() => undefined}
      />
      {viewOnly ? (
        <p className="aside">{viewOnlyText(vault)}</p>
      ) : vault && !canErase(entry, vault) ? (
        <p className="aside">すぐに完全に消せるのは、入れた人（{creator}）とオーナーだけです。</p>
      ) : (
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
      )}
    </li>
  );
}
