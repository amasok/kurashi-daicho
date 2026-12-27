// 説明書の取得元の代わり。外へは出ない
import { vi } from 'vitest';

export const PDF_URL = 'https://manuals.example.com/kt-1.pdf';

export function pdfOf(length: number): Uint8Array {
  const bytes = new Uint8Array(length).fill(0x20);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n').subarray(0, length));
  return bytes;
}

type Answer = (request: Request) => Response | Promise<Response>;

/** 範囲の指定に答える、ふつうの取得元 */
export const serve =
  (bytes: Uint8Array): Answer =>
  (request) => {
    const [, last] = /^bytes=0-(\d+)$/.exec(request.headers.get('Range') ?? '') ?? [];
    if (last === undefined) return lengthy(bytes, bytes.length);
    const part = bytes.slice(0, Number(last) + 1);
    return new Response(part, {
      status: 206,
      headers: {
        'Content-Range': `bytes 0-${String(part.length - 1)}/${String(bytes.length)}`,
        'Content-Length': String(part.length),
      },
    });
  };

/** 言う長さと、届く長さを別にできる */
export const lengthy = (
  body: Uint8Array | ReadableStream,
  length: number | null,
  headers: Record<string, string> = {},
) =>
  new Response(body instanceof Uint8Array ? new Blob([body]).stream() : body, {
    headers: { ...(length !== null && { 'Content-Length': String(length) }), ...headers },
  });

export const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { Location: location } });

/** 外への要求を、すべてここで受ける */
export function serveSites(sites: Record<string, Answer>) {
  const requests: { request: Request; init: RequestInit | undefined }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push({ request, init });
    const answer = sites[request.url];
    if (!answer) throw new Error(`つながらない: ${request.url}`);
    return answer(request);
  });
  return requests;
}
