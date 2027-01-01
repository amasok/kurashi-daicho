import {
  accepts,
  documentsInUse,
  hasManual,
  kindOf,
  linkHost,
  linksOf,
  MANUAL_ITEM,
  manualToFetch,
  oneLine,
  pictureOf,
  type ProductDocument,
  type ProductLink,
  uncheckedItems,
  warrantyGroups,
} from '@torisetsu/domain/library';
import { useId } from 'react';
import type { Library } from '../application/library.ts';
import { isOnDevice } from '../application/placing.ts';
import type { ProductEntry } from '../application/state.ts';
import { Jpeg, ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  agentName,
  bytesText,
  type Delivery,
  filesText,
  nounOf,
  pagesOf,
  PICTURE_NAME,
  placingText,
  progressText,
} from './messages.ts';
import { ManualFailed, ManualOnItsWay, ManualSource } from './manual.tsx';
import { documentPath, linkPath, newDocumentPath, picturePath } from './navigation.ts';
import { ProblemText, useAction } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { useFile } from './use-file.ts';

/** 製品の写真。小さな絵をすぐに出し、元の大きさのものが開けたら替える */
export function LargePicture({
  library,
  entry: { id, product },
  delivery,
}: Pick<ScreenProps, 'library' | 'delivery'> & { entry: ProductEntry }) {
  const documentId = pictureOf(product)?.documentId;
  const file = product.documents.find((document) => document.id === documentId)?.files[0];
  const small = <ProductImage product={product} width={176} />;
  return (
    <div className="product-picture">
      {file ? (
        <FullPicture library={library} id={id} file={file} delivery={delivery} small={small} />
      ) : (
        small
      )}
    </div>
  );
}

function FullPicture({
  library,
  id,
  file,
  delivery,
  small,
}: {
  library: Library;
  id: string;
  file: Parameters<typeof useFile>[2];
  delivery: Delivery;
  small: React.ReactNode;
}) {
  const opened = useFile(library, id, file, delivery);
  return opened?.status === 'opened' ? (
    <Jpeg bytes={opened.bytes} alt={PICTURE_NAME} className="large-photo" />
  ) : (
    small
  );
}

type DeviceState = ScreenProps['state'];

const isHere = ({ files }: ProductDocument, { device }: DeviceState): boolean =>
  files.every((file) => isOnDevice(device, file));

/** つながっていないので、いまは開けない。端末に置けないときは、開いてみるまで分からない */
const isAway = (document: ProductDocument, state: DeviceState, online: boolean): boolean =>
  !online && state.kept && !isHere(document, state);

/** 書類とリンクの行。`ul.rows` の中に並べる */
export function DocumentRows({
  state,
  online,
  Link,
  entry: { id, unsentFiles },
  disabled,
  documents,
  links,
}: Pick<ScreenProps, 'state' | 'online'> & {
  Link: ScreenProps['navigation']['Link'];
  entry: ProductEntry;
  disabled: boolean;
  documents: readonly ProductDocument[];
  links: readonly ProductLink[];
}) {
  const waits = ({ files }: ProductDocument) => files.some((file) => unsentFiles.includes(file.id));
  const detailOf = (document: ProductDocument) =>
    isAway(document, state, online)
      ? 'この端末にはまだありません。つながると開けます'
      : !online && state.kept
        ? `この端末で読めます${waits(document) ? ' / まだ送っていません' : ''}`
        : `${String(pagesOf(document))} ページ / ${bytesText(
            document.files.reduce((total, { size }) => total + size, 0),
          )}${waits(document) ? ' / まだ送っていません' : ''}`;
  return (
    <>
      {documents.map((document) => (
        <li key={document.id}>
          <Link to={documentPath(id, document.id)}>
            <Icon name={isAway(document, state, online) ? 'offline' : 'document'} />
            <div>
              <strong>{oneLine(document.name)}</strong>
              <span>{detailOf(document)}</span>
            </div>
            <Icon name="forward" size={20} />
          </Link>
        </li>
      ))}
      {links.map((link) => {
        const host = linkHost(link.url);
        const name = oneLine(link.name);
        return (
          <li key={link.id}>
            <a href={host && link.url} target="_blank" rel="noopener noreferrer">
              <Icon name="link" />
              <div>
                <strong>{name}</strong>
                <span>
                  リンク / {host ?? '開けない URL です'}
                  {host && !online && ' / つながると開けます'}
                </span>
                {host && <span className="visually-hidden">新しいタブで開きます</span>}
              </div>
            </a>
            {!disabled && (
              <Link
                to={linkPath(id, link.id)}
                className="row-action"
                aria-label={`${name} のリンクを直す`}
              >
                直す
              </Link>
            )}
          </li>
        );
      })}
    </>
  );
}

/** 製品の画面に出す、書類の一覧。保証に結び付けたものは、`Warranties` に出す */
export function Documents({
  library,
  state,
  online,
  navigation: { Link },
  entry,
  disabled,
  viewOnly,
  asking,
}: Pick<ScreenProps, 'library' | 'state' | 'online' | 'navigation'> & {
  entry: ProductEntry;
  disabled: boolean;
  /** 「見るだけ」の保管庫のもの */
  viewOnly: boolean;
  /** 説明書がなければ、足してもらう */
  asking: boolean;
}) {
  const { id, product, unsentFiles } = entry;
  const kind = kindOf(product);
  const isProduct = kind === 'product';
  /** 「人」には足せない。前の画面で入れたものは、見せて消せるようにする */
  const canAdd = !disabled && accepts(kind, 'documents');
  const documents = documentsInUse(product);
  const picture = pictureOf(product);
  const progress = state.progress?.id === id ? state.progress : null;
  /** 保証に結び付けたものは、保証のまとまりに出す */
  const grouped = new Set(
    warrantyGroups(product).flatMap((group) =>
      [...group.documents, ...group.links].map((item) => item.id),
    ),
  );
  const loose = documents.filter((document) => !grouped.has(document.id));
  const manual = loose.find(({ type }) => type === 'manual');
  const opensManual = manual && !isAway(manual, state, online);
  const rest = loose.filter((document) => document !== manual || !opensManual);
  if (
    (viewOnly || !accepts(kind, 'documents')) &&
    documents.length === 0 &&
    linksOf(product).length === 0
  ) {
    return null;
  }
  return (
    <section className="section" aria-label="書類">
      {!isProduct && <h2>書類と写真</h2>}
      {!isProduct && canAdd && documents.length === 0 && (
        <p className="aside">説明書や証券を、写真か PDF で入れられます。</p>
      )}
      {opensManual ? (
        <Link to={documentPath(id, manual.id)} className="button button-main">
          <Icon name="document" />
          {oneLine(manual.name)}を開く
        </Link>
      ) : (
        asking &&
        isProduct &&
        !disabled &&
        !hasManual(product) &&
        (manualToFetch(product) ? (
          <ManualOnItsWay state={state} online={online} id={id} />
        ) : product.manual?.status === 'failed' ? (
          <ManualFailed library={library} id={id} manual={product.manual} Link={Link} />
        ) : (
          <div className="dashed">
            <h2>説明書がまだありません</h2>
            {product.manual && product.agent ? (
              <>
                <p className="text">
                  {/* 後から直したエージェントが、登録したとは限らない */}
                  {product.agent.action === 'added' ? agentName(product.agent) : 'エージェント'}
                  が登録したときに、説明書は付いていませんでした。紙の説明書を撮るか、PDF
                  を選んでください。
                </p>
                <Link to={newDocumentPath(id)} className="button button-main">
                  <Icon name="camera" />
                  説明書を撮る
                </Link>
                <Link to={newDocumentPath(id)} className="button">
                  <Icon name="document" />
                  PDF を選ぶ
                </Link>
              </>
            ) : (
              <>
                <p className="aside">
                  紙の説明書を撮るか、PDF を足しておくと、いつでも見られます。
                </p>
                <Link to={newDocumentPath(id)} className="button button-main">
                  <Icon name="add" />
                  説明書を足す
                </Link>
              </>
            )}
          </div>
        ))
      )}
      {/* 確かめるまでは、「合っています」と一緒に出す */}
      {(viewOnly || !uncheckedItems(product).includes(MANUAL_ITEM)) && (
        <ManualSource product={product} />
      )}
      <div role="status">
        {progress ? (
          <p className="waiting">{progressText(progress)}</p>
        ) : (
          unsentFiles.length > 0 && (
            <p className="waiting">{filesText(product, unsentFiles)}を、まだ送っていません</p>
          )
        )}
      </div>
      <ul className="rows">
        <DocumentRows
          {...{ state, online, Link, entry, disabled }}
          documents={rest}
          links={linksOf(product).filter((link) => !grouped.has(link.id))}
        />
        {canAdd && (
          <>
            <li>
              <Link to={newDocumentPath(id)}>
                <Icon name="add" />
                <div>
                  <strong>書類を足す</strong>
                  <span>撮る、写真か PDF を選ぶ、リンクを貼る</span>
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
            <li>
              <Link to={picturePath(id)}>
                <Icon name="camera" />
                <div>
                  <strong>
                    {isProduct ? '製品の写真' : '写真'}を{picture ? '替える' : '付ける'}
                  </strong>
                  <span>
                    {product.siteUrl === undefined
                      ? '一覧で、絵の代わりに出します'
                      : '撮る、写真を選ぶ、公式サイトから取ってくる'}
                  </span>
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
          </>
        )}
      </ul>
      {state.kept && documents.length > 0 && (
        <PlaceChoice
          library={library}
          state={state}
          online={online}
          id={id}
          noun={nounOf(product)}
          held={documents.every((document) => isHere(document, state))}
        />
      )}
    </section>
  );
}

/** この製品の書類を、まとめて端末に置く */
function PlaceChoice({
  library,
  state,
  online,
  id,
  noun,
  held,
}: Pick<ScreenProps, 'library' | 'state' | 'online'> & {
  id: string;
  /** 「製品」か「記録」 */
  noun: string;
  /** すべて、もう端末にある */
  held: boolean;
}) {
  const [busy, problem, run] = useAction();
  const inputId = useId();
  const chosen = state.device.placed.has(id);
  return (
    <>
      <div className="choice">
        <input
          id={inputId}
          type="checkbox"
          checked={chosen}
          aria-describedby={`${inputId}-detail`}
          onChange={() => {
            if (!busy) run(() => library.placeOnDevice(id, !chosen));
          }}
        />
        <div>
          <label htmlFor={inputId}>この{noun}の書類を端末に置く</label>
          <p id={`${inputId}-detail`} role="status">
            {!chosen
              ? '選ぶと、電波がない所でも、いつでも読めます。'
              : held
                ? 'すべて、この端末にあります。'
                : !online
                  ? '次につながったときに取り込みます。'
                  : placingText(state.placeProblem)}
          </p>
        </div>
      </div>
      <ProblemText problem={problem} />
    </>
  );
}
