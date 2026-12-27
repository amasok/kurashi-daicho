import type { Picture, Product, ProductDocument } from './product.ts';

/** 書類を見るだけの所では、新しい画面が書いた製品も受け取る */
export type WithDocuments = Pick<Product, 'documents' | 'picture'>;

/** 消していない書類 */
export const documentsInUse = ({ documents }: WithDocuments): ProductDocument[] =>
  documents.filter(({ deletedAt }) => deletedAt === undefined);

/** 製品の写真。指している書類がなければ、写真もないものとする */
export function pictureOf(product: WithDocuments): Picture | undefined {
  const { picture } = product;
  return picture && documentsInUse(product).some(({ id }) => id === picture.documentId)
    ? picture
    : undefined;
}
