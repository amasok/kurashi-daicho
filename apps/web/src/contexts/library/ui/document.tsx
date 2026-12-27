import { documentsInUse, type ProductDocument } from '@torisetsu/domain/library';
import { useState } from 'react';
import { isDeleted, type ProductEntry } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import { Jpeg } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, openProblemText, problemText } from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, useShown } from './parts.tsx';
import { Missing } from './product.tsx';
import { useFile } from './use-file.ts';

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable' | 'delivery'> & {
  entry: ProductEntry | null;
  documentId: string;
};

/** 書類を見る。開くのは、この端末の中だけ */
export function DocumentScreen(props: Props) {
  const { state, navigation, entry, documentId } = props;
  // 消した書類の画面は、先に消える。その外側で見ておく
  const shown = useShown();
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry)) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  const document = documentsInUse(entry.product).find(({ id }) => id === documentId);
  if (!document) {
    return (
      <>
        <BackBar onBack={back} />
        <main className="column screen">
          <Heading>この書類は見つかりません</Heading>
          <p className="text">消した書類は、30 日の間、設定の「消したもの」から戻せます。</p>
        </main>
      </>
    );
  }
  return (
    <Viewer
      {...props}
      entry={entry}
      document={document}
      onBack={back}
      onRemoved={() => {
        if (shown()) back();
      }}
    />
  );
}

function Viewer({
  library,
  writable,
  delivery,
  entry: { id, product, locked },
  document,
  onBack,
  onRemoved,
}: Props & {
  entry: ProductEntry;
  document: ProductDocument;
  onBack: () => void;
  onRemoved: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [large, setLarge] = useState(false);
  const { files } = document;
  // 見ている間に、ほかの端末で変わることがある
  const at = Math.min(index, files.length - 1);
  const file = files[at];
  const move = (next: number) => {
    if (next < 0 || next >= files.length) return;
    setIndex(next);
    setLarge(false);
  };
  return (
    <>
      <BackBar
        title={
          <Heading>
            {calledName(product)}の{document.name}
          </Heading>
        }
        onBack={onBack}
      >
        <button
          type="button"
          className="bar-action"
          aria-pressed={large}
          onClick={() => {
            setLarge(!large);
          }}
        >
          拡大
        </button>
      </BackBar>
      <main className="viewer">
        {file && (
          <Page
            key={file.id}
            library={library}
            id={id}
            file={file}
            delivery={delivery}
            large={large}
            label={`${document.name} ${String(at + 1)} ページ目`}
          />
        )}
        <div className="pager">
          <button
            type="button"
            aria-disabled={at === 0}
            onClick={() => {
              move(at - 1);
            }}
          >
            前のページ
          </button>
          <span role="status">
            {at + 1} / {files.length}
          </span>
          <button
            type="button"
            aria-disabled={at === files.length - 1}
            onClick={() => {
              move(at + 1);
            }}
          >
            次のページ
          </button>
        </div>
        <div className="column viewer-actions">
          <Confirm
            label="この書類を消す"
            question={`「${document.name}」を消しますか。送り終わっていれば、30 日の間は、設定の「消したもの」から戻せます。`}
            answer="消す"
            disabled={!writable || locked !== null}
            problemText={problemText}
            action={async () => {
              const problem = await library.removeDocument(id, document.id);
              if (!problem) onRemoved();
              return problem;
            }}
          />
        </div>
      </main>
    </>
  );
}

function Page({
  library,
  id,
  file,
  delivery,
  large,
  label,
}: Pick<ScreenProps, 'library' | 'delivery'> & {
  id: string;
  file: ProductDocument['files'][number];
  large: boolean;
  label: string;
}) {
  const [tries, setTries] = useState(0);
  const [broken, setBroken] = useState(false);
  const readable = file.type === 'jpeg';
  return (
    // 拡大したら、キーボードでも中を動かせるようにする
    <div
      className="stage"
      data-large={large}
      {...(large && { role: 'region', 'aria-label': '拡大した写真', tabIndex: 0 })}
    >
      {!readable ? (
        <p className="note">この書類は、アプリを新しくすると開けます。</p>
      ) : broken ? (
        <p className="note">{openProblemText('broken-file')}</p>
      ) : (
        <Opened
          library={library}
          id={id}
          file={file}
          label={label}
          trigger={`${delivery} ${String(tries)}`}
          onRetry={() => {
            setTries(tries + 1);
          }}
          onBroken={() => {
            setBroken(true);
          }}
        />
      )}
    </div>
  );
}

function Opened({
  library,
  id,
  file,
  label,
  trigger,
  onRetry,
  onBroken,
}: Pick<ScreenProps, 'library'> & {
  id: string;
  file: ProductDocument['files'][number];
  label: string;
  trigger: string;
  onRetry: () => void;
  onBroken: () => void;
}) {
  const opened = useFile(library, id, file, trigger);
  if (opened?.status === 'opened') {
    return <Jpeg bytes={opened.bytes} alt={label} onBroken={onBroken} />;
  }
  return (
    <div role="status" className="note stack">
      <p>{opened ? openProblemText(opened.problem) : '開いています。'}</p>
      {opened && (
        <button type="button" className="button" onClick={onRetry}>
          もう一度開く
        </button>
      )}
    </div>
  );
}
