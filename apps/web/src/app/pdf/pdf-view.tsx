import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type OpenPdf, openPdf, PdfError, type PdfLink, type PdfProblem } from './pdf-room.ts';
import './pdf-view.css';

const ZOOMS = [1, 1.5, 2, 3, 4] as const;
/** 広い画面で、拡大していないときのページの幅 */
const MAX_WIDTH = 800;

const PROBLEMS: Record<PdfProblem, string> = {
  'not-pdf': 'PDF ではないので、開けませんでした。',
  password: 'パスワードの付いた PDF は開けません。',
  broken: '開けませんでした。ファイルが壊れているかもしれません。',
  stalled: '時間がかかりすぎたので、開くのをやめました。',
  unavailable:
    '開く準備ができませんでした。つながっているときに、もう一度開くか、画面を読み直してください。',
};
/** もう一度開けば、うまくいくかもしれないもの */
const RETRYABLE: readonly PdfProblem[] = ['stalled', 'unavailable'];

interface Shown {
  readonly page: number;
  readonly links: readonly PdfLink[];
  readonly incomplete: boolean;
}

/**
 * PDF を読む画面。画面いっぱいに出し、ページ送りと拡大ができる。
 *
 * PDF は鍵のない部屋で描き、ここには絵だけを出す。画面を閉じると、部屋も捨てる。
 */
export function PdfView({
  bytes,
  title,
  header,
}: {
  /** 復号した中身。同じ PDF を出している間は、同じものを渡す */
  bytes: Uint8Array;
  /** 読み上げで使う名前 */
  title: string;
  /** 上に置く見出し。戻るボタンなど */
  header?: ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<{ bytes: Uint8Array; pdf: OpenPdf } | null>(null);
  const [problem, setProblem] = useState<PdfProblem | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let pdf: OpenPdf | undefined;
    openPdf(bytes, controller.signal).then(
      (result) => {
        pdf = result;
        if (controller.signal.aborted) pdf.close();
        else setOpened({ bytes, pdf });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setProblem(problemOf(error));
      },
    );
    return () => {
      controller.abort();
      pdf?.close();
      setOpened(null);
      setProblem(null);
    };
  }, [bytes, attempt]);

  return (
    <div className="pdf-view">
      {header}
      {problem ? (
        <div className="pdf-message" role="alert">
          <p>{PROBLEMS[problem]}</p>
          {RETRYABLE.includes(problem) && (
            <button
              type="button"
              className="button"
              onClick={() => {
                setAttempt((count) => count + 1);
              }}
            >
              もう一度開く
            </button>
          )}
        </div>
      ) : opened?.bytes === bytes ? (
        <Pages pdf={opened.pdf} title={title} onProblem={setProblem} />
      ) : (
        <div className="pdf-message">
          <p role="status">
            <span className="spinner" aria-hidden="true" />
            開いています
          </p>
        </div>
      )}
    </div>
  );
}

function Pages({
  pdf,
  title,
  onProblem,
}: {
  pdf: OpenPdf;
  title: string;
  onProblem: (problem: PdfProblem) => void;
}) {
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<number>(ZOOMS[0]);
  const [shown, setShown] = useState<Shown | null>(null);
  /** 開けなかったページ */
  const [broken, setBroken] = useState<number | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawnPage = useRef<number | null>(null);
  const width = Math.min(useWidth(area), MAX_WIDTH);

  useEffect(() => {
    if (width === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    pdf.draw(page, Math.round(width * zoom * window.devicePixelRatio), signal).then(
      ({ image, links, incomplete }) => {
        if (signal.aborted) {
          image.close();
          return;
        }
        if (canvas.current) {
          // 絵を移すだけでは、canvas の大きさが変わらないブラウザがある
          Object.assign(canvas.current, { width: image.width, height: image.height });
          canvas.current.getContext('bitmaprenderer')?.transferFromImageBitmap(image);
        }
        // 前のページは、次の絵ができるまで出しておく
        if (drawnPage.current !== page) area.current?.scrollTo(0, 0);
        drawnPage.current = page;
        setShown({ page, links, incomplete });
        setBroken(null);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const problem = problemOf(error);
        if (problem === 'broken') setBroken(page);
        else onProblem(problem);
      },
    );
    return () => {
      controller.abort();
    };
  }, [pdf, page, width, zoom, onProblem]);

  const level = ZOOMS.findIndex((known) => known === zoom);
  const zoomTo = (next: number) => {
    setZoom(ZOOMS[next] ?? zoom);
  };
  const failed = broken === page;
  const ready = shown?.page === page && !failed;

  return (
    <>
      {/* 拡大したときに、キーボードでも動かせるようにする */}
      <div
        className="pdf-area"
        role="region"
        aria-label={title}
        aria-busy={!ready && !failed}
        tabIndex={0}
        ref={area}
      >
        <div className="pdf-page" hidden={!shown || failed} style={{ width: width * zoom }}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={`${title} ${String(shown?.page ?? page)} ページ`}
          />
          {ready &&
            shown.links.map(({ url, box: [x, y, w, h] }, index) => (
              <button
                key={index}
                type="button"
                className="pdf-link"
                aria-label={`リンク ${new URL(url).host}`}
                style={{ left: percent(x), top: percent(y), width: percent(w), height: percent(h) }}
                onClick={() => {
                  setLink(url);
                }}
              />
            ))}
        </div>
        {failed && (
          <p className="pdf-message" role="alert">
            このページは開けませんでした。
          </p>
        )}
      </div>
      {ready && shown.incomplete && (
        <p className="pdf-note" role="status">
          このページには、出せなかった画像があります。
        </p>
      )}
      <footer className="pdf-footer">
        <div className="pdf-zoom">
          <BarButton
            label="縮小"
            disabled={level === 0}
            onClick={() => {
              zoomTo(level - 1);
            }}
          />
          <span role="status">{Math.round(zoom * 100)}%</span>
          <BarButton
            label="拡大"
            disabled={level === ZOOMS.length - 1}
            onClick={() => {
              zoomTo(level + 1);
            }}
          />
        </div>
        <div className="pdf-turn">
          <BarButton
            label="前のページ"
            disabled={page === 1}
            onClick={() => {
              setPage(page - 1);
            }}
          />
          <span role="status">
            {page} / {pdf.pages}
          </span>
          <BarButton
            label="次のページ"
            disabled={page === pdf.pages}
            onClick={() => {
              setPage(page + 1);
            }}
          />
        </div>
      </footer>
      {link !== null && (
        <LinkDialog
          url={link}
          onClose={() => {
            setLink(null);
          }}
        />
      )}
    </>
  );
}

function BarButton({
  label,
  disabled,
  onClick,
}: {
  label: ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      // disabled にすると、最後のページで押したときに、フォーカスが外れる
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      {label}
    </button>
  );
}

/** PDF の中のリンクは、行き先を見せて確かめてから開く */
function LinkDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className="pdf-dialog"
      aria-labelledby="pdf-link-question"
      ref={dialog}
      onClose={onClose}
    >
      <p id="pdf-link-question">
        <strong>{new URL(url).host}</strong> を新しいタブで開きますか?
      </p>
      <p className="pdf-url">{url}</p>
      <div className="button-pair">
        <button type="button" className="button" onClick={() => dialog.current?.close()}>
          やめる
        </button>
        <a
          className="button button-main"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => dialog.current?.close()}
        >
          開く
        </a>
      </div>
    </dialog>
  );
}

const problemOf = (error: unknown): PdfProblem =>
  error instanceof PdfError ? error.problem : 'broken';

const percent = (part: number) => `${String(part * 100)}%`;

/** 中身の幅。変わったら描き直す */
function useWidth(element: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element.current);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  return width;
}
