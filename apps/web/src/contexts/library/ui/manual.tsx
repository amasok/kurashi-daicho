import { linkHost, manualSource, type ManualState } from '@torisetsu/domain/library';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { manualFailureText, manualWaitText } from './messages.ts';
import { newDocumentPath } from './navigation.ts';
import { ProblemText, useAction } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** エージェントが渡した、説明書の取得元。ドメインを見せ、押すと URL の全体を出す */
export function ManualSource({ product }: Pick<ProductEntry, 'product'>) {
  const url = manualSource(product);
  if (url === undefined) return null;
  return (
    <details className="source">
      <summary>説明書の取得元：{linkHost(url)}</summary>
      <p>{url}</p>
    </details>
  );
}

/** 次に開いた端末が、取ってくる。人がすることはない */
export function ManualOnItsWay({
  state,
  online,
  id,
}: Pick<ScreenProps, 'state' | 'online'> & { id: string }) {
  const isFetching = state.fetchingManual === id;
  return (
    <div className="dashed" role="status">
      <h2>
        {isFetching && <span className="spinner" aria-hidden="true" />}
        {isFetching ? '説明書を取ってきています' : '説明書を待っています'}
      </h2>
      <p className="text">{manualWaitText(state.manualProblem, { isFetching, online })}</p>
    </div>
  );
}

/** 取ってこられなかった。もう一度試すか、撮るか、選んでもらう */
export function ManualFailed({
  library,
  id,
  manual,
  Link,
}: {
  library: Library;
  id: string;
  manual: ManualState;
  Link: ScreenProps['navigation']['Link'];
}) {
  const [busy, problem, run] = useAction();
  return (
    <div className="dashed">
      <h2>説明書がまだありません</h2>
      <p className="text">
        エージェントが見つけた PDF を保存できませんでした。{manualFailureText(manual.reason)}
      </p>
      <Link to={newDocumentPath(id)} className="button button-main">
        <Icon name="camera" />
        説明書を撮る
      </Link>
      <Link to={newDocumentPath(id)} className="button">
        <Icon name="document" />
        PDF を選ぶ
      </Link>
      {manual.url !== undefined && manual.documentId !== undefined && (
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            run(() => library.retryManual(id));
          }}
        >
          もう一度取ってくる
        </button>
      )}
      <ProblemText problem={problem} />
    </div>
  );
}
