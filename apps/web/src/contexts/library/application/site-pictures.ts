import type { Bytes } from '@torisetsu/crypto';
import {
  type SitePictureFailure,
  sitePictureToFetch,
  type WaitingSitePicture,
} from '@torisetsu/domain/library';
import type { FetchKind, Take } from './fetching.ts';
import { LONG_SIDE, PhotoError, type PhotoPort, UNEDITED } from './photo.ts';
import { ImageRefused, type LibraryApi, LibraryError } from './ports.ts';

/** 勝手に試す候補の数。1 日の回数を使い切らないように、少なくする */
const MAX_CANDIDATES = 2;

/** 画素から作り直した写真。取ってきた画像のバイトは残さない */
export interface TakenPicture {
  readonly jpeg: Bytes;
  readonly thumbnail: Bytes;
}

type PictureKind = FetchKind<WaitingSitePicture, TakenPicture, SitePictureFailure>;
type Taking = Take<TakenPicture, SitePictureFailure>;

const failed = (reason: SitePictureFailure, retryable: boolean) =>
  ({ status: 'failed', reason, retryable }) as const;

/** 取得元の失敗にする。自分の側の失敗は、そのまま投げる */
function refused(error: unknown): Taking {
  if (error instanceof ImageRefused) return failed(error.reason, error.retryable);
  // サーバーが、読むのに手間のかかるページで止まったのかもしれない。ほかの製品の分まで止めず、回数にも数える
  if (error instanceof LibraryError && error.code === 'trouble') return failed('unreachable', true);
  throw error;
}

/** エージェントが渡した公式サイトの、代表の画像 */
export function sitePictureKind({
  api,
  photos,
  ...rest
}: {
  readonly api: Pick<LibraryApi, 'siteImages' | 'siteImage' | 'usage'>;
  readonly photos: PhotoPort;
} & Pick<PictureKind, 'keep' | 'giveUp' | 'noteTries'>): PictureKind {
  async function takeImage(url: string, signal: AbortSignal): Promise<Taking> {
    try {
      const bytes = await api.siteImage(url, signal);
      if (!bytes) {
        // 途中で切れた。自分の電波が切れていれば、ここで失敗する
        await api.usage();
        return failed('unreachable', true);
      }
      const jpeg = await photos.render(new Blob([bytes]), UNEDITED, LONG_SIDE);
      const thumbnail = await photos.thumbnail(jpeg);
      return { status: 'taken', taken: { jpeg, thumbnail }, bytes: jpeg.length };
    } catch (error) {
      if (error instanceof PhotoError) {
        return failed(error.problem === 'too-large' ? 'too_large' : 'broken', false);
      }
      return refused(error);
    }
  }

  return {
    ...rest,
    waiting: sitePictureToFetch,
    triedBefore: ({ tries }) => tries,

    async take({ url }, signal) {
      let images: readonly string[];
      try {
        images = await api.siteImages(url);
      } catch (error) {
        return refused(error);
      }
      let first: Taking | undefined;
      let retryable = false;
      for (const image of images.slice(0, MAX_CANDIDATES)) {
        if (signal.aborted) break;
        const result = await takeImage(image, signal);
        if (result.status !== 'failed') return result;
        first ??= result;
        retryable ||= result.retryable;
      }
      return first?.status === 'failed'
        ? failed(first.reason, retryable)
        : failed('no_image', false);
    },
  };
}
