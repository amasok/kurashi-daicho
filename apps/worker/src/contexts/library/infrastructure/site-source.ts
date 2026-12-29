import {
  MAX_FETCH_URL_LENGTH,
  MAX_SITE_IMAGE_BYTES,
  MAX_SITE_IMAGES,
} from '@torisetsu/domain/library';
import type { SiteSource } from '../application/ports.ts';
import type { FileKind, Outside } from './outside.ts';

/**
 * ページを読む長さ (バイト)。圧縮を解いた後で数える。CPU の枠 (10 ミリ秒) から決める (docs/stage-4.md)
 */
export const PAGE_BYTES = 512 * 1024;
/**
 * `<body>` に入っていれば、ページの先頭からここまででやめる。`<img>` ごとに JavaScript を呼ぶので、
 * `<head>` より短くする
 */
export const BODY_END_BYTES = 256 * 1024;
/** ページを渡す 1 かけらの長さ。拾うのをやめるのは、かけらの切れ目なので、小さくする */
const CHUNK_BYTES = 4 * 1024;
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

/** 本文の画像。ほかになければ、メニューの画像も使う。`<footer>` の画像は、出てくる順で後ろになる */
const BODY_ORDER = 3;
const ASIDE_ORDER = 4;
/** `body` を付け、本文の前の `<img>` では JavaScript を呼ばない。候補にならないのに、CPU の枠を超える */
const BODY_IMAGE = 'body img';
const ASIDE_IMAGE = 'body header img, body nav img';
/** `<img>` をこれだけ見たら、残りは読まない。1 つずつ属性を読むので、代表の画像より重い */
const MAX_IMAGES = 100;
/** 本文の画像がこれだけ集まったら、残りは読まない。使えないものを除く前なので、返す数より多くする */
const ENOUGH_IN_BODY = 2 * MAX_SITE_IMAGES;
/** 幅か高さがこれより小さいと書いてあれば、アイコンや計測用とみなす */
const MIN_SIDE = 100;
/** `src` が空か、つなぎの画像のときに、本物が書いてある所 */
const IMAGE_SOURCES = ['src', 'data-src', 'srcset', 'data-srcset'];
/** 写真の道が受け付けない形式。ロゴと飾りに多い */
const UNUSABLE_FILE = /\.(?:svg|gif|avif)$/i;
/** `silicone` の中の `icon` などには当てない */
const DECORATION =
  /(?<!cata)logo(?:type)?s?(?![a-z])|(?<![a-z])(?:icon|sprite|spacer|banner|bnr|btn)s?(?![a-z])|ロゴ|アイコン|バナー/i;
/** 本物が届くまでのつなぎ。`class` では、本物の写真にも付く言葉なので、ファイルの名前だけで見る */
const PLACEHOLDER = /(?<![a-z])(?:blank|dummy|loading|placeholder)(?![a-z])/i;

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

/**
 * 画像の URL を、書いてあるまま拾う。`<head>` に代表の画像があれば、本文は読まない。
 * ページの文字は、どこにも渡さない
 */
async function findImages(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const found: { readonly order: number; readonly text: string }[] = [];
  const progress = { calls: 0, images: 0, ended: false, inBody: false, isAside: false };
  const add = (order: number | undefined, text: string | null) => {
    progress.calls += 1;
    progress.ended ||= progress.calls >= MAX_CALLS;
    if (progress.inBody || order === undefined || text === null || text.trim() === '') return;
    if (found.length < MAX_FOUND) found.push({ order, text: decodeEntities(text.trim()) });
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
        progress.inBody = true;
        progress.ended ||= found.length > 0;
      },
    })
    // 同じ画像で、下の `img` より先に呼ばれる
    .on(ASIDE_IMAGE, {
      element() {
        progress.isAside = true;
      },
    })
    .on(BODY_IMAGE, {
      element(image) {
        const order = progress.isAside ? ASIDE_ORDER : BODY_ORDER;
        progress.isAside = false;
        // かけらの残りの分も呼ばれるので、属性は読まない
        if (progress.ended) return;
        progress.images += 1;
        progress.ended ||= progress.images >= MAX_IMAGES;
        const text = photoIn(image);
        if (text === undefined) return;
        const same = found.findIndex((other) => other.text === text);
        if (same >= 0) {
          // メニューにも本文にもあれば、本文の画像として扱う
          if ((found[same]?.order ?? order) <= order) return;
          found.splice(same, 1);
        }
        const { length } = found.filter((other) => other.order === order);
        if (length < ENOUGH_IN_BODY) found.push({ order, text });
        progress.ended ||= order === BODY_ORDER && length + 1 >= ENOUGH_IN_BODY;
      },
    })
    .transform(new Response(firstBytes(body, PAGE_BYTES)));
  const reader = (page.body as ReadableStream<Uint8Array>).getReader();
  try {
    for (let bytes = 0; !progress.ended && !(progress.inBody && bytes >= BODY_END_BYTES);) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
    }
  } catch (error) {
    // 入れ子が深すぎる、途中で切れた、など。本文の画像がもう拾えていれば、それを使う
    if (!progress.inBody || found.length === 0) throw error;
  }
  await reader.cancel().catch(() => undefined);
  return found.sort((a, b) => a.order - b.order).map(({ text }) => text);
}

/** 製品の写真らしい `<img>` の URL。ロゴ・アイコン・飾りなら undefined */
function photoIn(image: Element): string | undefined {
  const isSmall = ['width', 'height'].some((name) => {
    const side = /^\s*(\d{1,5})(?:px)?\s*$/.exec(image.getAttribute(name) ?? '')?.[1];
    return side !== undefined && Number(side) < MIN_SIDE;
  });
  if (isSmall) return undefined;
  if (['class', 'alt'].some((name) => isDecoration(image.getAttribute(name) ?? ''))) {
    return undefined;
  }
  for (const name of IMAGE_SOURCES) {
    const value = (image.getAttribute(name) ?? '').slice(0, MAX_FETCH_URL_LENGTH + 1).trim();
    // `srcset` は、はじめの 1 つだけを使う
    const text = decodeEntities(
      name.endsWith('srcset') ? value.replace(/,?(?:\s.*)?$/s, '') : value,
    );
    if (isPhoto(text)) return text;
  }
  return undefined;
}

const isDecoration = (text: string): boolean => DECORATION.test(text.slice(-200));

function isPhoto(text: string): boolean {
  if (text === '' || text.length > MAX_FETCH_URL_LENGTH || /^data:/i.test(text)) return false;
  const path = text.replace(/[?#].*$/s, '').replace(/^(?:https?:)?\/\/[^/]*/i, '');
  // 名前と、すぐ上のフォルダだけを見る。製品の名前が入る所まで見ると、外しすぎる
  const name = path.split('/').slice(-2).join('/');
  return !UNUSABLE_FILE.test(path) && !PLACEHOLDER.test(name) && !isDecoration(name);
}

/** 先頭の `limit` バイトだけを、小さく分けて流し、残りは受け取らずに切る */
function firstBytes(body: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let left = limit;
  let rest = new Uint8Array(0);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (rest.length === 0 && left > 0) {
        const { value, done } = await reader.read();
        if (done) left = 0;
        else rest = value.slice(0, left);
      }
      if (rest.length > 0) {
        controller.enqueue(rest.subarray(0, CHUNK_BYTES));
        left -= Math.min(rest.length, CHUNK_BYTES);
        rest = rest.subarray(CHUNK_BYTES);
      }
      if (left > 0) return;
      controller.close();
      await reader.cancel().catch(() => undefined);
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
