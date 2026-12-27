import { MAX_SITE_IMAGE_BYTES, MAX_SITE_IMAGES } from '@torisetsu/domain/library';
import type { SiteSource } from '../application/ports.ts';
import type { FileKind, Outside } from './outside.ts';

/**
 * ページを読む長さ (バイト)。圧縮を解いた後で数える。代表の画像は `<head>` に書くので、足りる見込み。
 * CPU の枠 (10 ミリ秒) から決める (docs/stage-4.md)
 */
export const PAGE_BYTES = 512 * 1024;
/** 拾う候補の数。使えないものを除く前なので、返す数より多くする */
const MAX_FOUND = 20;

const startsWith = (head: Uint8Array, mark: readonly number[], at = 0): boolean =>
  mark.every((byte, index) => head[at + index] === byte);

/** 写真の道が受け付ける形式のうち、サイトで使われるもの。SVG は受け付けない */
const IMAGE: FileKind<'not_image'> = {
  accept: 'image/jpeg, image/png, image/webp',
  markBytes: 12,
  matches: (head) =>
    startsWith(head, [0xff, 0xd8, 0xff]) ||
    startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    // RIFF????WEBP
    (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)),
  mismatch: 'not_image',
  maxBytes: MAX_SITE_IMAGE_BYTES,
};

/** `<meta>` の名前ごとの、候補にする順番 */
const META = new Map([
  ['og:image:secure_url', 0],
  ['og:image', 0],
  ['og:image:url', 0],
  ['twitter:image', 1],
  ['twitter:image:src', 1],
]);
const LINK_ORDER = 2;
/**
 * 名前で絞ってから呼ばせる。`<meta>` ごとに JavaScript を呼ぶと、CPU の枠を超える。
 * `property` と `name` は、取り違えているサイトがある
 */
const IMAGE_META = ['property', 'name']
  .flatMap((attribute) => [
    `meta[${attribute}^="og:image" i]`,
    `meta[${attribute}^="twitter:image" i]`,
  ])
  .join(', ');
/** 拾うものがこれだけ続いたら、残りは読まない */
const MAX_CALLS = 100;

/** 公式サイトのページと画像。取りに行くのは outside.ts */
export const siteSource = (outside: Outside): SiteSource => ({
  accepts: (url) => outside.read(url) !== undefined,

  async images(url) {
    const found = await outside.page(url, async (body, base) => {
      const texts = await findImages(body);
      // 相対の URL は、転送をたどった後のページから読む。ページに書かれた URL も信用せず、同じ確かめを通す
      const urls = texts.flatMap((text) => outside.read(absolute(text, base)) ?? []);
      return [...new Set(urls)].slice(0, MAX_SITE_IMAGES);
    });
    if ('reason' in found) return found;
    return found.length > 0 ? found : { reason: 'no_image', retryable: false };
  },

  open: (url) => outside.open(url, IMAGE),
});

/** `http:` と書いてあっても、取りに行くのは `https:` だけ */
function absolute(text: string, base: string): string {
  const url = URL.parse(text, base);
  if (url?.protocol === 'http:' && url.port === '') url.protocol = 'https:';
  return url?.href ?? '';
}

/** 代表の画像の URL を、書いてあるまま拾う。ページの文字は、どこにも渡さない */
async function findImages(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const found: { readonly order: number; readonly text: string }[] = [];
  const progress = { calls: 0, ended: false };
  const add = (order: number | undefined, text: string | null) => {
    progress.calls += 1;
    progress.ended ||= progress.calls >= MAX_CALLS;
    if (order !== undefined && text !== null && text.trim() !== '' && found.length < MAX_FOUND) {
      found.push({ order, text: decodeEntities(text.trim()) });
    }
  };
  const page = new HTMLRewriter()
    .on(IMAGE_META, {
      element(meta) {
        const name = meta.getAttribute('property') ?? meta.getAttribute('name') ?? '';
        add(META.get(name.toLowerCase()), meta.getAttribute('content'));
      },
    })
    .on('link[rel="image_src" i]', {
      element(link) {
        add(LINK_ORDER, link.getAttribute('href'));
      },
    })
    .on('body', {
      element() {
        progress.ended = true;
      },
    })
    .transform(new Response(firstBytes(body, PAGE_BYTES)));
  const reader = (page.body as ReadableStream<Uint8Array>).getReader();
  // 本文が始まったら、残りは読まない
  while (!progress.ended && !(await reader.read()).done);
  await reader.cancel().catch(() => undefined);
  return found.sort((a, b) => a.order - b.order).map(({ text }) => text);
}

/** 先頭の `limit` バイトだけを流し、残りは受け取らずに切る */
function firstBytes(body: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let left = limit;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (value) controller.enqueue(value.subarray(0, left));
      left -= value?.length ?? 0;
      if (!done && left > 0) return;
      controller.close();
      if (!done) await reader.cancel().catch(() => undefined);
    },
    cancel: () => reader.cancel(),
  });
}

const NAMED: Partial<Record<string, string>> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
};

/** 属性の値は、`&amp;` などが書いてあるまま渡される。URL に出てくるものだけを戻す */
const decodeEntities = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (all, ...groups) => {
    const [decimal, hex, name] = groups as (string | undefined)[];
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? all;
    const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
