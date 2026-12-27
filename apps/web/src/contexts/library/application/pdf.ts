import type { Bytes } from '@torisetsu/crypto';
import { MAX_FILE_BYTES } from '@torisetsu/domain/library';

export type PdfProblem =
  /** 先頭のバイトが PDF ではない */
  | 'not-pdf'
  | 'too-large'
  | 'password'
  | 'broken'
  /** 時間がかかりすぎたので、確かめるのをやめた */
  | 'stalled'
  /** 確かめる部屋を用意できない。はじめてで、つながっていないときなど */
  | 'unavailable';

/** 受け付けない PDF */
export class PdfRefused extends Error {
  readonly problem: PdfProblem;

  constructor(problem: PdfProblem) {
    super(problem);
    this.name = 'PdfRefused';
    this.problem = problem;
  }
}

/** PDF の中を読むのは、鍵のない部屋の中だけ。部屋は app/ が用意する */
export interface PdfPort {
  /** 試しに開いて、ページ数を得る。開けなければ PdfRefused */
  countPages(bytes: Bytes, signal: AbortSignal): Promise<number>;
}

/** 確かめ終わった PDF。中身は、選んだファイルのまま */
export interface CheckedPdf {
  readonly bytes: Bytes;
  readonly pages: number;
}

const MARK = [0x25, 0x50, 0x44, 0x46, 0x2d];

/** 先頭が `%PDF-`。拡張子と種類の申告は見ない */
export const isPdf = (bytes: Bytes): boolean => MARK.every((byte, index) => bytes[index] === byte);

/**
 * 選んだファイルが、受け付ける PDF かを確かめる
 * @throws {PdfRefused}
 */
export async function checkPdf(
  port: PdfPort,
  source: Blob,
  signal: AbortSignal,
): Promise<CheckedPdf> {
  // 大きさは、メモリに読む前に確かめる
  if (source.size > MAX_FILE_BYTES) throw new PdfRefused('too-large');
  let bytes: Bytes;
  try {
    bytes = new Uint8Array(await source.arrayBuffer());
  } catch {
    // 選んだ後に、消えたか書き換わった
    throw new PdfRefused('broken');
  }
  signal.throwIfAborted();
  return checkPdfBytes(port, bytes, signal);
}

/**
 * 取ってきたものが、受け付ける PDF かを確かめる
 * @throws {PdfRefused}
 */
export async function checkPdfBytes(
  port: PdfPort,
  bytes: Bytes,
  signal: AbortSignal,
): Promise<CheckedPdf> {
  if (bytes.length > MAX_FILE_BYTES) throw new PdfRefused('too-large');
  if (!isPdf(bytes)) throw new PdfRefused('not-pdf');
  return { bytes, pages: await port.countPages(bytes, signal) };
}
