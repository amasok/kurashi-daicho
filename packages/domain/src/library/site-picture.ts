import { readFetchUrl } from './fetch-url.ts';
import { pictureOf } from './picture.ts';
import type { Picture, Product } from './product.ts';

/** 公式サイトから画像を取ってこられなかった理由。記録に残すのも、画面に出すのも、この中のものだけ */
export const IMAGE_PROBLEMS = [
  /** ページか画像が、もうない */
  'not_found',
  /** ページに、代表の画像がない */
  'no_image',
  /** 受け付ける形式の画像ではない */
  'not_image',
  'too_large',
  /** 大きさが分からない。圧縮して返された、など */
  'unknown_size',
  /** つながらない、断られた、取りに行けない所に転送された、など */
  'unreachable',
] as const;
export type ImageProblem = (typeof IMAGE_PROBLEMS)[number];

/** 端末で開いてみて分かる理由も入れる */
export type SitePictureFailure = ImageProblem | 'broken';

/** サーバーが流す画像の大きさの上限 (バイト) */
export const MAX_SITE_IMAGE_BYTES = 10_000_000;
/** 1 つのページから返す、画像の候補の数 */
export const MAX_SITE_IMAGES = 5;

export interface WaitingSitePicture {
  /** 公式サイト */
  readonly url: string;
  /** これから作る書類の ID */
  readonly documentId: string;
  /** もう試した回数 */
  readonly tries: number;
}

type Target = Pick<Product, 'siteUrl' | 'sitePicture' | 'picture' | 'documents'>;

/** 次に開いた端末が、画像を取りに行く公式サイト。写真がもうあれば、行かない */
export function sitePictureToFetch(product: Target): WaitingSitePicture | undefined {
  const { status, url, documentId, tries = 0 } = product.sitePicture ?? {};
  return status === 'found' &&
    url !== undefined &&
    url === product.siteUrl &&
    documentId !== undefined &&
    !pictureOf(product)
    ? { url, documentId, tries }
    : undefined;
}

/** エージェントが公式サイトを渡した。写真がなく、サーバーが行ってよい所なら、端末に取ってきてもらう */
export function withSitePictureWanted(product: Product, documentId: string): Product {
  const { siteUrl } = product;
  if (siteUrl === undefined || readFetchUrl(siteUrl) === undefined || pictureOf(product)) {
    return withoutStaleSitePicture(product);
  }
  return { ...product, sitePicture: { status: 'found', url: siteUrl, documentId } };
}

/** 間を空けて、また試す。`editedAt` は変えない */
export const withSitePictureTried = (product: Product, tries: number): Product =>
  product.sitePicture ? { ...product, sitePicture: { ...product.sitePicture, tries } } : product;

/** 取ってこられなかった。人が直したのではないので、`editedAt` は変えない */
export const withFailedSitePicture = (product: Product, reason: SitePictureFailure): Product =>
  product.sitePicture
    ? { ...product, sitePicture: { ...product.sitePicture, status: 'failed', reason } }
    : product;

/** 写真が付いたか、公式サイトが変わったら、取りに行くことはもうない */
export function withoutStaleSitePicture(product: Product): Product {
  const { sitePicture, siteUrl } = product;
  if (!sitePicture || (sitePicture.url === siteUrl && !pictureOf(product))) return product;
  const plain = { ...product };
  delete plain.sitePicture;
  return plain;
}

/**
 * `sitePicture` から作った写真を、作る前に戻す。ほかの変更は残す
 * @param base 作る前の記録
 */
export function withoutFetchedPicture(product: Product, base: Product): Product {
  const { sitePicture } = base;
  const isFetched = (id: string) => id === sitePicture?.documentId;
  if (
    !sitePicture ||
    base.documents.some(({ id }) => isFetched(id)) ||
    !product.documents.some(({ id }) => isFetched(id))
  ) {
    return product;
  }
  const { picture, ...rest } = product;
  const documents = product.documents.filter(({ id }) => !isFetched(id));
  // 取ってきた後に、人が消したか、ほかの写真に替えていたら、もう待たない
  if (!picture || !isFetched(picture.documentId)) {
    return { ...rest, documents, ...(picture && { picture }) };
  }
  return { ...rest, documents, ...(base.picture && { picture: base.picture }), sitePicture };
}

/** `base` の後に付いた写真 */
const addedPicture = (product: Product, base: Product) => {
  const documentId = pictureOf(product)?.documentId;
  const isOld = base.documents.some(({ id }) => id === documentId);
  return isOld ? undefined : product.documents.find(({ id }) => id === documentId);
};

/**
 * 待ち始める前の記録から直した人の写真と、端末が取ってきた写真がぶつかったら、取ってきたほうを外す
 * @param other もう片方の記録
 */
export function withoutPictureBeside(product: Product, other: Product, base: Product): Product {
  const fetched = addedPicture(product, base);
  const taken = addedPicture(other, base);
  const isFetched = fetched?.type === 'other' && fetched.sourceUrl !== undefined;
  if (!isFetched || !taken || taken.sourceUrl !== undefined) return product;
  const plain = {
    ...product,
    documents: product.documents.filter(({ id }) => id !== fetched.id),
  };
  delete (plain as { picture?: Picture }).picture;
  // 前の写真と比べて、もう片方だけが替えたことにする
  return { ...plain, ...(base.picture && { picture: base.picture }) };
}
