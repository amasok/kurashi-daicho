import { documentsInUse, oneLine, type ProductDocument } from '@torisetsu/domain/library';
import { useState } from 'react';
import { isDeleted, type ProductEntry } from '../application/state.ts';
import { Confirm, Question } from './confirm.tsx';
import { saveFile } from './export.tsx';
import { Jpeg } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, openProblemText, problemText } from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, useShown } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { Missing } from './missing.tsx';
import { useFile } from './use-file.ts';

type Props = Pick<
  ScreenProps,
  'library' | 'state' | 'navigation' | 'writable' | 'delivery' | 'PdfView'
> & {
  entry: ProductEntry | null;
  /** 「見るだけ」の保管庫のもの。消すボタンを出さない */
  viewOnly: boolean;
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
  viewOnly,
  delivery,
  entry: { id, product, locked },
  document,
  PdfView,
  onBack,
  onRemoved,
}: Props & {
  entry: ProductEntry;
  document: ProductDocument;
  onBack: () => void;
  onRemoved: () => void;
}) {
  const shown = useShown();
  const name = oneLine(document.name);
  const removal = {
    question: `「${name}」を消しますか。送り終わっていれば、30 日の間は、設定の「消したもの」から戻せます。`,
    answer: '消す',
    disabled: !writable || viewOnly || locked !== null,
    problemText,
    action: async () => {
      const problem = await library.removeDocument(id, document.id);
      if (!problem) onRemoved();
      return problem;
    },
  };
  const [index, setIndex] = useState(0);
  const [large, setLarge] = useState(false);
  const [panel, setPanel] = useState<'export' | 'remove' | null>(null);
  const { files } = document;
  // 見ている間に、ほかの端末で変わることがある
  const at = Math.min(index, files.length - 1);
  const file = files[at];
  const isPdf = file?.type === 'pdf';
  const unit = files.some(({ type }) => type === 'pdf') ? 'ファイル' : 'ページ';
  const move = (next: number) => {
    if (next < 0 || next >= files.length) return;
    setIndex(next);
    setLarge(false);
  };
  const close = () => {
    setPanel(null);
  };
  const toggle = (next: typeof panel) => () => {
    setPanel(panel === next ? null : next);
  };
  return (
    <>
      <BackBar
        title={
          <Heading>
            {calledName(product)}の{name}
          </Heading>
        }
        onBack={onBack}
      >
        {!isPdf && (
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
        )}
        <button
          type="button"
          aria-label="ファイルに書き出す"
          aria-expanded={panel === 'export'}
          onClick={toggle('export')}
        >
          <Icon name="download" size={24} />
        </button>
        {isPdf && !viewOnly && (
          <button
            type="button"
            className="bar-action"
            aria-label="この書類を消す"
            aria-expanded={panel === 'remove'}
            onClick={toggle('remove')}
          >
            消す
          </button>
        )}
      </BackBar>
      {panel && (
        <div className="column viewer-actions">
          {panel === 'export' ? (
            <Question
              key="export"
              question="暗号化を外して、ファイルに保存しますか。アプリの守りの外に出るので、人に見られない場所に置いてください。"
              answer="書き出す"
              disabled={false}
              problemText={openProblemText}
              onClose={close}
              action={async () => {
                const saved = await library.exportDocument(id, document.id);
                if (typeof saved === 'string') return saved;
                if (!shown()) return null;
                saveFile(saved);
                close();
                return null;
              }}
            />
          ) : (
            <Question key="remove" {...removal} onClose={close} />
          )}
        </div>
      )}
      <main className={isPdf ? 'viewer pdf-document' : 'viewer'}>
        {file && (
          <Page
            key={file.id}
            library={library}
            id={id}
            file={file}
            delivery={delivery}
            large={large}
            label={isPdf ? name : `${name} ${String(at + 1)} ページ目`}
            PdfView={PdfView}
          />
        )}
        {(!isPdf || files.length > 1) && (
          <div className="pager">
            <button
              type="button"
              aria-disabled={at === 0}
              onClick={() => {
                move(at - 1);
              }}
            >
              前の{unit}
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
              次の{unit}
            </button>
          </div>
        )}
        {!isPdf && !viewOnly && (
          <div className="column viewer-actions">
            <Confirm label="この書類を消す" {...removal} />
          </div>
        )}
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
  PdfView,
}: Pick<ScreenProps, 'library' | 'delivery' | 'PdfView'> & {
  id: string;
  file: ProductDocument['files'][number];
  large: boolean;
  label: string;
}) {
  const [tries, setTries] = useState(0);
  const [broken, setBroken] = useState(false);
  const opened = useFile(library, id, file, `${delivery} ${String(tries)}`);
  if (opened?.status === 'opened' && file.type === 'pdf') {
    return <PdfView bytes={opened.bytes} title={label} />;
  }
  return (
    // 拡大したら、キーボードでも中を動かせるようにする
    <div
      className="stage"
      data-large={large}
      {...(large && { role: 'region', 'aria-label': '拡大した写真', tabIndex: 0 })}
    >
      {broken ? (
        <p className="note">{openProblemText('broken-file')}</p>
      ) : opened?.status === 'opened' ? (
        <Jpeg
          bytes={opened.bytes}
          alt={label}
          onBroken={() => {
            setBroken(true);
          }}
        />
      ) : (
        <div role="status" className="note stack">
          <p>
            {!opened && <span className="spinner" aria-hidden="true" />}
            {opened ? openProblemText(opened.problem) : '開いています。'}
          </p>
          {opened && (
            <button
              type="button"
              className="button"
              onClick={() => {
                setTries(tries + 1);
              }}
            >
              もう一度開く
            </button>
          )}
        </div>
      )}
    </div>
  );
}
