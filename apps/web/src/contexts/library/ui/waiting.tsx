import type { Library } from '../application/library.ts';
import type { LibraryErrorCode, RefusedCode } from '../application/ports.ts';
import {
  isDeleted,
  type LibraryState,
  type ProductEntry,
  type Waiting,
  type WriteProblem,
} from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import { ExportFiles } from './export.tsx';
import { ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  type Delivery,
  problemText,
  productTitle,
  filesText,
  movedNoteText,
  progressText,
  refusalText,
  vaultName,
  isSending,
  waitingText,
} from './messages.ts';
import { DELETED_PATH, type Navigation, overlapPath, productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, useAction } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** 行に出す、まだ送っていない印 */
export function WaitingMark({
  waiting,
  delivery,
}: {
  waiting: ProductEntry['waiting'];
  delivery: Delivery;
}) {
  return (
    waiting && (
      <span className="waiting">
        {isSending(waiting, delivery) && <span className="spinner" aria-hidden="true" />}
        {waitingText(waiting, delivery)}
      </span>
    )
  );
}

/** 送るのを待っていて、人に決めてもらうこと */
export function WaitingNote({
  library,
  entry,
  viewOnly,
  Link,
  onGone,
}: {
  library: Library;
  entry: ProductEntry;
  /** 「見るだけ」の保管庫のもの。送り直しても断られるので、選ばせない */
  viewOnly: boolean;
  Link: Navigation['Link'];
  /** 捨てたか、別の製品として登録し直して、この製品がなくなった */
  onGone: () => void;
}) {
  const { id, product, waiting } = entry;
  const [busy, problem, run] = useAction();
  if (!waiting || waiting.step === 'send') return null;
  if (waiting.step === 'choose') {
    return (
      <div className="note stack">
        <p>
          <strong>変更が重なりました</strong>
          <br />
          残すほうを選ぶまで、この変更は送りません。
        </p>
        <Link to={overlapPath(id)} className="button">
          残すほうを選ぶ
        </Link>
      </div>
    );
  }
  if (waiting.step === 'moved') {
    return <MovedNote library={library} entry={entry} waiting={waiting} onGone={onGone} />;
  }
  const { step, seen } = waiting;
  const act = async (action: Promise<WriteProblem | null>) => {
    const failed = await action;
    if (!failed && !library.state().entries.some((other) => other.id === id)) onGone();
    return failed;
  };
  return (
    <div className="note stack">
      <p>
        {step === 'gone'
          ? 'この製品は、サーバーからなくなっています。この端末にある内容で登録し直すか、捨てるかを選んでください。'
          : step === 'refused'
            ? refusalText(waiting.reason, isDeleted(entry), product)
            : 'ほかの端末の新しいアプリで、同じ所が変わっていました。アプリを新しくすると送れます。'}
      </p>
      <ProblemText problem={problem} />
      {step !== 'update-required' && !viewOnly && (
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            run(() =>
              act(step === 'gone' ? library.registerAgain(id, seen) : library.retry(id, seen)),
            );
          }}
        >
          {step === 'gone' ? '登録し直す' : 'もう一度送る'}
        </button>
      )}
      {step === 'refused' && waiting.reason === 'view-only' && !isDeleted(entry) && (
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            run(() => act(library.takeOut(id, seen)));
          }}
        >
          自分だけの保管庫に入れる
        </button>
      )}
      {step === 'refused' && FILE_REASONS.includes(waiting.reason) && (
        <Confirm
          {...(waiting.reason === 'file-lost'
            ? {
                label: '消えた書類を外して送る',
                name: `${productTitle(product)} の消えた書類を外して送る`,
                question: 'この端末に残っていない写真と PDF だけを外して、残りを送りますか。',
                answer: '外して送る',
              }
            : {
                label: '書類なしで送る',
                name: `${productTitle(product)} を書類なしで送る`,
                question:
                  'まだ送っていない写真と PDF を捨てて、ほかの変更だけを送りますか。捨てたものは元に戻せません。',
                answer: '捨てて送る',
              })}
          disabled={busy}
          problemText={problemText}
          action={() => act(library.sendWithoutFiles(id, seen))}
        />
      )}
      <Confirm
        label="変更を捨てる"
        name={`${productTitle(product)} の変更を捨てる`}
        question="まだ送っていない変更を捨てますか。元に戻せません。"
        answer="捨てる"
        disabled={busy}
        problemText={problemText}
        action={() => act(library.discard(id, seen))}
      />
    </div>
  );
}

/** 別の保管庫へ移された記録の、送っていない変更 */
function MovedNote({
  library,
  entry: { id, product },
  waiting,
  onGone,
}: {
  library: Library;
  entry: ProductEntry;
  waiting: Extract<Waiting, { step: 'moved' }>;
  onGone: () => void;
}) {
  const [busy, problem, run] = useAction();
  const { how, vault, seen } = waiting;
  const act = async (action: Promise<WriteProblem | null>) => {
    const failed = await action;
    const { entries, movedIds } = library.state();
    // 移した先を開けるなら、そちらへ移る
    if (!failed && !entries.some((other) => other.id === id) && !movedIds.has(id)) onGone();
    return failed;
  };
  return (
    <div className="note stack">
      <p>{movedNoteText(waiting)}</p>
      <ProblemText problem={problem} />
      {how === 'confirm' && vault && (
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            run(() => act(library.followMove(id, seen)));
          }}
        >
          「{vaultName(vault)}」に入れる
        </button>
      )}
      {(how === 'confirm' || how === 'lost') && product.deletedAt === undefined && (
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            run(() => act(library.takeOut(id, seen)));
          }}
        >
          自分だけの保管庫に入れる
        </button>
      )}
      {/* 開けば送れるもの、すぐに送るものは、まだ選ばせない */}
      {how !== 'open' && how !== 'follow' && (
        <Confirm
          label="変更を捨てる"
          name={`${productTitle(product)} の変更を捨てる`}
          question="まだ送っていない変更を捨てますか。元に戻せません。"
          answer="捨てる"
          disabled={busy}
          problemText={problemText}
          action={() => act(library.discard(id, seen))}
        />
      )}
    </div>
  );
}

/** 書類だけが理由で、送れないもの */
const FILE_REASONS: readonly RefusedCode[] = ['file-storage-full', 'file-lost'];
/** 書類だけを、しばらく送れない理由 */
const PHOTO_WAITS: readonly (LibraryErrorCode | null)[] = ['uploads-paused', 'file-daily-limit'];

const DELIVERIES: Record<Delivery, string> = {
  now: 'つながっているので、送れるものは順に送ります。',
  check: 'つながりを確かめています。',
  connect: 'つながったら、アプリを開いている間に送ります。',
  login: 'ログインすると送ります。',
  never:
    'このアカウントは見ることだけができるので、送れません。書き出すか、捨てるかを選んでください。',
};

/** まだ送っていない変更の一覧 */
export function UnsentScreen({
  library,
  state,
  navigation,
  delivery,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'delivery'>) {
  const { Link } = navigation;
  const waiting = state.entries.filter((entry) => entry.waiting);
  const { leftovers } = state;
  const unreadable = state.unsent - waiting.length - leftovers.length;
  return (
    <>
      <BackBar
        title={<Heading>まだ送っていない変更</Heading>}
        onBack={() => {
          navigation.goBack('/');
        }}
      />
      <main className="column screen">
        <p role="status" className="text">
          {state.unsent === 0 ? 'すべて送りました。' : DELIVERIES[delivery]}
        </p>
        {delivery === 'now' && state.sendProblem && PHOTO_WAITS.includes(state.sendProblem) && (
          <p className="note">{problemText(state.sendProblem)}</p>
        )}
        {unreadable > 0 && (
          <p className="note">
            {unreadable} 件は、この画面では読めません。アプリを新しくすると、読めることがあります。
          </p>
        )}
        {leftovers.length > 0 && <Leftovers library={library} leftovers={leftovers} />}
        <ul className="items">
          {waiting.map((entry) => (
            <li key={entry.id}>
              <Link to={pathOf(entry)}>
                <ProductImage product={entry.product} width={58} />
                <span className="item-text">
                  <strong>{productTitle(entry.product)}</strong>
                  {isDeleted(entry) && <span>消した製品</span>}
                  {state.progress?.id === entry.id ? (
                    <span className="waiting">{progressText(state.progress)}</span>
                  ) : (
                    <WaitingMark waiting={entry.waiting} delivery={delivery} />
                  )}
                  {entry.unsentFiles.length > 0 && (
                    <span>まだ送っていない{filesText(entry.product, entry.unsentFiles)}</span>
                  )}
                </span>
                <Icon name="forward" size={20} />
              </Link>
            </li>
          ))}
        </ul>
        {state.unsent > 0 && (
          <>
            <p className="note">
              {state.kept
                ? 'まだこの端末にしかありません。長く使わないと、ブラウザが消すことがあります。ホーム画面に追加しておくと、消されにくくなります。'
                : 'この端末には残していません。送り終わる前に画面を閉じると、消えます。'}
            </p>
            <ExportFiles make={library.exportOpened} />
            {delivery === 'never' && (
              <Confirm
                label="すべて捨てる"
                question="まだ送っていない変更を、すべて捨てますか。元に戻せません。"
                answer="捨てる"
                disabled={false}
                action={async () => {
                  for (const { id, seen } of leftovers) {
                    const problem = await library.dropLeftover(id, seen);
                    if (problem) return problem;
                  }
                  for (const { id, waiting: found } of waiting) {
                    const problem = found && (await library.discard(id, found.seen));
                    if (problem) return problem;
                  }
                  return null;
                }}
              />
            )}
          </>
        )}
      </main>
    </>
  );
}

/** もう入っていない保管庫に残った変更。送れないので、1 つずつ決めてもらう */
function Leftovers({
  library,
  leftovers,
}: {
  library: Library;
  leftovers: LibraryState['leftovers'];
}) {
  return (
    <section className="stack">
      <h2 className="subheading">もう入っていない保管庫の変更</h2>
      <p className="note">
        抜けたか、外れたか、なくなった保管庫のものなので、送れません。自分だけの保管庫に入れるか、捨てるかを選んでください。写真と
        PDF は、この端末にあるものだけが入ります。
      </p>
      <ul className="leftovers">
        {leftovers.map((leftover) => (
          <LeftoverItem key={leftover.id} library={library} leftover={leftover} />
        ))}
      </ul>
    </section>
  );
}

function LeftoverItem({
  library,
  leftover: { id, product, seen },
}: {
  library: Library;
  leftover: LibraryState['leftovers'][number];
}) {
  const [busy, problem, run] = useAction();
  const title = product ? productTitle(product) : '読めない変更';
  return (
    <li className="stack">
      <strong>{title}</strong>
      <ProblemText problem={problem} />
      {product && (
        <button
          type="button"
          className="button"
          aria-label={`${title} を自分だけの保管庫に入れる`}
          aria-disabled={busy}
          onClick={() => {
            run(() => library.takeOut(id, seen));
          }}
        >
          自分だけの保管庫に入れる
        </button>
      )}
      <Confirm
        label="捨てる"
        name={`${title} の変更を捨てる`}
        question="まだ送っていない変更を捨てますか。元に戻せません。"
        answer="捨てる"
        disabled={busy}
        problemText={problemText}
        action={() => library.dropLeftover(id, seen)}
      />
    </li>
  );
}

const pathOf = (entry: ProductEntry): string =>
  entry.waiting?.step === 'choose'
    ? overlapPath(entry.id)
    : isDeleted(entry)
      ? DELETED_PATH
      : productPath(entry.id);
