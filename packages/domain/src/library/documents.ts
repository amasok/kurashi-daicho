import { withoutGoneManual } from './agent-mark.ts';
import { linksOf } from './links.ts';
import { documentsInUse, pictureOf, type WithDocuments } from './picture.ts';
import { withoutStaleSitePicture } from './site-picture.ts';
import {
  DELETED_LIFETIME,
  type Product,
  type ProductDocument,
  type ProductFile,
} from './product.ts';

/** サーバーがファイルを片付ける間隔 (ミリ秒)。Cron は 1 日 1 回 */
const CLEANUP_INTERVAL = 24 * 60 * 60_000;

/** 説明書があるか。リンクで貼ってあれば、足してもらわなくてよい */
export const hasManual = (product: Pick<Product, 'documents' | 'links'>): boolean =>
  [...documentsInUse(product), ...linksOf(product)].some(({ type }) => type === 'manual');

/** 消した印の付いた書類。`deletedAt` は端末の時計なので、戻せる日を過ぎたかどうかは、ここでは決めない */
export const deletedDocuments = ({ documents }: WithDocuments): ProductDocument[] =>
  documents.filter(({ deletedAt }) => deletedAt !== undefined);

/** サーバーから受け取った記録。日時は、どちらもサーバーの時計 */
export interface ReceivedRecord {
  readonly product: WithDocuments;
  /** この版が書かれた日時 */
  readonly changedAt: number;
  /** この版が最新だと確かめた日時 */
  readonly checkedAt: number;
}

/**
 * 消した書類のうち、ファイルがサーバーに残っていないと言えるもの。
 * この版が書かれたときには、もう消えていた。それから 30 日と、片付けが済むまでの 1 日がたてば、
 * 端末の時計で付けた `deletedAt` がいつであっても、もう戻せない
 */
export const expiredDocuments = ({
  product,
  changedAt,
  checkedAt,
}: ReceivedRecord): ProductDocument[] =>
  checkedAt < changedAt + DELETED_LIFETIME + CLEANUP_INTERVAL ? [] : deletedDocuments(product);

/**
 * もう戻せない書類を、並びからなくす。記録の大きさの上限を埋め続けないため
 * @param expired `expiredDocuments` の結果。その後に戻したか、消し直したものは残す
 */
export function withoutExpired(product: Product, expired: readonly ProductDocument[]): Product {
  const times = new Map(expired.map(({ id, deletedAt }) => [id, deletedAt]));
  const documents = product.documents.filter(
    ({ id, deletedAt }) => deletedAt === undefined || times.get(id) !== deletedAt,
  );
  return documents.length === product.documents.length
    ? product
    : settled({ ...product, documents });
}

/**
 * 書類を足す
 * @param thumbnail 製品の写真として足すときの、小さな JPEG。前の写真は、消したことにする
 */
export function addDocument(
  product: Product,
  document: ProductDocument,
  now: number,
  thumbnail?: string,
): Product {
  const replaced = thumbnail === undefined ? undefined : pictureOf(product)?.documentId;
  const from = replaced === undefined ? product : removeDocument(product, replaced, now);
  return settled({
    ...edited(from, now),
    documents: [...from.documents, document],
    ...(thumbnail !== undefined && { picture: { documentId: document.id, thumbnail } }),
  });
}

/** 消した印を付ける。30 日の間は戻せる */
export const removeDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: product.documents.map((document) =>
      document.id === id ? { ...document, deletedAt: now } : document,
    ),
  });

/** 並びからなくす。もう戻せない */
export const dropDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: product.documents.filter((document) => document.id !== id),
  });

export const restoreDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: product.documents.map((document) => {
      if (document.id !== id) return document;
      const restored = { ...document };
      delete restored.deletedAt;
      return restored;
    }),
  });

/**
 * ファイルを、暗号化し直したものに替える
 * @param replaced 替える前の ID ごとの、新しいファイル。null は、もう手元にもないので外す。ファイルのなくなった書類も外す
 */
export function replaceFiles(
  product: Product,
  replaced: ReadonlyMap<string, ProductFile | null>,
): Product {
  const documents = product.documents.flatMap((document) => {
    if (!document.files.some(({ id }) => replaced.has(id))) return [document];
    const files = document.files.flatMap((file) => {
      const next = replaced.get(file.id);
      return next === undefined ? [file] : (next ?? []);
    });
    return files.length > 0 ? [{ ...document, files }] : [];
  });
  return settled({ ...product, documents });
}

const edited = (product: Product, now: number): Product => ({ ...product, editedAt: now });

/** 写真の書類がなくなったら、小さな絵も残さない。説明書が付いたら、「説明書がない」という状態も残さない。写真の取り置きも同じ */
export function settled(product: Product): Product {
  const plain = { ...product };
  if (plain.picture && !pictureOf(plain)) delete plain.picture;
  if (plain.manual && hasManual(plain)) delete plain.manual;
  return withoutStaleSitePicture(withoutGoneManual(plain));
}
