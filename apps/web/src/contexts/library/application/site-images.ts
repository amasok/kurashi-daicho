import type { ImageProblem } from '@torisetsu/domain/library';
import { PhotoError, type PhotoProblem } from './photo.ts';
import { ImageRefused, type LibraryApi, type LibraryErrorCode } from './ports.ts';

/** `code` は自分の側の理由、`photo` は届いた画像を開けなかった理由 */
export type SiteImageProblem =
  | { readonly source: ImageProblem }
  | { readonly code: LibraryErrorCode }
  | { readonly photo: PhotoProblem };

export type SiteImageResult<Made> =
  | {
      readonly status: 'found';
      readonly made: Made;
      /** 候補の中の番号。0 から */
      readonly index: number;
      readonly count: number;
    }
  | { readonly status: 'failed'; readonly problem: SiteImageProblem };

export type SiteImages = ReturnType<typeof siteImagesFor>;

/**
 * 1 つの公式サイトの、画像の候補。取ってきたものは覚え、使えなかったものは候補から外す。
 * 同じものを何度も取りに行って、1 日の回数を使わないため
 */
export function siteImagesFor(
  url: string,
  {
    api,
    failed,
  }: {
    readonly api: Pick<LibraryApi, 'siteImages' | 'siteImage' | 'usage'>;
    readonly failed: (error: unknown) => LibraryErrorCode;
  },
) {
  let images: readonly string[] | null = null;
  const taken = new Map<string, Blob>();

  const get = async (image: string, signal: AbortSignal): Promise<Blob> => {
    const held = taken.get(image);
    if (held) return held;
    const bytes = await api.siteImage(image, signal);
    if (!bytes) {
      // 途中で切れた。自分の電波が切れていれば、ここで失敗する
      await api.usage();
      throw new ImageRefused('unreachable', true);
    }
    const blob = new Blob([bytes]);
    taken.set(image, blob);
    return blob;
  };

  return {
    /**
     * `index` の候補から順に試し、はじめに使えたものを返す
     * @param make 画素から作り直す。開けなければ PhotoError
     */
    async take<Made>(
      index: number,
      make: (image: Blob) => Promise<Made>,
      signal: AbortSignal,
    ): Promise<SiteImageResult<Made>> {
      let first: SiteImageProblem | undefined;
      try {
        images ??= await api.siteImages(url);
        let at = index;
        while (images.length > 0) {
          at %= images.length;
          const image: string = images[at] ?? '';
          try {
            const made = await make(await get(image, signal));
            return { status: 'found', made, index: at, count: images.length };
          } catch (error) {
            if (error instanceof ImageRefused) first ??= { source: error.reason };
            else if (error instanceof PhotoError) first ??= { photo: error.problem };
            else throw error;
            images = images.filter((other) => other !== image);
            taken.delete(image);
          }
        }
      } catch (error) {
        const problem =
          error instanceof ImageRefused ? { source: error.reason } : { code: failed(error) };
        return { status: 'failed', problem };
      }
      // もう一度押されたら、はじめから探し直す
      images = null;
      return { status: 'failed', problem: first ?? { source: 'no_image' } };
    },
  };
}
