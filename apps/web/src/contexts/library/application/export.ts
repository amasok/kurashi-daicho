import type { Bytes } from '@torisetsu/crypto';
import {
  documentsInUse,
  type DocumentType,
  linksOf,
  type NewerProduct,
  type Product,
  type ProductDocument,
  type ProductFile,
  warrantyExpiry,
  type WarrantyType,
} from '@torisetsu/domain/library';
import type { Unsent } from './ports.ts';
import { createZip } from './zip.ts';

/** 端末に残っている、1 人の送信待ち */
export interface UnsentGroup {
  readonly accountId: string;
  /** 捨てるときに渡す。見せた後に書き換わったものを、捨てないため */
  readonly revisions: readonly string[];
}

export function unsentGroups(unsent: readonly Unsent[]): UnsentGroup[] {
  const accountIds = [...new Set(unsent.map(({ accountId }) => accountId))];
  return accountIds.map((accountId) => ({
    accountId,
    revisions: unsent
      .filter((found) => found.accountId === accountId)
      .map(({ pending }) => pending.revision),
  }));
}

/** 1 つの ZIP に入れるファイルの大きさの合計。端末のメモリに収める */
const PART_BYTES = 200_000_000;
/** 1 つの ZIP に入れる数。ZIP の形では 65,535 まで */
const PART_FILES = 10_000;

const PRODUCTS_JSON = 'products.json';
const PRODUCTS_CSV = 'products.csv';
const LOST_LIST = '入らなかったもの.txt';

/** 保存する 1 つのファイル。暗号化していない */
export interface SavedFile {
  readonly name: string;
  readonly blob: Blob;
}

export interface ExportItem {
  readonly id: string;
  /** null は、開けなかったもの */
  readonly product: Product | NewerProduct | null;
  /** 入れた後に端末から消してもよい、送信待ちの印 */
  readonly revisions?: readonly string[];
  /** 書類を選ぶ。なければ、消していないものをすべて入れる */
  readonly includes?: (file: ProductFile) => boolean;
}

export interface ExportResult {
  /** 入れた製品の数 */
  readonly count: number;
  /** 開けずに、入れられなかった製品の数 */
  readonly missing: number;
  /** 入れられなかったファイルの数 */
  readonly lost: number;
  /** 入れた送信待ち。この分だけは、端末から消しても残る */
  readonly revisions: readonly string[];
}

/** 少しずつ作る書き出し。1 つの ZIP を保存してから、次を作る */
export interface Exporting {
  /** 入れるファイルの数 */
  readonly files: number;
  /**
   * 次の ZIP を作る
   * @param progress 読み終わったファイルの数を伝える
   * @returns `result` があれば、これで終わり
   */
  next(
    signal: AbortSignal,
    progress?: (done: number) => void,
  ): Promise<SavedFile & { readonly result: ExportResult | null }>;
}

interface Planned {
  readonly item: ExportItem & { readonly product: Product | NewerProduct };
  readonly file: ProductFile;
  readonly path: string;
}

/**
 * 製品と書類を ZIP にまとめる。いちばん上に `products.json` と `products.csv`、製品ごとのフォルダに書類を置く。
 * ファイルの鍵は入れない
 * @param read 1 つのファイルを開く。形も確かめる。入れられなければ null
 */
export function exportProducts(
  items: readonly ExportItem[],
  exportedAt: number,
  read: (productId: string, file: ProductFile, signal: AbortSignal) => Promise<Bytes | null>,
  partBytes = PART_BYTES,
): Exporting {
  const at = new Date(exportedAt);
  const readable = items.flatMap((item) => {
    const { product } = item;
    return product ? [{ ...item, product }] : [];
  });
  const planned = plan(readable);
  const paths = new Map(planned.map(({ item, file, path }) => [`${item.id} ${file.id}`, path]));
  const total = planned.reduce((sum, { file }) => sum + file.size, 0);
  const isSplit = total > partBytes || planned.length > PART_FILES;
  const lost: Planned[] = [];
  let done = 0;
  let part = 0;

  return {
    files: planned.length,
    async next(signal, progress = () => undefined) {
      const zip = createZip(at);
      if (part === 0) {
        const missing = items.length - readable.length;
        zip.add(PRODUCTS_JSON, utf8(toJson(readable, paths, at, missing)));
        // 先頭の印がないと、文字化けする表計算がある
        zip.add(PRODUCTS_CSV, utf8(`\ufeff${toCsv(readable, paths)}`));
      }
      let bytes = 0;
      const lostBefore = lost.length;
      const doneBefore = done;
      try {
        for (; done < planned.length; done += 1) {
          const next = planned[done];
          if (!next) break;
          if (bytes > 0 && bytes + next.file.size > partBytes) break;
          if (zip.count() >= PART_FILES) break;
          const found = await read(next.item.id, next.file, signal);
          signal.throwIfAborted();
          if (found) zip.add(next.path, found);
          else lost.push(next);
          bytes += found?.length ?? 0;
          progress(done + 1);
        }
      } catch (error) {
        // もう一度頼まれたら、この ZIP をはじめから作る
        done = doneBefore;
        lost.length = lostBefore;
        throw error;
      }
      part += 1;
      const isLast = done >= planned.length;
      if (isLast && lost.length > 0) {
        const list = lost.map(({ path }) => path).join('\r\n');
        zip.add(LOST_LIST, utf8(`\ufeff${list}\r\n`));
      }
      return {
        name: `torisetsu-${dayOf(at)}${isSplit ? `-${String(part)}` : ''}.zip`,
        blob: zip.finish(),
        result: isLast ? summarize() : null,
      };
    },
  };

  function summarize(): ExportResult {
    const incomplete = new Set(lost.map(({ item }) => item.id));
    return {
      count: readable.length,
      missing: items.length - readable.length,
      lost: lost.length,
      // 入らなかったファイルがあるものは、端末から消すと失われる
      revisions: readable.flatMap(({ id, revisions = [] }) =>
        incomplete.has(id) ? [] : revisions,
      ),
    };
  }
}

/** 1 つの書類だけを保存する。ファイルが 1 つならそのまま、いくつもあれば ZIP にする */
export function documentFile(
  product: Product | NewerProduct,
  document: ProductDocument,
  contents: readonly Bytes[],
  now: number,
): SavedFile {
  const name = safeName(`${product.nickname ?? product.name}の${document.name}`);
  const names = fileNames(document, new Set());
  const [first] = contents;
  if (first && contents.length === 1) {
    const extension = names[0]?.split('.').at(-1) ?? 'bin';
    // 形式を伝えると、保存せずにアプリの中で開くブラウザがある
    const blob = new Blob([first], { type: 'application/octet-stream' });
    return { name: `${name}.${extension}`, blob };
  }
  const zip = createZip(new Date(now));
  for (const [index, bytes] of contents.entries()) zip.add(names[index] ?? '', bytes);
  return { name: `${name}.zip`, blob: zip.finish() };
}

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);

function plan(items: readonly Planned['item'][]): Planned[] {
  const folders = new Set<string>();
  // いちばん上に置くファイルと、フォルダの名前を重ねない
  for (const name of [PRODUCTS_JSON, PRODUCTS_CSV, LOST_LIST]) unused(name, folders);
  return items.flatMap((item) => {
    const { product, includes = () => true } = item;
    const folder = unused(safeName(product.nickname ?? product.name), folders);
    const taken = new Set<string>();
    return documentsInUse(product).flatMap((document) => {
      const names = fileNames(document, taken);
      return document.files.flatMap((file, index) =>
        includes(file) ? [{ item, file, path: `${folder}/${names[index] ?? ''}` }] : [],
      );
    });
  });
}

const EXTENSIONS = { pdf: 'pdf', jpeg: 'jpg' };

/** @param taken 同じフォルダで、もう使った名前 */
function fileNames({ name, files }: ProductDocument, taken: Set<string>): string[] {
  const base = safeName(name);
  return files.map(({ type }, index) => {
    const numbered = files.length > 1 ? `${base}-${String(index + 1)}` : base;
    return unused(numbered, taken, `.${EXTENSIONS[type]}`);
  });
}

/** 大文字と小文字や、濁点の持ち方だけが違う名前も、同じとみなす端末がある */
function unused(name: string, taken: Set<string>, extension = ''): string {
  for (let count = 1; ; count += 1) {
    const candidate = `${count === 1 ? name : `${name} (${String(count)})`}${extension}`;
    const key = candidate.normalize('NFKC').toLowerCase();
    if (taken.has(key)) continue;
    taken.add(key);
    return candidate;
  }
}

/** フォルダとファイルの名前の長さ。長いと、開いた先に置けない端末がある */
const MAX_NAME_LENGTH = 60;
/** Windows では使えない名前 */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i;

/** 入れた文字のままでは、ほかの場所に書かれたり、拡張子を偽ったりできる。使えない文字と、見えない文字を除く */
export function safeName(text: string): string {
  const plain = text
    .normalize('NFC')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\.{2,}/g, '.');
  const cut = Array.from(plain).slice(0, MAX_NAME_LENGTH).join('');
  const trimmed = cut.replace(/^[\s.]+|[\s.]+$/g, '');
  if (trimmed === '') return '名前なし';
  return RESERVED.test(trimmed) ? `_${trimmed}` : trimmed;
}

function dayOf(at: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** 消した書類と、開けないリンクのほかは、知らない項目もそのまま入れる */
function toJson(
  items: readonly Planned['item'][],
  paths: ReadonlyMap<string, string>,
  at: Date,
  missing: number,
): string {
  const products = items.map(({ id, product }) => ({
    id,
    ...product,
    documents: documentsInUse(product).map((document) => ({
      ...document,
      files: document.files.map((file) => ({
        ...file,
        // 暗号化したファイルを開く鍵。書き出したファイルには要らない
        key: undefined,
        path: paths.get(`${id} ${file.id}`),
      })),
    })),
    ...(product.links && { links: linksOf(product) }),
  }));
  const contents = { app: 'torisetsu', exportedAt: at.toISOString(), products, missing };
  return JSON.stringify(contents, null, 2);
}

const WARRANTY_NAMES: Record<WarrantyType, string> = {
  maker: 'メーカー保証',
  extended: '延長保証',
};
const DOCUMENT_NAMES: Record<DocumentType, string> = {
  manual: '説明書',
  warranty: '保証書',
  receipt: 'レシート',
  other: 'その他',
};

function toCsv(items: readonly Planned['item'][], paths: ReadonlyMap<string, string>): string {
  const header = [
    '製品の名前',
    '呼び名',
    'メーカー',
    '型番',
    '購入日',
    '購入価格',
    '保証',
    '手放した日',
    'メモ',
    '書類',
    'リンク',
  ];
  const rows = items.map(({ id, product }) => [
    product.name,
    product.nickname,
    product.maker,
    product.model,
    product.purchasedOn,
    product.price,
    product.warranties
      .map((warranty) => {
        const expiresOn = warrantyExpiry(warranty, product.purchasedOn);
        const period = expiresOn ? `${expiresOn} まで` : `${String(warranty.months ?? 0)} か月`;
        return `${WARRANTY_NAMES[warranty.type]} ${period}`;
      })
      .join('\n'),
    product.disposedOn,
    product.note,
    documentsInUse(product)
      .flatMap(({ type, name, files }) =>
        files.map((file) =>
          `${DOCUMENT_NAMES[type]} ${name} ${paths.get(`${id} ${file.id}`) ?? ''}`.trimEnd(),
        ),
      )
      .join('\n'),
    linksOf(product)
      .map(({ type, name, url }) => `${DOCUMENT_NAMES[type]} ${oneLine(name)} ${url}`)
      .join('\n'),
  ]);
  return [header, ...rows].map((row) => `${row.map(cell).join(',')}\r\n`).join('');
}

/** 名前の中の改行で、リンクをもう 1 つあるように見せない */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

/** 式として動く文字で始まる値には、`'` を付ける。全角の記号も、式とみなす表計算がある */
function cell(value: string | number | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const guarded = /^[=+\-@＝＋－＠\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${guarded.replaceAll('"', '""')}"`;
}
