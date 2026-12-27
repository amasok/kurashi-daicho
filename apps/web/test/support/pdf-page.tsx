// e2e/room から、本物のビルドに足して使う試しの頁。配るものには入らない (e2e/room/support/build.ts)
import { createRoot, type Root } from 'react-dom/client';
import {
  countPdfPages,
  type OpenPdf,
  openPdf,
  PdfError,
  type PdfLink,
} from '../../src/app/pdf/pdf-room.ts';
import { PdfView } from '../../src/app/pdf/pdf-view.tsx';

export interface Picture {
  width: number;
  height: number;
  /** 真ん中の画素 */
  center: number[];
  /** 白くない画素の数 */
  ink: number;
  links: readonly PdfLink[];
  incomplete: boolean;
}

const open = new Set<OpenPdf>();
const closed: WeakRef<object>[] = [];
let root: Root | undefined;

const problem = (error: unknown) => (error instanceof PdfError ? error.problem : String(error));
const decode = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

export const pdfPage = {
  /** 開いたままにして、ページ数を返す */
  async open(base64: string): Promise<number | string> {
    try {
      const pdf = await openPdf(decode(base64));
      open.add(pdf);
      return pdf.pages;
    } catch (error) {
      return problem(error);
    }
  },
  count: (base64: string): Promise<number | string> => countPdfPages(decode(base64)).catch(problem),
  /** 最後に開いたものを描く */
  async draw(page = 1, width = 200): Promise<Picture | string> {
    try {
      const pdf = [...open].at(-1);
      if (!pdf) throw new Error('開いていない');
      const { image, links, incomplete } = await pdf.draw(page, width);
      const { width: imageWidth, height } = image;
      const context = new OffscreenCanvas(imageWidth, height).getContext('2d');
      if (!context) throw new Error('canvas が使えない');
      context.drawImage(image, 0, 0);
      image.close();
      const { data } = context.getImageData(0, 0, imageWidth, height);
      const middle = 4 * (Math.floor(height / 2) * imageWidth + Math.floor(imageWidth / 2));
      let ink = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (Math.min(data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0) < 128) ink += 1;
      }
      const center = [...data.slice(middle, middle + 4)];
      return { width: imageWidth, height, center, ink, links, incomplete };
    } catch (error) {
      return problem(error);
    }
  },
  /** すべて閉じて、部屋がメモリに残らないかを後で見られるようにする */
  close() {
    for (const frame of document.querySelectorAll('iframe')) closed.push(new WeakRef(frame));
    for (const pdf of open) {
      closed.push(new WeakRef(pdf));
      pdf.close();
    }
    open.clear();
  },
  /** 閉じたのに、メモリに残っているものの数 */
  remaining: () => closed.filter((reference) => reference.deref()).length,
  /** 表示の部品を、アプリの画面の代わりに出す */
  show(base64: string, title: string) {
    document.getElementById('root')?.remove();
    root?.unmount();
    root = createRoot(document.body.appendChild(document.createElement('div')));
    root.render(<PdfView bytes={decode(base64)} title={title} />);
  },
  hide() {
    root?.unmount();
  },
};
