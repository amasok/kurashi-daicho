// 部屋の Worker。PDF を読んで描くところまでを、すべてここで行う。
// 画面 (document) がないので、PDF.js に渡す部品は、画面を使わないものにする
import {
  AnnotationMode,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  PasswordException,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
// 読む側の部品。globalThis に置かれ、PDF.js がもう 1 つ Worker を作らずに使う
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import {
  MAX_LINKS,
  MAX_PAGE_PIXELS,
  MAX_PAGE_SIDE,
  type RoomAnswer,
  type RoomFile,
  type RoomRequest,
} from './messages.ts';

/** 中の画像の画素数の上限。写真の上限と同じ */
const MAX_IMAGE_PIXELS = 50_000_000;
/** これより大きい画像は、PDF.js が縮めてから描く */
const MAX_CANVAS_BYTES = 4 * 16_000_000;
/** 1 ページで描く手順の上限。超えたら、メモリを使い切る前にやめる */
const MAX_OPERATIONS = 500_000;
/** 画像を出せなかったときに、PDF.js が書く警告 */
const IMAGE_WARNING =
  /Image exceeded maximum allowed size|Unable to decode (?:inline )?image|Dependent image isn't ready yet|getOperatorList - ignoring XObject/;

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

let port: MessagePort;
let pdf: PDFDocumentProxy | undefined;
let incomplete = false;

const files = new Map<string, Promise<Uint8Array>>();
const waiting = new Map<string, (bytes: Uint8Array | null) => void>();

/** アプリに頼んで受け取る。同じものは 2 度頼まない */
function need(name: string): Promise<Uint8Array> {
  let file = files.get(name);
  if (!file) {
    file = new Promise((resolve, reject) => {
      waiting.set(name, (bytes) => {
        if (bytes) resolve(bytes);
        else reject(new Error('ない'));
      });
    });
    files.set(name, file);
    answer({ type: 'need', name });
  }
  return file;
}

class Files {
  fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    return need(`${kind}/${filename}`);
  }
}

interface Drawing {
  canvas: OffscreenCanvas | null;
  context: OffscreenCanvasRenderingContext2D | null;
}

class Canvases {
  create(width: number, height: number): Drawing {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }
  reset({ canvas }: Drawing, width: number, height: number) {
    if (canvas) Object.assign(canvas, { width, height });
  }
  destroy(drawing: Drawing) {
    if (drawing.canvas) Object.assign(drawing.canvas, { width: 0, height: 0 });
    drawing.canvas = drawing.context = null;
  }
}

/** 画面の SVG を使うフィルタは使えない。'none' を返すと、PDF.js は画素を自分で計算する */
class Filters {
  addFilter = () => 'none';
  addHCMFilter = () => 'none';
  addAlphaFilter = () => 'none';
  addLuminosityFilter = () => 'none';
  addKnockoutFilter = () => 'none';
  destroy() {
    // 片付けるものはない
  }
}

async function open(bytes: Uint8Array): Promise<RoomAnswer> {
  if (!PDF_HEADER.every((byte, index) => bytes[index] === byte)) {
    return { type: 'failed', reason: 'not-pdf' };
  }
  pdf = await getDocument({
    data: bytes,
    BinaryDataFactory: Files,
    CanvasFactory: Canvases,
    FilterFactory: Filters,
    // 中身は Files が名前として使う。URL ではない
    cMapUrl: '/',
    standardFontDataUrl: '/',
    wasmUrl: '/',
    useWorkerFetch: false,
    // 文字は、ブラウザのフォントの仕組みに渡さず、線として描く
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    maxImageSize: MAX_IMAGE_PIXELS,
    canvasMaxAreaInBytes: MAX_CANVAS_BYTES,
  }).promise;
  return { type: 'opened', pages: pdf.numPages };
}

async function draw(number: number, width: number): Promise<RoomAnswer> {
  if (!pdf) return { type: 'failed', reason: 'broken' };
  const page = await pdf.getPage(number);
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(
    width / size.width,
    Math.sqrt(MAX_PAGE_PIXELS / (size.width * size.height)),
    MAX_PAGE_SIDE / Math.max(size.width, size.height),
  );
  const viewport = page.getViewport({ scale });
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.floor(viewport.width)),
    Math.max(1, Math.floor(viewport.height)),
  );
  incomplete = false;
  await page.render({
    // PDF.js の型は画面の canvas だけだが、同じ使い方ができる
    canvas: canvas as unknown as HTMLCanvasElement,
    viewport,
    annotationMode: AnnotationMode.DISABLE,
    operationsFilter: (_, { fnArray }) => {
      if (fnArray.length > MAX_OPERATIONS) throw new Error('手順が多すぎる');
      return true;
    },
  }).promise;
  const links = await readLinks(page);
  // 読んだ画像を残さない
  page.cleanup();
  return { type: 'drawn', image: canvas.transferToImageBitmap(), links, incomplete };
}

type Links = Extract<RoomAnswer, { type: 'drawn' }>['links'];

/** 行き先が URL のリンクだけを、ページに対する割合の位置で返す */
async function readLinks(page: PDFPageProxy): Promise<Links> {
  const annotations = (await page.getAnnotations().catch(() => [])) as {
    subtype?: string;
    url?: string;
    rect: number[];
  }[];
  const { width, height, ...viewport } = page.getViewport({ scale: 1 });
  const { transform } = viewport as { transform: number[] };
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = transform;
  return annotations
    .flatMap(({ subtype, url, rect: [x1 = 0, y1 = 0, x2 = 0, y2 = 0] }): Links => {
      if (subtype !== 'Link' || !url) return [];
      const xs = [a * x1 + c * y1 + e, a * x2 + c * y2 + e].map((x) => x / width);
      const ys = [b * x1 + d * y1 + f, b * x2 + d * y2 + f].map((y) => y / height);
      const [left, top] = [Math.min(...xs), Math.min(...ys)];
      return [{ url, box: [left, top, Math.max(...xs) - left, Math.max(...ys) - top] }];
    })
    .slice(0, MAX_LINKS);
}

function answer(message: RoomAnswer) {
  port.postMessage(message, message.type === 'drawn' ? [message.image] : []);
}

function receive(message: RoomRequest | RoomFile) {
  if (message.type === 'file') {
    waiting.get(message.name)?.(message.bytes);
    waiting.delete(message.name);
    return;
  }
  const work = message.type === 'open' ? open(message.bytes) : draw(message.page, message.width);
  work.then(answer, (error: unknown) => {
    answer({
      type: 'failed',
      reason: error instanceof PasswordException ? 'password' : 'broken',
    });
  });
}

// PDF.js は、出せない画像を飛ばして描き続け、警告だけを書く。画面で伝えるために、それを拾う。
// 書かれたものは、PDF の中身を含みうるので、記録に残さない
const quiet = () => undefined;
Object.assign(console, {
  warn(message: unknown) {
    if (IMAGE_WARNING.test(String(message))) incomplete = true;
  },
  log: quiet,
  info: quiet,
  error: quiet,
});

addEventListener('message', function connect({ ports: [given] }) {
  if (!given) return;
  removeEventListener('message', connect);
  port = given;
  port.onmessage = ({ data }: MessageEvent<RoomRequest | RoomFile>) => {
    receive(data);
  };
});
