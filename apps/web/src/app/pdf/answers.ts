import { MAX_LINKS, MAX_PAGE_PIXELS, MAX_PAGE_SIDE, type RoomAnswer } from './room/messages.ts';

export interface PdfLink {
  /** https: か http: だけ */
  readonly url: string;
  /** ページの左上からの位置と大きさ。ページの幅と高さを 1 とした割合 */
  readonly box: readonly [x: number, y: number, width: number, height: number];
}

const MAX_PAGES = 10_000;
const MAX_URL_LENGTH = 2000;
const MAX_NAME_LENGTH = 200;
const REASONS = ['not-pdf', 'password', 'broken'] as const;

/**
 * 部屋から来たものを、決めた形のものだけにする。形が違えば null。
 *
 * 部屋は乗っ取られているかもしれないので、型を信じない。
 */
export function readAnswer(value: unknown): RoomAnswer | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'opened': {
      const { pages } = value;
      if (typeof pages !== 'number' || !Number.isInteger(pages)) return null;
      return pages >= 1 && pages <= MAX_PAGES ? { type: 'opened', pages } : null;
    }
    case 'drawn': {
      const { image, links, incomplete } = value;
      if (!(image instanceof ImageBitmap)) return null;
      const { width, height } = image;
      if (
        !Array.isArray(links) ||
        Math.max(width, height) > MAX_PAGE_SIDE ||
        width * height > MAX_PAGE_PIXELS
      ) {
        image.close();
        return null;
      }
      return {
        type: 'drawn',
        image,
        links: links.slice(0, MAX_LINKS).flatMap(readLink),
        incomplete: incomplete === true,
      };
    }
    case 'failed': {
      const reason = REASONS.find((known) => known === value.reason);
      return reason ? { type: 'failed', reason } : null;
    }
    case 'need':
      return typeof value.name === 'string' && value.name.length <= MAX_NAME_LENGTH
        ? { type: 'need', name: value.name }
        : null;
    default:
      return null;
  }
}

function readLink(value: unknown): { url: string; box: [number, number, number, number] }[] {
  if (!isObject(value) || typeof value.url !== 'string' || !Array.isArray(value.box)) return [];
  if (value.url.length > MAX_URL_LENGTH) return [];
  if (!URL.canParse(value.url)) return [];
  const url = new URL(value.url);
  if (!['https:', 'http:'].includes(url.protocol)) return [];
  const box = value.box as unknown[];
  if (!box.every((part) => typeof part === 'number' && Number.isFinite(part))) return [];
  const [x = 0, y = 0, width = 0, height = 0] = box as number[];
  // ページの外にはみ出して、ほかのボタンに重ならないようにする
  const [left, top] = [clamp(x), clamp(y)];
  const [right, bottom] = [clamp(x + width), clamp(y + height)];
  if (right <= left || bottom <= top) return [];
  return [{ url: url.href, box: [left, top, right - left, bottom - top] }];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
