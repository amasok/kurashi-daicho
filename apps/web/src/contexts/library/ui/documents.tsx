import { type DocumentType, documentsInUse, pictureOf } from '@torisetsu/domain/library';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { Jpeg, ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { bytesText, type Delivery, pagesOf, PICTURE_NAME, progressText } from './messages.ts';
import { documentPath, newDocumentPath, picturePath } from './navigation.ts';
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

/** 製品の画面に出す、書類の一覧 */
export function Documents({
  state,
  navigation: { Link },
  entry,
  disabled,
  asking,
}: Pick<ScreenProps, 'state' | 'navigation'> & {
  entry: ProductEntry;
  disabled: boolean;
  /** 説明書がなければ、撮ってもらう */
  asking: boolean;
}) {
  const { id, product, unsentFiles } = entry;
  const documents = documentsInUse(product);
  const manual = documents.find(({ type }) => type === 'manual');
  const picture = pictureOf(product);
  const rest = documents.filter((document) => document !== manual);
  const progress = state.progress?.id === id ? state.progress : null;
  const waits = ({ files }: { files: readonly { id: string }[] }) =>
    files.some((file) => unsentFiles.includes(file.id));
  return (
    <section className="section" aria-label="書類">
      {manual ? (
        <Link to={documentPath(id, manual.id)} className="button button-main">
          <Icon name="document" />
          {manual.name}を開く
        </Link>
      ) : (
        asking &&
        !disabled && (
          <div className="dashed">
            <h2>説明書がまだありません</h2>
            <p className="aside">紙の説明書を撮っておくと、いつでも見られます。</p>
            <Link to={newDocumentPath(id)} className="button button-main">
              <Icon name="camera" />
              説明書を撮る
            </Link>
          </div>
        )
      )}
      <div role="status">
        {progress ? (
          <p className="waiting">{progressText(progress)}</p>
        ) : (
          unsentFiles.length > 0 && (
            <p className="waiting">写真 {unsentFiles.length} 枚を、まだ送っていません</p>
          )
        )}
      </div>
      <ul className="rows">
        {rest.map((document) => (
          <li key={document.id}>
            <Link to={documentPath(id, document.id)}>
              <Icon name="document" />
              <div>
                <strong>{document.name}</strong>
                <span>
                  {pagesOf(document)} ページ /{' '}
                  {bytesText(document.files.reduce((total, { size }) => total + size, 0))}
                  {waits(document) && ' / まだ送っていません'}
                </span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        ))}
        {!disabled && (
          <>
            <li>
              <Link to={newDocumentPath(id)}>
                <Icon name="add" />
                <div>
                  <strong>書類を足す</strong>
                  <span>撮る、または写真を選ぶ</span>
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
            <li>
              <Link to={picturePath(id)}>
                <Icon name="camera" />
                <div>
                  <strong>製品の写真を{picture ? '替える' : '付ける'}</strong>
                  <span>一覧で、絵の代わりに出します</span>
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
          </>
        )}
      </ul>
    </section>
  );
}

export const DOCUMENT_TYPES: readonly DocumentType[] = ['manual', 'warranty', 'receipt', 'other'];
