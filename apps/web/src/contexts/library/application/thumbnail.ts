import type { Bytes } from '@torisetsu/crypto';
import { MAX_THUMBNAIL_BYTES } from '@torisetsu/domain/library';
import { decodeBase64Url } from './base64-url.ts';
import { readImageHeader } from './image-header.ts';
import { THUMBNAIL_SIDE } from './photo.ts';

/**
 * 一覧に出す、製品の写真の小さな JPEG。記録の中身も信用せず、形式・大きさ・画素数を確かめる。
 * @returns 決まりに合わなければ null。絵を代わりに出す
 */
export function readThumbnail(text: string): Bytes | null {
  const bytes = decodeBase64Url(text);
  return bytes && isThumbnail(bytes) ? bytes : null;
}

export function isThumbnail(bytes: Bytes): boolean {
  const header = readImageHeader(bytes);
  return (
    bytes.length <= MAX_THUMBNAIL_BYTES &&
    header?.type === 'jpeg' &&
    Math.max(header.width, header.height) <= THUMBNAIL_SIDE
  );
}
