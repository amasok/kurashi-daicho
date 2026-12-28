// 写真の作り直しと、端末の置き場所を壊しにいく。本物のキャンバスと IndexedDB で確かめる。
// 画面は使わず、アプリの部品だけを空のページに読み込む。写真はテストの中で描く
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';
import type { PhotoPort } from '../apps/web/src/contexts/library/application/photo.ts';
import type { LibraryStore } from '../apps/web/src/contexts/library/application/ports.ts';
import { SECRET, withExif } from './support/photos.ts';

interface Parts {
  createPhotos: () => PhotoPort;
  libraryStore: () => LibraryStore;
}

const ORIGIN = 'http://parts.test';
const source = (path: string) =>
  fileURLToPath(new URL(`../apps/web/src/contexts/library/${path}`, import.meta.url));
const parts: string[] = [];

/** 部品を 1 つずつ組み立てて、`window.parts` に足す */
async function bundle(path: string): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: source(path), formats: ['iife'], name: 'part' },
    },
  });
  const [result] = [built].flat();
  if (!result || !('output' in result)) throw new Error('組み立てられない');
  return `${result.output[0].code};window.parts = { ...window.parts, ...part };`;
}

test.beforeAll(async () => {
  parts.length = 0;
  parts.push(await bundle('infrastructure/photos.ts'));
  parts.push(await bundle('infrastructure/library-store.ts'));
});

test.beforeEach(async ({ page }) => {
  test.setTimeout(180_000);
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>parts</title>' }),
  );
  await page.goto(ORIGIN);
  for (const content of parts) await page.addScriptTag({ content });
});

/** 左上が赤、右上が緑、左下が青、右下が黄の写真 */
async function quadrants(page: Page, width: number, height: number): Promise<Buffer> {
  const base64 = await page.evaluate(
    ([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('描けない');
      for (const [index, color] of ['#ff0000', '#00ff00', '#0000ff', '#ffff00'].entries()) {
        context.fillStyle = color;
        context.fillRect(
          (index % 2) * (width / 2),
          Math.floor(index / 2) * (height / 2),
          width / 2,
          height / 2,
        );
      }
      return canvas.toDataURL('image/jpeg', 0.95).replace(/^.*,/, '');
    },
    [width, height] as const,
  );
  return Buffer.from(base64, 'base64');
}

test('向き 1〜8 と回し方のどれでも、4 隅の隠した所と元の情報が残らない', async ({ page }) => {
  const plain = await quadrants(page, 160, 120);
  const failures: string[] = [];
  for (let orientation = 1; orientation <= 8; orientation += 1) {
    const photo = withExif(plain, orientation).toString('base64');
    failures.push(
      ...(await page.evaluate(
        async ({ photo, orientation, secret }) => {
          const { createPhotos } = (window as unknown as { parts: Parts }).parts;
          const bytes = Uint8Array.from(atob(photo), (char) => char.charCodeAt(0));
          const blob = new Blob([bytes], { type: 'image/jpeg' });
          const whole = { left: 0, top: 0, right: 1, bottom: 1 };
          const pixels = async (jpeg: Uint8Array<ArrayBuffer>) => {
            const image = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
            const canvas = new OffscreenCanvas(image.width, image.height);
            const context = canvas.getContext('2d');
            if (!context) throw new Error('描けない');
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height);
          };
          const colorOf = ({ data, width }: ImageData, x: number, y: number) => {
            const at = (y * width + x) * 4;
            return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0]
              .map((value) => (value > 128 ? '1' : '0'))
              .join('');
          };
          const corners = (image: ImageData) =>
            [
              [8, 8],
              [image.width - 9, 8],
              [8, image.height - 9],
              [image.width - 9, image.height - 9],
            ].map(([x = 0, y = 0]) => colorOf(image, x, y));
          // ブラウザが向きを直した後の写真。切り抜きと塗りつぶしは、この上で測る
          const oriented = await createImageBitmap(blob, { imageOrientation: 'from-image' });
          const upright = new OffscreenCanvas(oriented.width, oriented.height);
          upright.getContext('2d')?.drawImage(oriented, 0, 0);
          const before = upright
            .getContext('2d')
            ?.getImageData(0, 0, upright.width, upright.height);
          if (!before) throw new Error('描けない');
          const [topLeft, topRight, bottomLeft, bottomRight] = corners(before);
          const failures: string[] = [];
          if (orientation >= 5 && oriented.width !== 120) failures.push('向きが直っていない');
          const areas = [
            { left: 0, top: 0, right: 0.5, bottom: 0.5 },
            { left: 0.5, top: 0, right: 1, bottom: 0.5 },
            { left: 0, top: 0.5, right: 0.5, bottom: 1 },
            { left: 0.5, top: 0.5, right: 1, bottom: 1 },
          ];
          const colors = [topLeft, topRight, bottomLeft, bottomRight];
          const photos = createPhotos();
          for (const turns of [0, 1, 2, 3] as const) {
            for (const [hidden, area] of areas.entries()) {
              const label = `向き ${String(orientation)} 回し ${String(turns)} 隅 ${String(hidden)}`;
              const jpeg = await photos.render(blob, { turns, crop: whole, covers: [area] }, 2560);
              const text = new TextDecoder('latin1').decode(jpeg);
              if (text.includes(secret) || text.includes('Exif')) failures.push(`${label} 情報`);
              const image = await pixels(jpeg);
              // 右へ 90 度ごとに、左上は右上へ、右上は右下へ移る
              let [a, b, c, d] = colors.map((color, index) => (index === hidden ? '000' : color));
              for (let turn = 0; turn < turns; turn += 1) [a, b, c, d] = [c, a, d, b];
              const found = corners(image);
              if (found.join() !== [a, b, c, d].join()) {
                failures.push(`${label} ${found.join()} ≠ ${[a, b, c, d].join()}`);
              }
              // 隠した色が、どの画素にも残らない
              const target = colors[hidden];
              let left = 0;
              for (let y = 0; y < image.height; y += 1) {
                for (let x = 0; x < image.width; x += 1) {
                  if (colorOf(image, x, y) === target) left += 1;
                }
              }
              if (left > 0) failures.push(`${label} 残り ${String(left)} 画素`);
            }
          }
          return failures;
        },
        { photo, orientation, secret: SECRET },
      )),
    );
  }
  expect(failures).toEqual([]);
});

test('大きく縮めても、隠した画素と切り抜いた外の画素が、どの画素にも混ざらない', async ({
  page,
}) => {
  const worst = await page.evaluate(async () => {
    const { createPhotos } = (window as unknown as { parts: Parts }).parts;
    const photos = createPhotos();
    const found: Record<string, number> = {};
    for (const [name, width, height, longSide] of [
      ['49MP を 2560 へ', 7000, 7000, 2560],
      ['49MP を 128 へ', 7000, 7000, 128],
      ['半端な比', 3001, 2003, 997],
    ] as const) {
      for (const turns of [0, 1] as const) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('描けない');
        // 下地は赤。残すのは白い所だけで、その中の赤い四角は塗りつぶす
        context.fillStyle = '#ff0000';
        context.fillRect(0, 0, width, height);
        const crop = { left: 0.2013, top: 0.1987, right: 0.8011, bottom: 0.7993 };
        const cover = { left: 0.4011, top: 0.4013, right: 0.5987, bottom: 0.5989 };
        const rect = (area: typeof crop, color: string) => {
          context.fillStyle = color;
          const [x, y] = [Math.ceil(area.left * width), Math.ceil(area.top * height)];
          context.fillRect(
            x,
            y,
            Math.floor(area.right * width) - x,
            Math.floor(area.bottom * height) - y,
          );
        };
        rect(crop, '#ffffff');
        rect(cover, '#ff0000');
        const blob = await new Promise<Blob>((resolve) => {
          canvas.toBlob((made) => {
            resolve(made ?? new Blob());
          }, 'image/png');
        });
        const jpeg = await photos.render(blob, { turns, crop, covers: [cover] }, longSide);
        const image = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
        const read = new OffscreenCanvas(image.width, image.height).getContext('2d');
        if (!read) throw new Error('描けない');
        read.drawImage(image, 0, 0);
        const { data } = read.getImageData(0, 0, image.width, image.height);
        // 白と黒は赤と緑が同じ。混ざれば、差が出る
        let most = 0;
        for (let at = 0; at < data.length; at += 4) {
          most = Math.max(most, (data[at] ?? 0) - (data[at + 1] ?? 0));
        }
        found[`${name} 回し ${String(turns)}`] = most;
      }
    }
    return found;
  });
  // JPEG の色のにじみだけは許す
  for (const [name, redness] of Object.entries(worst)) {
    expect(redness, name).toBeLessThan(24);
  }
});

test('偽った形式・壊れた写真・巨大な宣言は、展開する前か、開くときに断る', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { createPhotos } = (window as unknown as { parts: Parts }).parts;
    let decoded = 0;
    const decode = createImageBitmap.bind(window);
    window.createImageBitmap = ((...args: Parameters<typeof decode>) => {
      decoded += 1;
      return decode(...args);
    }) as typeof createImageBitmap;
    const photos = createPhotos();
    const bytes = (...values: number[]) => new Uint8Array(values);
    const huge = (value: number) => [
      (value >>> 24) & 255,
      (value >>> 16) & 255,
      (value >>> 8) & 255,
      value & 255,
    ];
    const png = (width: number, height: number) =>
      bytes(
        ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
        ...huge(width),
        ...huge(height),
        ...[8, 2, 0, 0, 0, 0, 0, 0, 0],
      );
    const cases: Record<string, BlobPart> = {
      html: '<!doctype html><script>alert(1)</script>',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      empty: '',
      gif: 'GIF89a\u0001\u0000\u0001\u0000',
      bigPng: png(100_000, 100_000),
      justOver: png(5_000, 10_001),
      brokenPng: png(100, 100),
      brokenJpeg: bytes(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 9, 1, 1, 0x11, 0),
    };
    const found: Record<string, string> = {};
    for (const [name, content] of Object.entries(cases)) {
      const before = decoded;
      const outcome = await photos
        .render(
          new Blob([content], { type: 'image/jpeg' }),
          { turns: 0, crop: { left: 0, top: 0, right: 1, bottom: 1 }, covers: [] },
          2560,
        )
        .then(
          () => 'rendered',
          (error: unknown) => (error as { problem: string }).problem,
        );
      found[name] = `${outcome} ${String(decoded - before)}`;
    }
    return found;
  });
  expect(results).toEqual({
    html: 'unsupported 0',
    svg: 'unsupported 0',
    empty: 'unsupported 0',
    gif: 'unsupported 0',
    bigPng: 'too-large 0',
    justOver: 'too-large 0',
    brokenPng: 'broken 1',
    brokenJpeg: 'broken 1',
  });
});

test('端末の置き場所は、送信待ちの写真を、上限・片付け・ログアウトで消さない', async ({ page }) => {
  const steps = await page.evaluate(async () => {
    const { libraryStore } = (window as unknown as { parts: Parts }).parts;
    const store = libraryStore();
    const seen: Record<string, string[]> = {};
    const place = (accountId: string) => ({ accountId, vaultId: 'v' });
    const keys = () =>
      new Promise<string[]>((resolve) => {
        const request = indexedDB.open('torisetsu-library');
        request.onsuccess = () => {
          const transaction = request.result.transaction(['files', 'chunks']);
          const files = transaction.objectStore('files').getAllKeys();
          const chunks = transaction.objectStore('chunks').getAllKeys();
          transaction.oncomplete = () => {
            request.result.close();
            const of = (all: IDBValidKey[]) => all.map((key) => (key as string[])[2] ?? '');
            // 断片だけが残っていれば分かるようにする
            resolve(
              [...new Set([...of(files.result), ...of(chunks.result).map((id) => id)])].sort(),
            );
          };
        };
      });
    const snapshot = async (name: string) => {
      seen[name] = await keys();
    };
    const keep = async (accountId: string, id: string, openedAt: number | null, now = 1) => {
      for (const index of [0, 1]) {
        await store.keepChunk(place(accountId), { id, openedAt, now }, index, new Uint8Array(50));
      }
    };
    const pending = (revision: string, files: string[]) => ({
      revision,
      base: null,
      mine: { keyVersion: 1, version: 1, record: new Uint8Array(1), writeId: 'w' },
      started: null,
      next: null,
      review: false,
      refused: null,
      files: files.map((id) => ({ id, bytes: 100 })),
    });
    const wait = (accountId: string, id: string, files: string[]) =>
      store.update(accountId, 'v', 'all', () => ({
        position: null,
        put: [{ id, copy: null, unread: null, pending: pending(`r-${id}`, files) }],
        remove: [],
        files: { sent: [], dropped: [] },
      }));

    await store.admit('a', ['v']);
    await store.admit('b', ['v']);
    await keep('a', 'a-waiting', null);
    await keep('a', 'a-draft', null);
    await keep('a', 'a-old', 10);
    await keep('a', 'a-new', 20);
    await keep('b', 'b-waiting', null);
    await keep('b', 'b-copy', 5);
    await wait('a', 'p', ['a-waiting']);
    await wait('b', 'q', ['b-waiting']);

    // 作りかけの日時より後なら残る。開いた控えは、片付けの相手ではない
    await store.sweepFiles('a', 1);
    await snapshot('sweepEarly');
    await store.sweepFiles('a', 2);
    await snapshot('swept');
    // これから送るものは、開いた日時を付けても、控えにならない
    await store.touchFile(place('a'), 'a-waiting', 1);
    await store.trimFiles(250);
    await snapshot('trimmed');
    await store.trimFiles(0);
    await snapshot('emptied');
    await keep('a', 'a-copy', 30);
    await store.retain(['a']);
    await snapshot('retained');
    await store.retain([]);
    await snapshot('signedOut');
    // 覚えていない人の保管庫には、もう何も置かない
    seen['refused'] = [
      String(
        await store.keepChunk(
          place('a'),
          { id: 'x', openedAt: null, now: 1 },
          0,
          new Uint8Array(1),
        ),
      ),
    ];
    // 中身の印は、暗号文の終わり
    await store.discard('b', ['00']);
    await snapshot('discarded');
    return seen;
  });
  expect(steps).toEqual({
    sweepEarly: ['a-draft', 'a-new', 'a-old', 'a-waiting', 'b-copy', 'b-waiting'],
    swept: ['a-new', 'a-old', 'a-waiting', 'b-copy', 'b-waiting'],
    trimmed: ['a-new', 'a-old', 'a-waiting', 'b-waiting'],
    emptied: ['a-waiting', 'b-waiting'],
    retained: ['a-copy', 'a-waiting', 'b-waiting'],
    signedOut: ['a-waiting', 'b-waiting'],
    refused: ['false'],
    discarded: ['a-waiting'],
  });
});

test('送り終えた写真は控えになり、外した写真は断片ごと消える', async ({ page }) => {
  const found = await page.evaluate(async () => {
    const { libraryStore } = (window as unknown as { parts: Parts }).parts;
    const store = libraryStore();
    const place = { accountId: 'a', vaultId: 'v' };
    await store.admit('a', ['v']);
    for (const id of ['sent', 'dropped', 'other']) {
      await store.keepChunk(place, { id, openedAt: null, now: 7 }, 0, new Uint8Array(10));
    }
    await store.update('a', 'v', 'all', () => ({
      position: null,
      put: [],
      remove: [],
      files: { sent: ['sent'], dropped: ['dropped'] },
    }));
    const there = async () => {
      const chunks = await Promise.all(
        ['sent', 'dropped', 'other'].map((id) => store.chunk(place, id, 0)),
      );
      return chunks.map(Boolean);
    };
    const before = await there();
    await store.trimFiles(0);
    return { before, after: await there() };
  });
  expect(found).toEqual({ before: [true, false, true], after: [false, false, true] });
});

test('空きがなくなったら、開いた控えだけを消してやり直し、送信待ちの写真は残す', async ({
  page,
}) => {
  const session = await page.context().newCDPSession(page);
  await session.send('Storage.overrideQuotaForOrigin', { origin: ORIGIN, quotaSize: 8_000_000 });
  const found = await page.evaluate(async () => {
    const { libraryStore } = (window as unknown as { parts: Parts }).parts;
    const store = libraryStore();
    const place = { accountId: 'a', vaultId: 'v' };
    const noise = () => {
      const chunk = new Uint8Array(1_000_000);
      for (let at = 0; at < chunk.length; at += 65_536) {
        crypto.getRandomValues(chunk.subarray(at, at + 65_536));
      }
      return chunk;
    };
    const keep = (id: string, openedAt: number | null) =>
      store.keepChunk(place, { id, openedAt, now: 1 }, 0, noise()).then(
        () => true,
        () => false,
      );
    await store.admit('a', ['v']);
    for (let index = 0; index < 3; index += 1) await keep(`copy-${String(index)}`, index);
    // 空きがなくなるまで、これから送るものを足す
    let kept = 0;
    while (kept < 40 && (await keep(`unsent-${String(kept)}`, null))) kept += 1;
    const has = async (id: string) => (await store.chunk(place, id, 0)) !== null;
    let unsent = 0;
    for (let index = 0; index < kept; index += 1) {
      if (await has(`unsent-${String(index)}`)) unsent += 1;
    }
    const copies = await Promise.all([0, 1, 2].map((index) => has(`copy-${String(index)}`)));
    return { kept, unsent, copies };
  });
  expect(found.kept).toBeLessThan(40);
  expect(found.unsent).toBe(found.kept);
  expect(found.copies).toEqual([false, false, false]);
  // 控えを空けた分、控えがあったときより多く置けている
  expect(found.kept).toBeGreaterThanOrEqual(5);
});
