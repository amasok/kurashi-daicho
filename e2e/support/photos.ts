import { expect, type Page } from '@playwright/test';
import { button, pressReady } from './library.ts';

/** 決まった色の四角を描いた画像を作る。実在の写真は使わない */
export async function draw(
  page: Page,
  {
    width,
    height,
    type = 'image/jpeg',
    areas = [],
  }: {
    width: number;
    height: number;
    type?: string;
    /** 下地の上に塗る四角 */
    areas?: { color: string; box: [x: number, y: number, width: number, height: number] }[];
  },
): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ({ width, height, type, areas }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('描けない');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      for (const { color, box } of areas) {
        context.fillStyle = color;
        context.fillRect(...box);
      }
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, type, 0.95);
      });
      let binary = '';
      for (const byte of new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))) {
        binary += String.fromCharCode(byte);
      }
      return btoa(binary);
    },
    { width, height, type, areas },
  );
  return Buffer.from(base64, 'base64');
}

/** 縮まない、砂嵐の写真。大きなファイルになる */
export async function noise(page: Page, width: number, height: number): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('描けない');
      const image = context.createImageData(width, height);
      for (let at = 0; at < image.data.length; at += 65_536) {
        crypto.getRandomValues(image.data.subarray(at, at + 65_536));
      }
      context.putImageData(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', 0.9);
      });
      const reader = new FileReader();
      return new Promise<string>((resolve) => {
        reader.onload = () => {
          resolve((reader.result as string).replace(/^.*,/, ''));
        };
        reader.readAsDataURL(blob ?? new Blob());
      });
    },
    [width, height] as const,
  );
  return Buffer.from(bytes, 'base64');
}

/** 位置情報の代わりに入れる印 */
export const SECRET = 'GPS-35.0000-139.0000';

/** 向きと、位置情報の印を持つ Exif を付ける */
export function withExif(jpeg: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 * 2 + 4 + SECRET.length + 1);
  tiff.write('MM\0*', 0, 'latin1');
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(2, 8);
  // 説明 (0x010e)。文字の場所は、項目の後ろ
  tiff.writeUInt16BE(0x010e, 10);
  tiff.writeUInt16BE(2, 12);
  tiff.writeUInt32BE(SECRET.length + 1, 14);
  tiff.writeUInt32BE(38, 18);
  // 向き (0x0112)
  tiff.writeUInt16BE(0x0112, 22);
  tiff.writeUInt16BE(3, 24);
  tiff.writeUInt32BE(1, 26);
  tiff.writeUInt16BE(orientation, 30);
  tiff.write(SECRET, 38, 'latin1');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

const MIMES: Record<string, string> = { png: 'image/png', heic: 'image/heic' };

/** カメラか、写真の一覧から選んだことにする */
export async function pick(
  page: Page,
  photos: Buffer | Buffer[],
  { from = '写真', extension = 'jpg' } = {},
): Promise<void> {
  await page.getByLabel(from, { exact: true }).setInputFiles(
    [photos].flat().map((buffer, index) => ({
      name: `${String(index + 1)}.${extension}`,
      mimeType: MIMES[extension] ?? 'image/jpeg',
      buffer,
    })),
  );
}

/** 画面に出した画像を、作られた順に覚えておく。開く前に 1 度呼ぶ */
export async function watchImages(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const shown: Blob[] = [];
    const live = new Set<string>();
    const make = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      shown.push(blob);
      const url = make(blob);
      live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      live.delete(url);
      revoke(url);
    };
    const open = { images: 0, most: 0, canvases: new Set<HTMLCanvasElement>() };
    const decode = createImageBitmap.bind(window);
    window.createImageBitmap = async (...args: unknown[]) => {
      const image = await (decode as (...args: unknown[]) => Promise<ImageBitmap>)(...args);
      open.images += 1;
      open.most = Math.max(open.most, open.images);
      const close = image.close.bind(image);
      image.close = () => {
        open.images -= 1;
        close();
      };
      return image;
    };
    const create = document.createElement.bind(document);
    document.createElement = (name: string, options?: ElementCreationOptions) => {
      const element = create(name, options);
      if (element instanceof HTMLCanvasElement) open.canvases.add(element);
      return element;
    };
    Object.assign(window, { shownImages: shown, liveUrls: live, openImages: open });
  });
}

interface Watched {
  shownImages: Blob[];
  liveUrls: Set<string>;
  openImages: { images: number; most: number; canvases: Set<HTMLCanvasElement> };
}

/** 最後に画面に出した画像の、中身 */
export async function lastImage(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const blob = (window as unknown as Watched).shownImages.at(-1);
    return Array.from(new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0)));
  });
  return Buffer.from(bytes);
}

/** 広げたままの画像と、画素を持ったままのキャンバスの数 */
export const heldImages = (page: Page) =>
  page.evaluate(() => {
    const { images, most, canvases } = (window as unknown as Watched).openImages;
    return {
      images,
      most,
      canvases: [...canvases].filter(({ width, height }) => width * height > 0).length,
      urls: (window as unknown as Watched).liveUrls.size,
    };
  });

/** 画像の中の点の色。[赤, 緑, 青] */
export async function colorsAt(
  page: Page,
  name: string,
  points: [x: number, y: number][],
): Promise<{ width: number; height: number; colors: number[][] }> {
  const image = page.getByRole('img', { name, exact: true });
  await expect(image).toBeVisible();
  return image.evaluate(async (element, points) => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('描けない');
    context.drawImage(image, 0, 0);
    const colors = points.map(([x, y]) => [
      ...context
        .getImageData(
          Math.min(canvas.width - 1, Math.round(x * canvas.width)),
          Math.min(canvas.height - 1, Math.round(y * canvas.height)),
          1,
          1,
        )
        .data.slice(0, 3),
    ]);
    const { width, height } = canvas;
    canvas.width = 0;
    return { width, height, colors };
  }, points);
}

/** 写真のページから、書類を足す画面を開く */
export async function openNewDocument(page: Page): Promise<void> {
  await page.getByRole('link', { name: /^書類を足す/ }).click();
  await expect(page.getByRole('heading', { name: '書類を足す' })).toBeVisible();
}

/** 写真を選び終わったら、保存して製品の画面に戻る */
export async function save(page: Page, pages: number): Promise<void> {
  await pressReady(page, `${String(pages)} ページを保存する`);
  await expect(button(page, '編集')).toBeVisible();
}

/** 端末に置いたファイルの数と、断片を文字として読んだもの */
export function filesOnDevice(
  page: Page,
): Promise<{ files: number; chunks: number; text: string }> {
  return page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const names = (await indexedDB.databases()).map(({ name }) => name);
    if (!names.includes('torisetsu-library')) return { files: 0, chunks: 0, text: '' };
    const database = await done(indexedDB.open('torisetsu-library'));
    const transaction = database.transaction(['files', 'chunks']);
    const [files, chunks] = await Promise.all([
      done(transaction.objectStore('files').getAll()),
      done(transaction.objectStore('chunks').getAll()) as Promise<{ chunk: Uint8Array }[]>,
    ]);
    database.close();
    const text = chunks.map(({ chunk }) => new TextDecoder('latin1').decode(chunk)).join('\n');
    return { files: files.length, chunks: chunks.length, text };
  });
}

/** JPEG にした後の色なので、少しの違いは許す */
export const near = (actual: number[] | undefined, expected: number[]) => {
  for (const [index, value] of expected.entries()) {
    expect(Math.abs((actual?.[index] ?? -999) - value)).toBeLessThan(40);
  }
};
