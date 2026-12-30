// 写真を広げて JPEG にするところの、失敗の道。画素の出来は e2e が確かめる。
// 広げた画像とキャンバスはメモリを大きく使うので、どう終わっても残さないこと。写真は架空のもの
import type { Bytes } from '@torisetsu/crypto';
import { MAX_THUMBNAIL_BYTES } from '@torisetsu/domain/library';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UNEDITED } from '../src/contexts/library/application/photo.ts';
import { createPhotos } from '../src/contexts/library/infrastructure/photos.ts';
import { heic, jpeg, png } from './support/photos.ts';

interface Drawn {
  width: number;
  height: number;
}
let canvases: Drawn[];
/** 広げてから閉じるまでの画像の数 */
let bitmaps: { open: number; most: number };
let decoded: { width: number; height: number } | null;
let hasContext: boolean;
let encode: (quality: number) => Blob | null;
const decode = vi.fn();

beforeEach(() => {
  canvases = [];
  bitmaps = { open: 0, most: 0 };
  decoded = { width: 800, height: 600 };
  hasContext = true;
  encode = () => new Blob([Uint8Array.of(1, 2, 3)], { type: 'image/jpeg' });
  decode.mockReset().mockImplementation(async () => {
    await Promise.resolve();
    if (!decoded) throw new DOMException('', 'InvalidStateError');
    bitmaps.open += 1;
    bitmaps.most = Math.max(bitmaps.most, bitmaps.open);
    return {
      ...decoded,
      close: () => {
        bitmaps.open -= 1;
      },
    };
  });
  vi.stubGlobal('createImageBitmap', decode);
  const nothing = () => undefined;
  const context = {
    ...{ fillRect: nothing, translate: nothing, rotate: nothing, drawImage: nothing },
  };
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        ...{ width: 0, height: 0 },
        getContext: () => (hasContext ? context : null),
        toBlob: (give: (blob: Blob | null) => void, _type: string, quality: number) => {
          give(encode(quality));
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  });
});
afterEach(() => {
  expect(bitmaps.open).toBe(0);
  for (const { width, height } of canvases) expect([width, height]).toEqual([0, 0]);
  vi.unstubAllGlobals();
});

const render = (photo: Blob) => createPhotos().render(photo, UNEDITED, 2560);
const failure = (problem: string) => ({ name: 'PhotoError', problem });

it.each([
  ['大きすぎるファイル', { size: 100 * 1024 * 1024 + 1 } as Blob, 'too-large'],
  ['写真でないもの', new Blob(['<svg onload="alert(1)"/>']), 'unsupported'],
  ['空のファイル', new Blob([]), 'unsupported'],
  ['画素数の多すぎる宣言', new Blob([png(10_000, 5001)]), 'too-large'],
])('%sは、広げる前に断る', async (_, photo, problem) => {
  await expect(render(photo)).rejects.toMatchObject(failure(problem));
  expect(decode).not.toHaveBeenCalled();
});

it('選んだ後に消えたファイルは、壊れたものとして断る', async () => {
  const gone = { arrayBuffer: () => Promise.reject(new DOMException('', 'NotFoundError')) };
  const photo = { size: 100, slice: () => gone } as unknown as Blob;
  await expect(render(photo)).rejects.toMatchObject(failure('broken'));
});

it('広げられなければ、HEIC かどうかで分けて伝える', async () => {
  decoded = null;
  await expect(render(new Blob([heic(800, 600)]))).rejects.toMatchObject(failure('heic'));
  await expect(render(new Blob([jpeg()]))).rejects.toMatchObject(failure('broken'));
});

it('宣言より大きく広がったら、描かずに断る', async () => {
  decoded = { width: 10_000, height: 5001 };
  await expect(render(new Blob([jpeg()]))).rejects.toMatchObject(failure('too-large'));
  expect(canvases).toEqual([]);
});

it.each([
  ['キャンバスを使えない', () => (hasContext = false)],
  ['JPEG にできない', () => (encode = () => null)],
  // 元の写真の情報を落とせたか分からないものを、使わない
  ['頼んだ JPEG でなく PNG が返る', () => (encode = () => new Blob(['x'], { type: 'image/png' }))],
])('%sなら、断る', async (_, breakIt) => {
  breakIt();
  await expect(render(new Blob([jpeg()]))).rejects.toMatchObject(failure('broken'));
});

const sized = (length: number) => new Blob([new Uint8Array(length)], { type: 'image/jpeg' });

it('小さな絵は、上限に収まるまで品質を下げ、収まらなければ断る', async () => {
  const tried: number[] = [];
  encode = (quality) => {
    tried.push(quality);
    return sized(quality > 0.5 ? MAX_THUMBNAIL_BYTES + 1 : MAX_THUMBNAIL_BYTES);
  };
  const thumbnail: Bytes = await createPhotos().thumbnail(jpeg());
  expect(thumbnail).toHaveLength(MAX_THUMBNAIL_BYTES);
  expect(tried).toEqual([0.7, 0.55, 0.4]);

  encode = () => sized(MAX_THUMBNAIL_BYTES + 1);
  await expect(createPhotos().thumbnail(jpeg())).rejects.toMatchObject(failure('broken'));
});

it('続けて頼んでも 1 枚ずつ広げ、1 枚の失敗で後を止めない', async () => {
  const photos = createPhotos();
  const one = (photo: Blob) => photos.render(photo, UNEDITED, 2560);
  const results = await Promise.allSettled([
    one(new Blob([jpeg()])),
    one(new Blob(['x'])),
    one(new Blob([jpeg()])),
    photos.thumbnail(jpeg()),
  ]);
  expect(results.map(({ status }) => status)).toEqual([
    ...['fulfilled', 'rejected', 'fulfilled', 'fulfilled'],
  ]);
  expect(bitmaps.most).toBe(1);
});
