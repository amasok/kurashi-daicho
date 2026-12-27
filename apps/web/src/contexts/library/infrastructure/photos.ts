import type { Bytes } from '@torisetsu/crypto';
import { MAX_THUMBNAIL_BYTES } from '@torisetsu/domain/library';
import { HEADER_BYTES, isTooManyPixels, readImageHeader } from '../application/image-header.ts';
import {
  layOut,
  LONG_SIDE,
  type PhotoEdit,
  PhotoError,
  type PhotoPort,
  THUMBNAIL_SIDE,
  UNEDITED,
} from '../application/photo.ts';

/** 選べるファイルの大きさの上限 (バイト) */
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const QUALITY = 0.85;
/** 小さな絵が上限に収まるまで、順に試す品質 */
const THUMBNAIL_QUALITIES = [0.7, 0.55, 0.4, 0.25, 0.1] as const;

/** 元の画素を持ち出すのは、ここで作る JPEG だけ。写真を 1 枚ずつ開き、同時にいくつも広げない */
export function createPhotos(): PhotoPort {
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = last.then(work);
    last = next.catch(() => undefined);
    return next;
  }

  return {
    render: (photo, edit, longSide) =>
      inTurn(() =>
        withImage(photo, (image) =>
          withCanvas(image, edit, Math.min(longSide, LONG_SIDE), (canvas) =>
            toJpeg(canvas, QUALITY),
          ),
        ),
      ),

    thumbnail: (photo) =>
      inTurn(() =>
        withImage(new Blob([photo]), (image) =>
          withCanvas(image, UNEDITED, THUMBNAIL_SIDE, async (canvas) => {
            for (const quality of THUMBNAIL_QUALITIES) {
              const jpeg = await toJpeg(canvas, quality);
              if (jpeg.length <= MAX_THUMBNAIL_BYTES) return jpeg;
            }
            throw new PhotoError('broken');
          }),
        ),
      ),
  };
}

async function withImage<T>(photo: Blob, use: (image: ImageBitmap) => Promise<T>): Promise<T> {
  if (photo.size > MAX_SOURCE_BYTES) throw new PhotoError('too-large');
  // 展開する前に、中身の先頭で形式と画素数を確かめる
  const start = await photo
    .slice(0, HEADER_BYTES)
    .arrayBuffer()
    .catch(() => {
      throw new PhotoError('broken');
    });
  const header = readImageHeader(new Uint8Array(start));
  if (!header) throw new PhotoError('unsupported');
  if (isTooManyPixels(header)) throw new PhotoError('too-large');
  const image = await createImageBitmap(photo, { imageOrientation: 'from-image' }).catch(() => {
    throw new PhotoError(header.type === 'heic' ? 'heic' : 'broken');
  });
  try {
    // 先頭に書いてある大きさと、広げた大きさが違う
    if (isTooManyPixels({ ...header, width: image.width, height: image.height })) {
      throw new PhotoError('too-large');
    }
    return await use(image);
  } finally {
    image.close();
  }
}

/** 切り抜いて縮め、隠す所を塗ってから、向きを直す。元の画素は、できあがりのどこにも残らない */
async function withCanvas<T>(
  image: ImageBitmap,
  edit: PhotoEdit,
  longSide: number,
  use: (canvas: HTMLCanvasElement) => Promise<T>,
): Promise<T> {
  const { source, size, covers } = layOut(image, edit, longSide);
  const isSideways = edit.turns % 2 === 1;
  const canvas = document.createElement('canvas');
  canvas.width = isSideways ? size.height : size.width;
  canvas.height = isSideways ? size.width : size.height;
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new PhotoError('broken');
    // 透けた所を、黒ではなく白にする
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate((edit.turns * Math.PI) / 2);
    context.translate(-size.width / 2, -size.height / 2);
    context.imageSmoothingQuality = 'high';
    context.drawImage(
      image,
      source.x,
      source.y,
      source.width,
      source.height,
      0,
      0,
      size.width,
      size.height,
    );
    context.fillStyle = '#000000';
    for (const { x, y, width, height } of covers) context.fillRect(x, y, width, height);
    return await use(canvas);
  } finally {
    // 大きさを 0 にすると、画素の置き場所がすぐに空く
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Bytes> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality);
  });
  // 作れないブラウザは PNG を返す
  if (blob?.type !== 'image/jpeg') throw new PhotoError('broken');
  return new Uint8Array(await blob.arrayBuffer());
}
