import type { Bytes } from '@torisetsu/crypto';
import {
  accepts,
  type DocumentType,
  hasManual,
  kindOf,
  KINDS,
  linkHost,
  MAX_TEXT_LENGTH,
  pictureOf,
  warrantyGroups,
  warrantyOf,
} from '@torisetsu/domain/library';
import { useEffect, useId, useRef, useState } from 'react';
import {
  LONG_SIDE,
  type PhotoEdit,
  PhotoError,
  type PhotoProblem,
  UNEDITED,
} from '../application/photo.ts';
import { isDeleted, type ProductEntry, vaultOf, type WriteProblem } from '../application/state.ts';
import type { SiteImageProblem, SiteImages } from '../application/site-images.ts';
import { Jpeg } from './jpeg.tsx';
import { type CheckedPdf, type PdfProblem, PdfRefused } from '../application/pdf.ts';
import type { ScreenProps } from './library-screens.tsx';
import { LinkForm } from './link.tsx';
import {
  bytesText,
  calledName,
  DOCUMENT_NAMES,
  itemName,
  PICTURE_NAME,
  problemTextFor,
} from './messages.ts';
import { PDF_PROBLEMS, PHOTO_PROBLEMS, siteImageText } from './photo-messages.ts';
import { productPath } from './navigation.ts';
import {
  BackBar,
  Heading,
  NotFound,
  ProblemText,
  TypeChoice,
  useAction,
  useShown,
} from './parts.tsx';
import { PhotoEditor } from './photo-editor.tsx';
import { Icon } from './pictures.tsx';
import { Missing } from './missing.tsx';
import { WarrantyChoice } from './warranty-choice.tsx';

/** 並べて見せるだけの写真の、長い辺の画素。大きいまま何枚も広げると、メモリが足りなくなる */
const PREVIEW_SIDE = 640;

/** 選んだ PDF。名前は、確かめてもらうために出すだけで、保存しない */
interface PickedPdf extends CheckedPdf {
  readonly fileName: string;
}

/** 選んだ写真。元の写真は、この画面を閉じるまでだけ使う */
interface Page {
  readonly id: string;
  readonly source: Blob;
  readonly edit: PhotoEdit;
  /** 保存する JPEG。元の写真の情報も、隠した画素も入っていない */
  readonly jpeg: Bytes;
  /** 並べて見せる、小さな JPEG */
  readonly preview: Bytes;
  /** 公式サイトの画像なら、何番目の候補か */
  readonly site?: { readonly index: number; readonly count: number };
}

const READING = {
  photo: '写真を読み込んでいます。',
  pdf: 'PDF を確かめています。',
  site: '公式サイトの画像を取ってきています。',
} as const;

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  /** 製品の写真を 1 枚だけ選ぶ */
  picture?: boolean;
  /** はじめに選んでおく、結び付ける保証 */
  warrantyId?: string | undefined;
};

/** 書類か、製品の写真を足す。PDF と写真は、別の書類にする */
export function PhotoForm(props: Props) {
  const { state, navigation, entry } = props;
  // 撮っている間に、ほかの端末で消されても、撮ったものは残す
  const [last, setLast] = useState<ProductEntry | null>(null);
  const isReady = last !== null || (entry && !isDeleted(entry) && entry.locked === null);
  if (isReady && entry && entry !== last) setLast(entry);
  const shown = isReady ? (entry ?? last) : null;
  if (!shown) {
    return (
      <Missing
        state={state}
        entry={entry}
        navigation={navigation}
        onBack={() => {
          navigation.goBack(entry ? productPath(entry.id) : '/');
        }}
      />
    );
  }
  const kind = kindOf(shown.product);
  if (!accepts(kind, 'documents')) {
    return (
      <NotFound
        text={`「${KINDS[kind].name}」には、書類や写真を入れられません`}
        onBack={() => {
          navigation.goBack(productPath(shown.id));
        }}
      />
    );
  }
  return <Form {...props} entry={shown} />;
}

/** その保証の保証書が、もうあるか */
const hasPaper = (product: ProductEntry['product'], warrantyId: string): boolean =>
  warrantyGroups(product).some(
    ({ warranty, documents, links }) =>
      warranty.id === warrantyId &&
      [...documents, ...links].some(({ type }) => type === 'warranty'),
  );

function Form({
  library,
  state,
  navigation,
  writable,
  entry,
  picture = false,
  warrantyId: firstWarranty,
}: Props & { entry: ProductEntry }) {
  const { id, product, unsentFiles } = entry;
  const shared = vaultOf(state, entry)?.isPersonal === false;
  const [type, setType] = useState<DocumentType>(() =>
    (firstWarranty === undefined ? hasManual(product) : !hasPaper(product, firstWarranty))
      ? 'warranty'
      : 'manual',
  );
  const [chosenWarranty, setWarranty] = useState(firstWarranty);
  /** 選んでいる間に、ほかで消えた保証には結び付けない */
  const warrantyId = warrantyOf(product, { warrantyId: chosenWarranty })?.id;
  const warrantyChoice = !picture && (
    <WarrantyChoice product={product} chosen={warrantyId} onChoose={setWarranty} />
  );
  /** 打っていなければ、種類の名前にする */
  const [name, setName] = useState<string | null>(null);
  const [pages, setPages] = useState<readonly Page[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [pdf, setPdf] = useState<PickedPdf | null>(null);
  const [pdfProblem, setPdfProblem] = useState<PdfProblem | null>(null);
  const [reading, setReading] = useState<'photo' | 'pdf' | 'site' | null>(null);
  const [siteProblem, setSiteProblem] = useState<SiteImageProblem | null>(null);
  /** 公式サイトの画像の候補。取ってきたものは、画面を閉じるまで覚える */
  const site = useRef<{ readonly url: string; readonly images: SiteImages } | null>(null);
  /** 画面を閉じたら、PDF を確かめるのも、画像を取ってくるのもやめる */
  const checking = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      checking.current?.abort();
    },
    [],
  );
  const [failed, setFailed] = useState<{
    readonly problem: PhotoProblem;
    /** まとめて選んだうちの、開けなかった数。1 枚だけ選んだときは null */
    readonly count: number | null;
  } | null>(null);
  const [linking, setLinking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, problem, run] = useAction();
  const shown = useShown();
  const nameId = useId();
  const taken = pages.length > 0 || pdf !== null;
  const shownSite = pages[0]?.site;
  useUnloadWarning(taken);

  const leave = () => {
    navigation.goBack(productPath(id));
  };
  const make = async (id: string, source: Blob, edit: PhotoEdit): Promise<Page> => {
    const jpeg = await library.photos.render(source, edit, LONG_SIDE);
    const preview = await library.photos.render(new Blob([jpeg]), UNEDITED, PREVIEW_SIDE);
    return { id, source, edit, jpeg, preview };
  };
  const clearProblems = () => {
    setFailed(null);
    setPdfProblem(null);
    setSiteProblem(null);
  };
  /** 1 枚ずつ作り直す。開けないものは飛ばして、残りを足す */
  const read = async (sources: readonly Blob[]) => {
    if (reading || busy) return;
    setReading('photo');
    clearProblems();
    const chosen = picture ? sources.slice(0, 1) : sources;
    const problems: PhotoProblem[] = [];
    for (const source of chosen) {
      try {
        const page = await make(crypto.randomUUID(), source, UNEDITED);
        if (!shown()) return;
        setPages((before) => (picture ? [page] : [...before, page]));
      } catch (error) {
        problems.push(error instanceof PhotoError ? error.problem : 'broken');
      }
    }
    const [first] = problems;
    if (first) setFailed({ problem: first, count: chosen.length > 1 ? problems.length : null });
    setReading(null);
  };
  /** 公式サイトの画像を 1 枚見せる。見せている候補があれば、その次 */
  const readSite = async (url: string) => {
    if (reading || busy) return;
    const { signal } = (checking.current = new AbortController());
    setReading('site');
    clearProblems();
    if (site.current?.url !== url) site.current = { url, images: library.siteImages(url) };
    const next = shownSite ? shownSite.index + 1 : 0;
    const result = await site.current.images.take(
      next,
      (image) => make(crypto.randomUUID(), image, UNEDITED),
      signal,
    );
    if (signal.aborted) return;
    if (result.status === 'found') {
      const { made, index, count } = result;
      setPages([{ ...made, site: { index, count } }]);
    } else {
      setSiteProblem(result.problem);
    }
    setReading(null);
  };
  const readPdf = async ([source]: readonly Blob[]) => {
    if (!source || reading || busy) return;
    const { signal } = (checking.current = new AbortController());
    setReading('pdf');
    clearProblems();
    try {
      const checked = await library.readPdf(source, signal);
      if (signal.aborted) return;
      setPdf({ ...checked, fileName: source instanceof File ? source.name : 'PDF' });
    } catch (error) {
      if (signal.aborted) return;
      setPdfProblem(error instanceof PdfRefused ? error.problem : 'broken');
    }
    setReading(null);
  };
  const apply = async (page: Page, edit: PhotoEdit): Promise<void> => {
    const made = {
      ...(await make(page.id, page.source, edit)),
      ...(page.site && { site: page.site }),
    };
    setPages((before) => before.map((other) => (other.id === page.id ? made : other)));
    setEditing((current) => (current === page.id ? null : current));
  };
  const save = async (): Promise<WriteProblem | null> => {
    const jpegs = pages.map(({ jpeg }) => jpeg);
    const [first] = jpegs;
    const found = await library.addDocument(
      id,
      picture && first
        ? {
            type: 'other',
            name: PICTURE_NAME,
            pages: [first],
            thumbnail: await library.photos.thumbnail(first),
          }
        : {
            type,
            warrantyId,
            name: name ?? DOCUMENT_NAMES[type],
            pages: jpegs,
            ...(pdf && { pdf: { bytes: pdf.bytes, pages: pdf.pages } }),
          },
    );
    if (!found && shown()) leave();
    return found;
  };

  const edited = pages.find((page) => page.id === editing);
  if (edited) {
    return (
      <PhotoEditor
        photos={library.photos}
        source={edited.source}
        start={edited.edit}
        onBack={() => {
          setEditing(null);
        }}
        onDone={(edit) => apply(edited, edit)}
      />
    );
  }

  if (linking) {
    return (
      <LinkForm
        title="リンクを貼る"
        product={product}
        type={type}
        choice={warrantyChoice}
        shared={shared}
        writable={writable}
        onBack={() => {
          setLinking(false);
        }}
        onSave={async (input) => {
          const found = await library.addLink(id, input, warrantyId);
          if (!found && shown()) leave();
          return found;
        }}
      />
    );
  }

  const waiting = busy || reading !== null;
  const pictureName = itemName('picture', kindOf(product));
  const siteHost = picture && product.siteUrl !== undefined ? linkHost(product.siteUrl) : undefined;
  const previous = picture ? pictureOf(product) : undefined;
  const isPreviousSent = !product.documents
    .find((document) => document.id === previous?.documentId)
    ?.files.some((file) => unsentFiles.includes(file.id));
  return (
    <>
      <BackBar
        title={
          <Heading>
            {picture ? pictureName : pdf ? '選んだ PDF' : taken ? '撮った書類' : '書類を足す'}
          </Heading>
        }
        onBack={() => {
          if (taken) setLeaving(true);
          else leave();
        }}
      />
      <main className="column screen photo-form">
        {leaving && (
          <div role="alert" className="note stack">
            <p>まだ保存していません。{pdf ? '選んだ PDF ' : '撮った写真'}を捨てて戻りますか。</p>
            <div className="button-pair">
              <button
                type="button"
                className="button"
                onClick={() => {
                  setLeaving(false);
                }}
              >
                続ける
              </button>
              <button type="button" className="button button-alarm" onClick={leave}>
                捨てて戻る
              </button>
            </div>
          </div>
        )}
        {!picture && <TypeChoice type={type} onChoose={setType} />}
        {warrantyChoice}
        {picture && !taken && (
          <p className="text">
            {calledName(product)}の写真を 1 枚付けます。一覧で、絵の代わりに出します。
          </p>
        )}
        {pdf && (
          <ul className="rows">
            <li>
              <Icon name="document" />
              <div>
                <strong className="written">{pdf.fileName}</strong>
                <span>
                  {pdf.pages} ページ / {bytesText(pdf.bytes.length)}
                </span>
              </div>
              <button
                type="button"
                className="row-action"
                aria-label="選んだ PDF を外す"
                aria-disabled={waiting}
                onClick={() => {
                  if (!waiting) setPdf(null);
                }}
              >
                外す
              </button>
            </li>
          </ul>
        )}
        {pages.length > 0 && (
          <ul className={picture ? 'photos photos-single' : 'photos'}>
            {pages.map((page, index) => {
              const label = picture
                ? pictureName
                : `${String(index + 1)} ページ目：${name ?? DOCUMENT_NAMES[type]}`;
              return (
                <li key={page.id}>
                  <figure>
                    <Jpeg bytes={page.preview} alt={label} />
                    <figcaption>
                      {page.site
                        ? `公式サイトの画像 ${String(page.site.index + 1)} / ${String(page.site.count)}`
                        : label}
                    </figcaption>
                  </figure>
                  <button
                    type="button"
                    className="button button-small"
                    aria-label={`${label} を切り抜く、隠す`}
                    aria-disabled={waiting}
                    onClick={() => {
                      if (!waiting) setEditing(page.id);
                    }}
                  >
                    切り抜く、隠す
                  </button>
                  <button
                    type="button"
                    className="button button-text button-alarm"
                    aria-label={`${label} を外す`}
                    aria-disabled={waiting}
                    onClick={() => {
                      if (!waiting) setPages(pages.filter((other) => other !== page));
                    }}
                  >
                    外す
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!pdf && (
          <div className="stack">
            <PickButton camera main={!taken} disabled={waiting} onPick={read}>
              {!taken ? '撮る' : picture ? '撮り直す' : 'もう 1 枚撮る'}
            </PickButton>
            <PickButton multiple={!picture} disabled={waiting} onPick={read}>
              {taken && picture ? 'ほかの写真を選ぶ' : '写真を選ぶ'}
            </PickButton>
            {product.siteUrl !== undefined && siteHost !== undefined && (
              <>
                {(!shownSite || shownSite.count > 1) && (
                  <button
                    type="button"
                    className="button"
                    aria-disabled={waiting}
                    onClick={() => {
                      if (!waiting && product.siteUrl) void readSite(product.siteUrl);
                    }}
                  >
                    <Icon name="link" />
                    {shownSite ? 'ほかの候補を見る' : '公式サイトの画像を取ってくる'}
                  </button>
                )}
                {!taken && (
                  <p className="aside written">
                    {siteHost}{' '}
                    のページの画像を、サーバーを通して取ってきて、候補として見せます。使うまでは、保存しません。
                  </p>
                )}
              </>
            )}
            {!picture && !taken && (
              <>
                <PickButton pdf disabled={waiting} onPick={readPdf}>
                  PDF を選ぶ
                </PickButton>
                <button
                  type="button"
                  className="button"
                  aria-disabled={waiting}
                  onClick={() => {
                    if (!waiting) setLinking(true);
                  }}
                >
                  <Icon name="link" />
                  リンクを貼る
                </button>
              </>
            )}
          </div>
        )}
        <div role="status">{reading && <p className="aside">{READING[reading]}</p>}</div>
        <div role="alert">
          {failed && (
            <p className="problem">
              {failed.count !== null && `${String(failed.count)} 枚は足せませんでした。`}
              {PHOTO_PROBLEMS[failed.problem]}
            </p>
          )}
          {siteProblem && <p className="problem">{siteImageText(siteProblem)}</p>}
          {pdfProblem && <p className="problem">{PDF_PROBLEMS[pdfProblem]}</p>}
        </div>
        {taken && previous && (
          <p className="note">
            保存すると、いまの写真と入れ替わります。
            {isPreviousSent && '前の写真は、30 日の間「消したもの」から戻せます。'}
          </p>
        )}
        {taken ? (
          <>
            {shownSite ? null : pdf ? (
              <p className="note">
                PDF
                は、中身を変えずに保存します。作った人の名前などが、中に残っていることがあります。
              </p>
            ) : (
              <p className="note">
                <strong>住所や電話番号が写っていませんか。</strong>
                {product.kind === undefined ? '保証に要らない所は' : '要らない所は'}
                、隠してから保存できます。
              </p>
            )}
            {!picture && (
              <div className="field">
                <label htmlFor={nameId}>書類の名前</label>
                <input
                  id={nameId}
                  type="text"
                  autoComplete="off"
                  maxLength={MAX_TEXT_LENGTH}
                  value={name ?? DOCUMENT_NAMES[type]}
                  onChange={({ target }) => {
                    setName(target.value);
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <p className="note">
            電波がない所でも足せます。つながったときに、自動で送ります。
            {!picture && 'PDF は 1 つ 30 MB までです。'}
            撮った写真は、端末によっては写真アプリにも残ります。
          </p>
        )}
        <div className="stack push-down">
          {taken && (
            <>
              <p className="aside">
                {shownSite
                  ? '縮めて作り直した画像だけを、暗号化して保存します。'
                  : pdf
                    ? 'この端末の中で暗号化してから送ります。'
                    : '撮影した場所の情報は消し、暗号化して保存します。隠した所は元に戻せません。'}
              </p>
              <ProblemText problem={problem} text={problemTextFor(product)} />
              <button
                type="button"
                className="button button-main"
                aria-busy={waiting}
                aria-disabled={waiting || !writable}
                onClick={() => {
                  if (!waiting && writable) run(save);
                }}
              >
                {busy
                  ? '保存しています'
                  : picture
                    ? 'この写真を使う'
                    : `${String(pdf?.pages ?? pages.length)} ページを保存する`}
              </button>
            </>
          )}
        </div>
      </main>
    </>
  );
}

/** カメラか、写真か PDF の一覧を開くボタン */
function PickButton({
  camera = false,
  pdf = false,
  main = false,
  multiple = false,
  disabled,
  onPick,
  children,
}: {
  camera?: boolean;
  pdf?: boolean;
  main?: boolean;
  multiple?: boolean;
  disabled: boolean;
  onPick: (photos: readonly Blob[]) => Promise<void>;
  children: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={`button${main ? ' button-main' : ''}`}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) input.current?.click();
        }}
      >
        <Icon name={camera ? 'camera' : pdf ? 'document' : 'image'} />
        {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={pdf ? 'application/pdf,.pdf' : 'image/*'}
        aria-label={camera ? 'カメラ' : pdf ? 'PDF' : '写真'}
        multiple={multiple}
        {...(camera && { capture: 'environment' })}
        onChange={({ target }) => {
          const photos = [...(target.files ?? [])];
          // 同じ写真を、もう一度選べるようにする
          target.value = '';
          if (photos.length > 0) void onPick(photos);
        }}
      />
    </>
  );
}

/** 保存していない写真があるときに画面を閉じようとしたら、ブラウザに確かめてもらう */
function useUnloadWarning(needed: boolean): void {
  useEffect(() => {
    if (!needed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [needed]);
}
