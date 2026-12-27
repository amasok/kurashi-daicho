import type { Bytes } from '@torisetsu/crypto';
import { type DocumentType, documentsInUse, MAX_TEXT_LENGTH } from '@torisetsu/domain/library';
import { useEffect, useId, useRef, useState } from 'react';
import {
  LONG_SIDE,
  type PhotoEdit,
  PhotoError,
  type PhotoProblem,
  UNEDITED,
} from '../application/photo.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { DOCUMENT_TYPES } from './documents.tsx';
import { Jpeg } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  calledName,
  DOCUMENT_NAMES,
  PHOTO_PROBLEMS,
  PICTURE_NAME,
  problemTextFor,
} from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { PhotoEditor } from './photo-editor.tsx';
import { Icon } from './pictures.tsx';
import { Missing } from './product.tsx';

/** 選んだ写真。元の写真は、この画面を閉じるまでだけ使う */
interface Page {
  readonly id: string;
  readonly source: Blob;
  readonly edit: PhotoEdit;
  /** 保存する JPEG。元の写真の情報も、隠した画素も入っていない。まだ作っていなければ null */
  readonly jpeg: Bytes | null;
}

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  /** 製品の写真を 1 枚だけ選ぶ */
  picture?: boolean;
};

/** 書類か、製品の写真を足す */
export function PhotoForm(props: Props) {
  const { state, navigation, entry } = props;
  // 撮っている間に、ほかの端末で消されても、撮ったものは残す
  const [ready, setReady] = useState(false);
  if (!ready && entry && !isDeleted(entry) && entry.locked === null) setReady(true);
  if (!ready || !entry) {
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
  return <Form {...props} entry={entry} />;
}

function Form({
  library,
  navigation,
  writable,
  entry: { id, product },
  picture = false,
}: Props & { entry: ProductEntry }) {
  const [type, setType] = useState<DocumentType>(() =>
    documentsInUse(product).some((document) => document.type === 'manual') ? 'warranty' : 'manual',
  );
  /** 打っていなければ、種類の名前にする */
  const [name, setName] = useState<string | null>(null);
  const [pages, setPages] = useState<readonly Page[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [photoProblem, setPhotoProblem] = useState<PhotoProblem | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, problem, run] = useAction();
  const shown = useShown();
  const nameId = useId();
  const taken = pages.length > 0;
  useUnloadWarning(taken);

  const leave = () => {
    navigation.goBack(productPath(id));
  };
  /** 1 枚ずつ作り直す。開けないものがあれば、そこまでの分は残す */
  const read = async (sources: readonly Blob[]) => {
    if (reading || busy) return;
    setReading(true);
    setPhotoProblem(null);
    try {
      for (const source of picture ? sources.slice(0, 1) : sources) {
        const jpeg = await library.photos.render(source, UNEDITED, LONG_SIDE);
        if (!shown()) return;
        const page = { id: crypto.randomUUID(), source, edit: UNEDITED, jpeg };
        setPages((before) => (picture ? [page] : [...before, page]));
      }
    } catch (error) {
      setPhotoProblem(error instanceof PhotoError ? error.problem : 'broken');
    } finally {
      setReading(false);
    }
  };
  const apply = async (page: Page, edit: PhotoEdit): Promise<void> => {
    const jpeg = await library.photos.render(page.source, edit, LONG_SIDE);
    setPages((before) =>
      before.map((other) => (other.id === page.id ? { ...page, edit, jpeg } : other)),
    );
    setEditing(null);
  };
  const save = async (): Promise<WriteProblem | null> => {
    const jpegs = pages.flatMap(({ jpeg }) => jpeg ?? []);
    const [first] = jpegs;
    if (!first) return 'invalid';
    const found = await library.addDocument(
      id,
      picture
        ? {
            type: 'other',
            name: PICTURE_NAME,
            pages: [first],
            thumbnail: await library.photos.thumbnail(first),
          }
        : { type, name: name ?? DOCUMENT_NAMES[type], pages: jpegs },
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

  const waiting = busy || reading;
  return (
    <>
      <BackBar
        title={<Heading>{picture ? '製品の写真' : taken ? '撮った書類' : '書類を足す'}</Heading>}
        onBack={() => {
          if (taken) setLeaving(true);
          else leave();
        }}
      />
      <main className="column screen photo-form">
        {leaving && (
          <div role="alert" className="note stack">
            <p>まだ保存していません。撮った写真を捨てて戻りますか。</p>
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
        {!picture && (
          <fieldset className="orders">
            <legend className="visually-hidden">書類の種類</legend>
            {DOCUMENT_TYPES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={option === type}
                onClick={() => {
                  setType(option);
                }}
              >
                {DOCUMENT_NAMES[option]}
              </button>
            ))}
          </fieldset>
        )}
        {picture && !taken && (
          <p className="text">
            {calledName(product)}の写真を 1 枚付けます。一覧で、絵の代わりに出します。
          </p>
        )}
        {taken && (
          <ul className={picture ? 'photos photos-single' : 'photos'}>
            {pages.map((page, index) => {
              const label = picture
                ? PICTURE_NAME
                : `${String(index + 1)} ページ目：${name ?? DOCUMENT_NAMES[type]}`;
              return (
                <li key={page.id}>
                  <figure>
                    {page.jpeg && <Jpeg bytes={page.jpeg} alt={label} />}
                    <figcaption>{label}</figcaption>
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
        <div className="stack">
          <PhotoButton camera main={!taken} disabled={waiting} onPick={read}>
            {!taken ? '撮る' : picture ? '撮り直す' : 'もう 1 枚撮る'}
          </PhotoButton>
          <PhotoButton multiple={!picture} disabled={waiting} onPick={read}>
            {taken && picture ? 'ほかの写真を選ぶ' : '写真を選ぶ'}
          </PhotoButton>
        </div>
        <div role="status">{reading && <p className="aside">写真を読み込んでいます。</p>}</div>
        <div role="alert">
          {photoProblem && <p className="problem">{PHOTO_PROBLEMS[photoProblem]}</p>}
        </div>
        {taken ? (
          <>
            <p className="note">
              <strong>住所や電話番号が写っていませんか。</strong>
              保証に要らない所は、隠してから保存できます。
            </p>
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
            電波がない所でも足せます。つながったときに、自動で送ります。撮った写真は、端末によっては写真アプリにも残ります。
          </p>
        )}
        <div className="stack push-down">
          {taken && (
            <>
              <p className="aside">
                撮影した場所の情報は消し、暗号化して保存します。隠した所は元に戻せません。
              </p>
              <ProblemText problem={problem} text={problemTextFor(product)} />
              <button
                type="button"
                className="button button-main"
                aria-disabled={waiting || !writable}
                onClick={() => {
                  if (!waiting && writable) run(save);
                }}
              >
                {busy
                  ? '保存しています'
                  : picture
                    ? 'この写真を使う'
                    : `${String(pages.length)} ページを保存する`}
              </button>
            </>
          )}
        </div>
      </main>
    </>
  );
}

/** カメラか、写真の一覧を開くボタン */
function PhotoButton({
  camera = false,
  main = false,
  multiple = false,
  disabled,
  onPick,
  children,
}: {
  camera?: boolean;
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
        <Icon name={camera ? 'camera' : 'image'} />
        {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept="image/*"
        aria-label={camera ? 'カメラ' : '写真'}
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
