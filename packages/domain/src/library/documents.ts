import { withoutGoneManual } from './agent-mark.ts';
import { linksOf } from './links.ts';
import {
  DELETED_LIFETIME,
  type Picture,
  type Product,
  type ProductDocument,
  type ProductFile,
} from './product.ts';

/** 書類を見るだけの所では、新しい画面が書いた製品も受け取る */
type WithDocuments = Pick<Product, 'documents' | 'picture'>;

/** 消していない書類 */
export const documentsInUse = ({ documents }: WithDocuments): ProductDocument[] =>
  documents.filter(({ deletedAt }) => deletedAt === undefined);

/** 説明書があるか。リンクで貼ってあれば、足してもらわなくてよい */
export const hasManual = (product: Pick<Product, 'documents' | 'links'>): boolean =>
  [...documentsInUse(product), ...linksOf(product)].some(({ type }) => type === 'manual');

/** 消した書類のうち、まだ戻せるもの。最近消したものから */
export const recentlyDeleted = ({ documents }: WithDocuments, now: number): ProductDocument[] =>
  documents
    .filter((document) => isRestorable(document, now))
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));

const isRestorable = ({ deletedAt }: ProductDocument, now: number): boolean =>
  deletedAt !== undefined && now < deletedAt + DELETED_LIFETIME;

/** 製品の写真。指している書類がなければ、写真もないものとする */
export function pictureOf(product: WithDocuments): Picture | undefined {
  const { picture } = product;
  return picture && documentsInUse(product).some(({ id }) => id === picture.documentId)
    ? picture
    : undefined;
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
    documents: [...kept(from, now), document],
    ...(thumbnail !== undefined && { picture: { documentId: document.id, thumbnail } }),
  });
}

/** 消した印を付ける。30 日の間は戻せる */
export const removeDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: kept(product, now).map((document) =>
      document.id === id ? { ...document, deletedAt: now } : document,
    ),
  });

/** 並びからなくす。もう戻せない */
export const dropDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: kept(product, now).filter((document) => document.id !== id),
  });

export const restoreDocument = (product: Product, id: string, now: number): Product =>
  settled({
    ...edited(product, now),
    documents: kept(product, now).map((document) => {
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

/** 戻せる日を過ぎた書類は、ファイルがもう残っていないので、並びからなくす */
const kept = ({ documents }: Product, now: number): ProductDocument[] =>
  documents.filter((document) => document.deletedAt === undefined || isRestorable(document, now));

/** 写真の書類がなくなったら、小さな絵も残さない。説明書が付いたら、「説明書がない」という状態も残さない */
export function settled(product: Product): Product {
  const plain = { ...product };
  if (plain.picture && !pictureOf(plain)) delete plain.picture;
  if (plain.manual && hasManual(plain)) delete plain.manual;
  return withoutGoneManual(plain);
}
