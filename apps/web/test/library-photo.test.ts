// 写真の先頭を読む所と、切り抜き・塗りつぶしの計算
import { describe, expect, it } from 'vitest';
import type { Bytes } from '@torisetsu/crypto';
import {
  isTooManyPixels,
  readImageHeader,
} from '../src/contexts/library/application/image-header.ts';
import {
  type Area,
  areaOf,
  layOut,
  moveArea,
  moveCorner,
  nextTurn,
  toPhoto,
  toScreen,
  type Turns,
  UNEDITED,
  WHOLE,
} from '../src/contexts/library/application/photo.ts';
import { readThumbnail } from '../src/contexts/library/application/thumbnail.ts';
import { encodeBase64Url } from '../src/contexts/library/application/base64-url.ts';
import { bytesText, shorteningText } from '../src/contexts/library/ui/messages.ts';
import { heic, jpeg, png, webp } from './support/photos.ts';

const text = (value: string): Bytes => new TextEncoder().encode(value);

describe('写真の先頭', () => {
  it.each([
    ['jpeg', jpeg(4032, 3024)],
    ['png', png(4032, 3024)],
    ['webp', webp.extended(4032, 3024)],
    ['webp', webp.lossless(4032, 3024)],
    ['webp', webp.lossy(4032, 3024)],
    ['heic', heic(4032, 3024)],
  ])('%s の画素数を、展開せずに読む', (type, bytes) => {
    expect(readImageHeader(bytes)).toEqual({ type, width: 4032, height: 3024 });
  });

  it.each([
    ['HTML', text('<!doctype html><script>alert(1)</script>')],
    ['SVG', text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
    ['先頭に印だけを付けた HTML', text('\u00ff\u00d8<html>')],
    ['PDF', text('%PDF-1.7')],
    ['GIF', text('GIF89a')],
    ['動画', heic(4032, 3024, 'isom')],
    ['空', new Uint8Array(0)],
    ['画素の情報がない JPEG', Uint8Array.of(0xff, 0xd8, 0xff, 0xda, 0, 0)],
    ['縦がない', jpeg(100, 0)],
    ['印だけの JPEG', Uint8Array.of(0xff, 0xd8, 0xff)],
  ])('%s は受け付けない', (_, bytes) => {
    expect(readImageHeader(bytes)).toBeNull();
  });

  it('どこで途切れていても、壊れたものとして断る', () => {
    for (const whole of [
      jpeg(100, 100).subarray(0, 21),
      png(100, 100),
      webp.extended(100, 100),
      heic(1000, 1000),
    ]) {
      for (let length = 0; length < whole.length; length += 1) {
        expect(() => readImageHeader(whole.slice(0, length))).not.toThrow();
      }
    }
  });

  it('5,000 万画素を超えるものを、宣言だけで断る', () => {
    const isLarge = (bytes: Bytes) => {
      const header = readImageHeader(bytes);
      return header && isTooManyPixels(header);
    };
    expect(isLarge(png(10_000, 5000))).toBe(false);
    expect(isLarge(png(10_000, 5001))).toBe(true);
    expect(isLarge(jpeg(65_535, 65_535))).toBe(true);
    expect(isLarge(png(4_294_967_295, 4_294_967_295))).toBe(true);
  });
});

describe('小さな絵', () => {
  it('128 画素までの JPEG だけを出す', () => {
    expect(readThumbnail(encodeBase64Url(jpeg(128, 96)))).toEqual(jpeg(128, 96));
    for (const bytes of [
      jpeg(129, 96),
      jpeg(65_535, 65_535),
      jpeg(128, 96, 4097),
      png(64, 64),
      text('<svg onload="alert(1)"/>'),
    ]) {
      expect(readThumbnail(encodeBase64Url(bytes))).toBeNull();
    }
    expect(readThumbnail('A')).toBeNull();
  });
});

describe('切り抜きと塗りつぶし', () => {
  const area = (left: number, top: number, right: number, bottom: number): Area => ({
    left,
    top,
    right,
    bottom,
  });
  const close = (actual: Area, expected: Area) => {
    for (const side of ['left', 'top', 'right', 'bottom'] as const) {
      expect(actual[side]).toBeCloseTo(expected[side]);
    }
  };

  it('回して見せても、元の写真の同じ所を指す', () => {
    const part = area(0.1, 0.2, 0.4, 0.7);
    // 右へ 90 度回すと、左上の角は右上に来る
    close(toScreen(part, 1), area(0.3, 0.1, 0.8, 0.4));
    let turns: Turns = 0;
    for (let count = 0; count < 4; count += 1) {
      const shown = toScreen(part, turns);
      const [from, to] = [
        toPhoto({ x: shown.left, y: shown.top }, turns),
        toPhoto({ x: shown.right, y: shown.bottom }, turns),
      ];
      close(areaOf([from, to]), part);
      turns = nextTurn(turns);
    }
    expect(turns).toBe(0);
  });

  it('角は、写真の外にも、反対の角の向こうにも動かない', () => {
    expect(moveCorner(WHOLE, 'top-left', { x: -1, y: -1 })).toEqual(WHOLE);
    const moved = moveCorner(area(0, 0, 0.5, 0.5), 'top-left', { x: 0.9, y: 0.9 });
    expect(moved.left).toBeLessThan(moved.right);
    expect(moved.top).toBeLessThan(moved.bottom);
  });

  it('長い辺を縮め、小さい写真は大きくしない', () => {
    const sizeOf = (width: number, height: number) =>
      layOut({ width, height }, UNEDITED, 2560).size;
    expect(sizeOf(4032, 3024)).toEqual({ width: 2560, height: 1920 });
    expect(sizeOf(3024, 4032)).toEqual({ width: 1920, height: 2560 });
    expect(sizeOf(100, 50)).toEqual({ width: 100, height: 50 });
    expect(sizeOf(20_000, 1)).toEqual({ width: 2560, height: 1 });
  });

  it('隠す所を外へ、切り抜く所を内へ丸め、端まで塗る', () => {
    const photo = { width: 1001, height: 1001 };
    const edit = {
      turns: 0,
      crop: area(0.1, 0.1, 0.9, 0.9),
      covers: [area(0.5, 0.5, 1, 1)],
    } as const;
    const { source, size, covers } = layOut(photo, edit, 2560);
    expect(source).toEqual({ x: 101, y: 101, width: 799, height: 799 });
    const [cover] = covers;
    if (!cover) throw new Error('塗らない');
    expect(cover.x).toBeLessThan(500 - 101);
    expect(cover.x + cover.width).toBe(size.width);
    expect(cover.y + cover.height).toBe(size.height);
    // 切り抜いた外は塗らない
    expect(layOut(photo, { ...edit, covers: [area(0, 0, 0.05, 0.05)] }, 2560).covers).toEqual([]);
  });
});

it('大きさを、短く書く', () => {
  expect([0, 1, 999, 1_234_567, 1_000_000_000].map(bytesText)).toEqual([
    '0 KB',
    '1 KB',
    '1 KB',
    '1.2 MB',
    '1 GB',
  ]);
});

it('書類が場所を取っていれば、書類を減らすように伝える', () => {
  const documents = Array.from({ length: 20 }, () => ({ name: 'あ'.repeat(50) }));
  expect(shorteningText({ note: 'メモ', warranties: [], documents })).toContain('書類');
});

describe('隠す四角を矢印キーで動かす', () => {
  it('大きさを変えずに動き、写真の端で止まる', () => {
    const area = { left: 0.5, top: 0.25, right: 0.75, bottom: 0.5 };
    expect(moveArea(area, { x: -0.25, y: 0.25 })).toEqual({
      left: 0.25,
      top: 0.5,
      right: 0.5,
      bottom: 0.75,
    });
    expect(moveArea(area, { x: 1, y: -1 })).toEqual({ left: 0.75, top: 0, right: 1, bottom: 0.25 });
  });
});
