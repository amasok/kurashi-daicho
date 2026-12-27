import { type PdfLink, readAnswer } from './answers.ts';
import type { RoomAnswer, RoomFile, RoomRequest } from './room/messages.ts';
import { roomHtml } from './room-html.ts';

export type { PdfLink };

export type PdfProblem =
  /** 先頭のバイトが PDF ではない */
  | 'not-pdf'
  | 'password'
  | 'broken'
  /** 返事がないので、部屋ごと捨てた */
  | 'stalled'
  /** 部屋のコードを読めない。はじめてで、つながっていないときなど */
  | 'unavailable';

export class PdfError extends Error {
  readonly problem: PdfProblem;
  constructor(problem: PdfProblem) {
    super(problem);
    this.problem = problem;
  }
}

export interface DrawnPage {
  /** 使い終わったら close する */
  readonly image: ImageBitmap;
  readonly links: readonly PdfLink[];
  /** 大きすぎるか壊れていて、出せなかった画像がある */
  readonly incomplete: boolean;
}

export interface OpenPdf {
  readonly pages: number;
  /**
   * 1 ページを描く。前に頼んだものが終わるまで待ち、待つ間に signal で取り消せば描かない。
   *
   * @param page 1 から数える
   * @param width 絵の横の画素数。大きすぎるときは、小さい絵が返る
   */
  draw(page: number, width: number, signal?: AbortSignal): Promise<DrawnPage>;
  /** 部屋を捨てる。終わっていない draw は PdfError ではなく AbortError になる */
  close(): void;
}

const ANSWER_TIMEOUT_MS = 20_000;
/** 1 つの部屋がファイルを頼める回数。まとめたファイルの数 (200 ほど) より多くする */
const MAX_NEEDS = 500;

/**
 * PDF を、鍵のない部屋で開く。使い終わったら、必ず close する。
 *
 * @param bytes 復号した中身。部屋には写しを渡すので、そのまま残る
 * @param signal 開いている間に取り消すと、部屋を捨てて AbortError になる
 * @throws {PdfError}
 */
export async function openPdf(bytes: Uint8Array, signal?: AbortSignal): Promise<OpenPdf> {
  const room = await enterRoom(signal);
  const abort = () => {
    room.leave();
  };
  signal?.addEventListener('abort', abort);
  try {
    const answer = await room.ask({ type: 'open', bytes: bytes.slice() });
    if (answer.type !== 'opened') throw refuse(answer);
    return {
      pages: answer.pages,
      draw: async (page, width, drawSignal) => {
        const drawn = await room.ask({ type: 'draw', page, width }, drawSignal);
        if (drawn.type !== 'drawn') throw refuse(drawn);
        return drawn;
      },
      close: room.leave,
    };
  } catch (error) {
    room.leave();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/** 試しに描く絵の横の画素数。描けるかを見るだけなので、小さくてよい */
const TRIAL_WIDTH = 100;

/**
 * 1 ページ目を描けることを確かめ、ページ数を得る。入れるときに使う。
 *
 * @throws {PdfError}
 */
export async function countPdfPages(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
  const pdf = await openPdf(bytes, signal);
  const close = () => {
    pdf.close();
  };
  signal?.addEventListener('abort', close);
  try {
    signal?.throwIfAborted();
    const { image } = await pdf.draw(1, TRIAL_WIDTH, signal);
    image.close();
    return pdf.pages;
  } finally {
    signal?.removeEventListener('abort', close);
    close();
  }
}

const refuse = (answer: RoomAnswer) =>
  new PdfError(answer.type === 'failed' ? answer.reason : 'broken');

const aborted = () => new DOMException('閉じた', 'AbortError');

interface Room {
  ask: (request: RoomRequest, signal?: AbortSignal) => Promise<RoomAnswer>;
  leave: () => void;
}

async function enterRoom(signal: AbortSignal | undefined): Promise<Room> {
  // 部屋の中からは読めないので、アプリが読んで渡す。読む時間は、返事を待つ時間に入れない
  const [code, pack] = await Promise.all([
    load(__PDF_ROOM__.code, signal),
    load(__PDF_ROOM__.files, signal),
  ]);
  signal?.throwIfAborted();
  const files = unpack(pack);

  const { port1: port, port2: roomPort } = new MessageChannel();
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = roomHtml(new TextDecoder().decode(code), __PDF_ROOM__.code.integrity);
  frame.addEventListener(
    'load',
    () => {
      // 部屋の origin は「なし」なので、行き先は指定できない。渡すのは口だけ
      frame.contentWindow?.postMessage('connect', '*', [roomPort]);
    },
    { once: true },
  );

  let settle: ((result: RoomAnswer | Error) => void) | undefined;
  /** 待っている返事 */
  let expected: RoomAnswer['type'] | undefined;
  let needs = 0;
  let last: Promise<unknown> = Promise.resolve();
  let left: Error | undefined;

  const leave = (reason: Error) => {
    if (left) return;
    left = reason;
    port.close();
    frame.remove();
    settle?.(reason);
  };

  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (left) return;
    const answer = readAnswer(data);
    if (answer?.type !== 'need') {
      if (settle && answer && (answer.type === 'failed' || answer.type === expected)) {
        settle(answer);
        return;
      }
      // 形の違うものや、頼んでいないものを送る部屋は、もう信用できない
      if (answer?.type === 'drawn') answer.image.close();
      leave(new PdfError('broken'));
      return;
    }
    needs += 1;
    if (needs > MAX_NEEDS) {
      leave(new PdfError('broken'));
      return;
    }
    const { name } = answer;
    const file: RoomFile = { type: 'file', name, bytes: files.get(name) ?? null };
    // 渡すのは 1 度だけ。何度も頼んで、アプリを忙しくさせない
    files.delete(name);
    port.postMessage(file);
  };

  const send = (request: RoomRequest, requestSignal?: AbortSignal) =>
    new Promise<RoomAnswer>((resolve, reject) => {
      if (left) throw left;
      requestSignal?.throwIfAborted();
      const timer = setTimeout(() => {
        leave(new PdfError('stalled'));
      }, ANSWER_TIMEOUT_MS);
      expected = request.type === 'open' ? 'opened' : 'drawn';
      settle = (result) => {
        clearTimeout(timer);
        settle = undefined;
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      // open の中身は、このために作った写し。もう 1 度写さずに渡す
      port.postMessage(request, request.type === 'open' ? [request.bytes.buffer] : []);
    });

  document.body.append(frame);
  return {
    ask: (request, requestSignal) => {
      const answer = last.then(() => send(request, requestSignal));
      last = answer.catch(() => undefined);
      return answer;
    },
    leave: () => {
      leave(aborted());
    },
  };
}

async function load(
  { url, integrity }: { url: string; integrity: string },
  signal: AbortSignal | undefined,
): Promise<ArrayBuffer> {
  const timeout = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      integrity,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return await response.arrayBuffer();
  } catch {
    signal?.throwIfAborted();
    throw new PdfError('unavailable');
  }
}

/** 1 つにまとめたファイルを、名前で引けるようにする。形は vite.config.ts の pack */
function unpack(pack: ArrayBuffer): Map<string, Uint8Array> {
  const start = 4 + new DataView(pack).getUint32(0);
  const sizes = JSON.parse(new TextDecoder().decode(pack.slice(4, start))) as [string, number][];
  let offset = start;
  return new Map(
    sizes.map(([name, size]) => {
      const bytes = new Uint8Array(pack.slice(offset, offset + size));
      offset += size;
      return [name, bytes];
    }),
  );
}
