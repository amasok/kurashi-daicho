import type { Bytes } from '@torisetsu/crypto';
import {
  type Asset,
  assetTypeName,
  type CalendarDate,
  careLogOf,
  DISPOSAL_NAMES,
  disposalOf,
  comingSplits,
  dividendLogOf,
  enteredQuotes,
  isMmf,
  keepsBalance,
  documentsInUse,
  type DocumentType,
  fillsOf,
  fuelYearsOf,
  type HeldLot,
  heldLots,
  isCrypto,
  isKnownHow,
  isKnownWrapper,
  kindOf,
  KINDS,
  linksOf,
  nearestDeadline,
  type NewerProduct,
  oneLine,
  parseCalendarDate,
  payingOf,
  type Product,
  isDollar,
  isKnownFormat,
  type ProductDocument,
  type ProductFile,
  purchasesOf,
  shownPrice,
  SPLIT_ORIGIN,
  stocksOf,
  tradeRows,
  warrantyExpiry,
  warrantyLabel,
  warrantyName,
  warrantyOf,
  withoutBefore,
  WRAPPER_NAMES,
  unknownPayments,
  visibleText,
} from '@torisetsu/domain/library';
import { bondTexts, holdingText, pricedUnitText, textOf } from './asset-input.ts';
import { benefitName, benefitTexts, benefitMonths } from './benefit-input.ts';
import { planTexts, settlementTexts } from './plan-input.ts';
import { rateText, usdRateText } from './price.ts';
import { ratioText, splitName } from './stock-split-input.ts';
import { tradeName } from './trade-input.ts';
import { careNameOf, intervalTexts } from './care-input.ts';
import { contentMark } from './held.ts';
import type { Unsent } from './ports.ts';
import { numberRows, vehicleRows } from './vehicle-input.ts';
import { createZip } from './zip.ts';

/** 端末に残っている、1 人の送信待ち */
export interface UnsentGroup {
  readonly accountId: string;
  /** 中身の印。捨てるときに渡す。見せた後に中身が変わったものを、捨てないため */
  readonly revisions: readonly string[];
}

export function unsentGroups(unsent: readonly Unsent[]): UnsentGroup[] {
  const accountIds = [...new Set(unsent.map(({ accountId }) => accountId))];
  return accountIds.map((accountId) => ({
    accountId,
    revisions: unsent
      .filter((found) => found.accountId === accountId)
      .map(({ pending }) => contentMark(pending)),
  }));
}

/** 1 つの ZIP に入れるファイルの大きさの合計。端末のメモリに収める */
const PART_BYTES = 200_000_000;
/** 1 つの ZIP に入れる数。ZIP の形では 65,535 まで */
const PART_FILES = 10_000;

/** 書き出した形の版 */
const EXPORT_FORMAT = 1;
/** いちばん上に置き、どのフォルダがどの保管庫かを書く */
const EXPORT_JSON = 'export.json';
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
  /** 入れた後に端末から消してもよい、送信待ちの中身の印 */
  readonly revisions?: readonly string[];
  /** 書類を選ぶ。なければ、消していないものをすべて入れる */
  readonly includes?: (file: ProductFile) => boolean;
}

/** 1 つの保管庫から書き出すもの */
export interface VaultExport {
  /** ほかの人が付けた名前のことがある */
  readonly name: string;
  readonly kind: 'personal' | 'shared';
  /** null は、保管庫ごと開けなかった */
  readonly items: readonly ExportItem[] | null;
}

/** 名前を渡されなかった保管庫の名前 */
export const VAULT_NAMES: Record<VaultExport['kind'], string> = {
  personal: '自分',
  shared: '共有の保管庫',
};

export interface ExportResult {
  /** 入れた製品の数 */
  readonly count: number;
  /** 開けずに、入れられなかった製品の数 */
  readonly missing: number;
  /** 入れられなかったファイルの数 */
  readonly lost: number;
  /** 入れられなかったファイルの、ZIP の中での場所 */
  readonly lostPaths: readonly string[];
  /** 1 日に取ってこられる回数に達して、入れられなかったものがある */
  readonly limited: boolean;
  /** 開けなかった保管庫の名前 */
  readonly unopened: readonly string[];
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

interface Readable extends ExportItem {
  readonly product: Product | NewerProduct;
}

/** ZIP の中の、1 つの保管庫のフォルダ */
interface Folder extends VaultExport {
  readonly folder: string;
  readonly items: readonly ExportItem[];
  readonly readable: readonly Readable[];
  readonly planned: readonly Planned[];
}

interface Planned {
  readonly item: Readable;
  readonly file: ProductFile;
  readonly path: string;
}

/**
 * 1 つのファイルを開く。形も確かめる
 * @returns 入れられなければ null。1 日に取ってこられる回数に達していれば `daily-limit`
 */
export type ReadFile = (
  productId: string,
  file: ProductFile,
  signal: AbortSignal,
) => Promise<Bytes | 'daily-limit' | null>;

/**
 * 記録と書類を ZIP にまとめる。いちばん上に `export.json`、保管庫ごとのフォルダに `products.json` と
 * `products.csv`、その下の、記録ごとのフォルダに書類を置く。鍵と、アカウントと保管庫の ID は入れない
 */
export function exportProducts(
  vaults: readonly VaultExport[],
  exportedAt: number,
  read: ReadFile,
  partBytes = PART_BYTES,
): Exporting {
  const at = new Date(exportedAt);
  const folders = plan(vaults);
  const planned = folders.flatMap((folder) => folder.planned);
  const total = planned.reduce((sum, { file }) => sum + file.size, 0);
  const isSplit = total > partBytes || planned.length > PART_FILES;
  const lost: Planned[] = [];
  let limited = false;
  let done = 0;
  let part = 0;

  return {
    files: planned.length,
    async next(signal, progress = () => undefined) {
      const zip = createZip(at);
      if (part === 0) {
        zip.add(EXPORT_JSON, utf8(contentsOf(folders, at)));
        for (const folder of folders) {
          const paths = pathsIn(folder);
          zip.add(`${folder.folder}/${PRODUCTS_JSON}`, utf8(toJson(folder, paths)));
          // 先頭の印がないと、文字化けする表計算がある
          const csv = `\ufeff${toCsv(folder, paths, at)}`;
          zip.add(`${folder.folder}/${PRODUCTS_CSV}`, utf8(csv));
        }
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
          if (found instanceof Uint8Array) {
            zip.add(next.path, found);
            bytes += found.length;
          } else {
            lost.push(next);
            limited ||= found === 'daily-limit';
          }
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
        name: `くらし台帳-${dayOf(at)}${isSplit ? `-${String(part)}` : ''}.zip`,
        blob: zip.finish(),
        result: isLast ? summarize() : null,
      };
    },
  };

  function summarize(): ExportResult {
    const incomplete = new Set(lost.map(({ item }) => item));
    const readable = folders.flatMap((folder) => folder.readable);
    const count = readable.length;
    return {
      count,
      missing: folders.reduce((sum, { items }) => sum + items.length, 0) - count,
      lost: lost.length,
      lostPaths: lost.map(({ path }) => path),
      limited,
      unopened: vaults.flatMap(({ name, items }) => (items ? [] : [name])),
      // 入らなかったファイルがあるものは、端末から消すと失われる
      revisions: readable.flatMap((item) => (incomplete.has(item) ? [] : (item.revisions ?? []))),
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

function plan(vaults: readonly VaultExport[]): Folder[] {
  // いちばん上に置くファイルと、フォルダの名前を重ねない
  const folders = new Set<string>();
  for (const name of [EXPORT_JSON, LOST_LIST]) unused(name, folders);
  return vaults.flatMap((vault) => {
    const { items } = vault;
    if (!items) return [];
    const folder = unused(safeName(vault.name), folders);
    const readable = items.flatMap((item) => {
      const { product } = item;
      return product ? [{ ...item, product }] : [];
    });
    return [{ ...vault, items, folder, readable, planned: planFiles(folder, readable) }];
  });
}

function planFiles(top: string, items: readonly Readable[]): Planned[] {
  const folders = new Set<string>();
  for (const name of [PRODUCTS_JSON, PRODUCTS_CSV]) unused(name, folders);
  return items.flatMap((item) => {
    const { product, includes = () => true } = item;
    const folder = `${top}/${unused(safeName(product.nickname ?? product.name), folders)}`;
    const taken = new Set<string>();
    return documentsInUse(product).flatMap((document) => {
      const names = fileNames(document, taken);
      return document.files.flatMap((file, index) =>
        includes(file) ? [{ item, file, path: `${folder}/${names[index] ?? ''}` }] : [],
      );
    });
  });
}

type Paths = ReadonlyMap<string, string>;

const pathsIn = ({ planned }: Folder): Paths =>
  new Map(planned.map(({ item, file, path }) => [`${item.id} ${file.id}`, path]));

/** 同じ名前には、後のものから番号を付ける */
export function distinctNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => unused(name, taken, '', visibleText));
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

/**
 * 大文字と小文字や、濁点の持ち方だけが違う名前も、同じとみなす端末がある
 * @param compared 比べる前に、名前から除くものがあるとき
 */
function unused(
  name: string,
  taken: Set<string>,
  extension = '',
  compared = (text: string) => text,
): string {
  for (let count = 1; ; count += 1) {
    const candidate = `${count === 1 ? name : `${name} (${String(count)})`}${extension}`;
    const key = compared(candidate).normalize('NFKC').toLowerCase();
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

const contentsOf = (folders: readonly Folder[], at: Date): string =>
  JSON.stringify(
    {
      format: EXPORT_FORMAT,
      exportedAt: at.toISOString(),
      vaults: folders.map(({ folder, name, kind }) => ({ folder, name, kind })),
    },
    null,
    2,
  );

/** 消した書類と、開けないリンクのほかは、知らない項目もそのまま入れる */
function toJson({ items, readable }: Folder, paths: Paths): string {
  const products = readable.map(({ id, product }) => ({
    ...product,
    // エージェントが書き換える前の内容は、いまの記録ではない
    ...(product.agent && { agent: withoutBefore(product.agent) }),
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
    id,
  }));
  return JSON.stringify({ products, missing: items.length - readable.length }, null, 2);
}

const DOCUMENT_NAMES: Record<DocumentType, string> = {
  manual: '説明書',
  warranty: '保証書',
  receipt: 'レシート',
  other: 'その他',
};

/** 表の 1 行を作るのに使うもの */
interface Row {
  readonly vault: string;
  readonly id: string;
  readonly product: Product | NewerProduct;
  readonly paths: Paths;
  readonly today: CalendarDate | undefined;
}

/** 表の列。左から順。見出しと値を、離して書かない */
const COLUMNS: readonly {
  readonly header: string;
  readonly value: (row: Row) => string | number | undefined;
}[] = [
  { header: '保管庫', value: ({ vault }) => vault },
  { header: '種類', value: ({ product }) => KINDS[kindOf(product)].name },
  { header: '名前', value: ({ product }) => product.name },
  { header: '呼び名', value: ({ product }) => product.nickname },
  { header: 'メーカー', value: ({ product }) => product.maker },
  { header: '型番', value: ({ product }) => product.model },
  { header: '購入日', value: ({ product }) => product.purchasedOn },
  { header: '購入価格', value: ({ product }) => product.price },
  { header: '購入先', value: ({ product }) => product.shop },
  { header: '注文番号', value: ({ product }) => product.orderNumber },
  {
    header: '保証',
    value: ({ product }) =>
      product.warranties
        .map((warranty) => {
          const expiresOn = warrantyExpiry(warranty, product.purchasedOn);
          const period = expiresOn ? `${expiresOn} まで` : `${String(warranty.months ?? 0)} か月`;
          // 名前がなければ、メーカーと型番は、もう名前に出ている
          const { name, maker, model, covers, contact } = warranty;
          const device = name === undefined ? [] : [maker, model];
          const terms = [
            covers === undefined ? undefined : `対象になるもの：${covers}`,
            contact === undefined ? undefined : `連絡先：${contact}`,
          ];
          return [warrantyName(warranty), ...device, period, ...terms]
            .flatMap((text) => (text === undefined ? [] : [oneLine(text)]))
            .join(' ');
        })
        .join('\n'),
  },
  {
    header: 'いちばん近い期限',
    value: ({ product, today }) => today && deadlineText(nearestDeadline(product, today)),
  },
  {
    header: 'いまの金額と周期',
    value: ({ product, today }) =>
      today &&
      payingOf(product, today)
        .map(
          ({ payment, amount, currency, every }) =>
            `${oneLine(payment.name)} ${String(amount)} ${currency === 'usd' ? 'ドル' : '円'} (${String(every)} か月ごと)`,
        )
        .join('\n') + (unknownPayments(product, today) > 0 ? UPDATE_FIRST : ''),
  },
  { header: '手放した日・解約した日', value: ({ product }) => product.disposedOn },
  { header: 'どう手放したか', value: ({ product }) => howText(disposalOf(product)?.how) },
  { header: '手放した金額', value: ({ product }) => disposalOf(product)?.amount },
  { header: '手放した相手', value: ({ product }) => disposalOf(product)?.to },
  { header: 'メモ', value: ({ product }) => product.note },
  { header: '公式サイト', value: ({ product }) => product.siteUrl },
  {
    header: '書類',
    value: ({ id, product, paths }) =>
      documentsInUse(product)
        .flatMap(({ type, name, files, warrantyId }) =>
          files.map((file) =>
            `${DOCUMENT_NAMES[type]} ${oneLine(name)}${itsWarranty(product, warrantyId)} ${paths.get(`${id} ${file.id}`) ?? ''}`.trimEnd(),
          ),
        )
        .join('\n'),
  },
  {
    header: 'リンク',
    value: ({ product }) =>
      linksOf(product)
        .map(
          ({ type, name, url, warrantyId }) =>
            `${DOCUMENT_NAMES[type]} ${oneLine(name)}${itsWarranty(product, warrantyId)} ${url}`,
        )
        .join('\n'),
  },
  {
    header: '標準の量',
    value: ({ product }) => product.standard && quantityText(product.standard),
  },
  {
    header: '買った記録',
    value: ({ product }) =>
      purchasesOf(product)
        .map(({ on, price, quantity, unit = '', shop, note }) =>
          [
            on,
            price !== undefined && `${String(price)} 円`,
            quantity !== undefined && quantityText({ quantity, unit }),
            shop !== undefined && oneLine(shop),
            note !== undefined && oneLine(note),
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  {
    header: 'メンテ',
    value: ({ product }) =>
      (product.care ?? [])
        .map((task) => [oneLine(task.name), ...intervalTexts(task)].join(' '))
        .join('\n'),
  },
  {
    header: 'メンテの記録',
    value: ({ product }) =>
      careLogOf(product)
        .map(({ on, taskId, price, shop, odometer, note }) =>
          [
            on,
            careNameOf(product, taskId),
            price !== undefined && `${String(price)} 円`,
            shop !== undefined && oneLine(shop),
            odometer !== undefined && `${String(odometer)} km`,
            note !== undefined && oneLine(note),
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  { header: '車両情報', value: ({ product }) => linesOf(vehicleRows(product.vehicle)) },
  {
    header: 'ナンバーと車台番号',
    value: ({ product }) => linesOf(numberRows(product.vehicleNumbers)),
  },
  // いちばん新しいもの。同じ日に数え直していれば、後のもの
  {
    header: '家にある量',
    value: ({ product }) =>
      stocksOf(product)
        .slice(-1)
        .map((stock) => `${stock.on} ${quantityText(stock)}`)
        .join(),
  },
  {
    header: '給油',
    value: ({ product }) =>
      fillsOf(product)
        .map(({ on, price, quantity, partial, odometer, shop, note }) =>
          [
            on,
            price !== undefined && `${String(price)} 円`,
            quantity !== undefined && `${String(quantity)} L`,
            partial && '満タンではない',
            odometer !== undefined && `${String(odometer)} km`,
            shop !== undefined && oneLine(shop),
            note !== undefined && oneLine(note),
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  {
    header: '給油の年ごとの合計',
    value: ({ product }) =>
      fuelYearsOf(product)
        .map(({ year, count, price, quantity, from, to }) =>
          [
            `${String(year)}年`,
            `${String(count)} 回`,
            `${String(price)} 円`,
            `${String(quantity)} L`,
            from !== undefined && to !== undefined && `${String(from)}〜${String(to)} km`,
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  { header: '設置場所', value: ({ product }) => product.place },
  { header: '解約したときのメモ', value: ({ product }) => disposalOf(product)?.note },
  {
    header: '銘柄のこと',
    value: ({ product }) =>
      assetText(product) + (hasUnknownMoney(product) ? `\n${UPDATE_FIRST}` : ''),
  },
  {
    header: '持ち分',
    value: ({ product }) =>
      heldLots(product)
        .map((lot) => lotText(product, lot))
        .join('\n'),
  },
  {
    header: '売買の記録',
    value: ({ product }) =>
      heldLots(product)
        .flatMap((lot) => tradeTexts(product, lot))
        .concat(
          comingSplits(product).map(
            (split) => `${split.on} ${splitName(product.asset, split)} ${ratioText(split)} の予定`,
          ),
        )
        .join('\n'),
  },
  {
    header: '値段',
    value: ({ product }) =>
      [...enteredQuotes(product)]
        .sort((a, b) => (a.on < b.on ? -1 : 1))
        .map(({ on, price }) => `${on} ${unitPriceText(product.asset, price)}`)
        .join('\n'),
  },
  {
    header: '配当の予定',
    value: ({ product }) =>
      [...(product.dividends ?? [])]
        .sort((a, b) => a.month - b.month)
        .map(({ amount, month, holdUntil }) =>
          [
            `${String(month)}月ごろ`,
            unitPriceText(product.asset, amount),
            holdUntil !== undefined && `${oneLine(holdUntil)} まで持つ`,
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  {
    header: '入った配当',
    value: ({ product }) =>
      dividendLogOf(product)
        .reverse()
        .map(({ on, amount, received }) =>
          [
            on,
            unitPriceText(product.asset, amount),
            received !== undefined && `手取り ${moneyText(product.asset, received)}`,
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  {
    header: '株主優待',
    value: ({ product }) =>
      (product.benefits ?? [])
        .map((benefit) =>
          [
            benefitName(benefit),
            benefit.months.length > 0 && benefitMonths(benefit.months),
            ...benefitTexts(benefit, product.asset, (amount) => `${String(amount)} 円`),
            benefit.unused && '使わない',
            benefit.note !== undefined && oneLine(benefit.note),
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
  },
  {
    header: '残高',
    value: ({ product }) =>
      [...(product.balances ?? [])]
        .sort((a, b) => (a.on < b.on ? -1 : 1))
        .map(({ on, amount }) => `${on} ${moneyText(product.asset, amount)}`)
        .join('\n'),
  },
];

function toCsv({ name: vault, readable }: Folder, paths: Paths, at: Date): string {
  const today = parseCalendarDate(dayOf(at));
  // リマインダーは、持っているものではないので、表には入れない。ZIP の JSON には入る
  const listed = readable.filter(({ product }) => kindOf(product) !== 'todo');
  const rows = listed.map(({ id, product }) => {
    const row = { vault, id, product: withoutUnknownMoney(product), paths, today };
    return COLUMNS.map(({ value }) => value(row));
  });
  return [COLUMNS.map(({ header }) => header), ...rows]
    .map((row) => `${row.map(cell).join(',')}\r\n`)
    .join('');
}

/** 新しい版が書いた記録の、額の代わりに書く */
const UPDATE_FIRST = '額は、アプリを新しくしてから書き出してください';

/** 新しい版が書いた資産は、数の単位 (通貨など) が分からない。表に、円として書かない。JSON にはそのまま入る */
const withoutUnknownMoney = <T extends Product | NewerProduct>(product: T): T =>
  hasUnknownMoney(product)
    ? {
        ...product,
        lots: [],
        trades: [],
        tradeSums: [],
        quotes: [],
        balances: [],
        stockSplits: [],
        dividends: [],
        dividendLog: [],
        benefits: [],
      }
    : product;
const hasUnknownMoney = (product: Product | NewerProduct) =>
  product.kind === 'asset' && !isKnownFormat(product);

/** ドル建ての額は、円にしない。その日のレートで変わり、開くたびに合わなくなるため */
const moneyText = (asset: Asset | undefined, amount: number): string =>
  `${textOf(amount)} ${isDollar(asset) ? 'ドル' : '円'}`;
const unitPriceText = (asset: Asset | undefined, price: number): string =>
  `${pricedUnitText(asset)} ${moneyText(asset, shownPrice(asset, price))}`;
/** 買った日か、売った日のレート */
const usdSenText = (asset: Asset | undefined, sen: number | undefined): string | false =>
  isDollar(asset) && sen !== undefined && `1 ドル ${usdRateText(sen)} 円`;

const assetText = ({ asset }: Pick<Product, 'asset'>): string => {
  if (!asset) return '';
  const { code, sector, region, purity, holder, profile, highDividend, payoutRatio } = asset;
  return [
    assetTypeName(asset),
    isDollar(asset) && 'ドル建て',
    keepsBalance(asset) && holder !== undefined && `${oneLine(holder)}の分`,
    ...[code, sector, region, purity].map((text) => text !== undefined && oneLine(text)),
    highDividend && '高配当の銘柄',
    payoutRatio !== undefined && `配当性向 ${String(payoutRatio)} %`,
    ...(isMmf(asset) ? mmfTexts(asset) : []),
    ...settlementTexts(asset),
    ...bondTexts(asset, (on) => on),
    profile && `${oneLine(profile.text)} (${profile.on})`,
  ]
    .filter(Boolean)
    .join('\n');
};

const mmfTexts = ({ yieldRate, paid }: Asset): string[] => [
  ...(yieldRate === undefined ? [] : [`年の利回り ${rateText(yieldRate)} %`]),
  ...(paid ? [`円で払った額 ${textOf(paid.yen)} 円 (${paid.on} の残高の分)`] : []),
];

/** 1 つの持ち分の売買。古い順。いまの数は、これを始まりの数に順に当てたもの */
function tradeTexts(
  product: Pick<Product, 'asset' | 'lots' | 'trades' | 'tradeSums' | 'stockSplits'>,
  { start }: HeldLot,
): string[] {
  const { asset } = product;
  const priceOf = (name: string, price: number | undefined) =>
    price !== undefined && `${name} ${unitPriceText(asset, price)}`;
  const { holder, account } = start;
  const owner = [holder, account].flatMap((text) => (text === undefined ? [] : [oneLine(text)]));
  return tradeRows(product, start)
    .reverse()
    .map(({ item, quantity, gain, dollarGain }) => {
      const difference = isDollar(asset) ? dollarGain && dollarGain / 100 : gain;
      const parts =
        'trade' in item
          ? [
              item.trade.on,
              tradeName(item.trade),
              holdingText(asset, item.trade),
              priceOf('値段', item.trade.price),
              priceOf('平均の買値', item.trade.cost),
              item.trade.from === SPLIT_ORIGIN && '精錬分割に出した分',
              usdSenText(asset, item.trade.usdSen),
              difference !== undefined && `差 ${moneyText(asset, difference)}`,
            ]
          : 'split' in item
            ? [
                item.split.on,
                `${splitName(asset, item.split)} ${ratioText(item.split)}`,
                quantity !== undefined && `後は ${holdingText(asset, { quantity })}`,
              ]
            : [
                `${item.sum.from}〜${item.sum.to}`,
                `${item.sum.kind === 'sell' ? '売った' : '買った'} ${String(item.sum.count)} 回をまとめた合計`,
                holdingText(asset, {
                  ...(item.sum.weight !== undefined && { weight: item.sum.weight }),
                  quantity: Number(item.sum.quantity) / 10_000,
                }),
              ];
      return [...owner, ...parts].filter(Boolean).join(' ');
    });
}

function lotText({ asset }: Pick<Product, 'asset'>, lot: HeldLot): string {
  const { holder, account, wrapper, average: cost, boughtOn, shop, split, start } = lot;
  return [
    holder !== undefined && oneLine(holder),
    account !== undefined && oneLine(account),
    wrapper !== undefined &&
      !isCrypto(asset) &&
      (isKnownWrapper(wrapper) ? WRAPPER_NAMES[wrapper] : oneLine(wrapper)),
    holdingText(asset, lot),
    cost !== undefined && `買値 ${unitPriceText(asset, cost)}`,
    !lot.isTraded && usdSenText(asset, start.usdSen),
    lot.isTraded &&
      `(始まりは ${[holdingText(asset, start), start.cost !== undefined && `買値 ${moneyText(asset, shownPrice(asset, start.cost))}`, usdSenText(asset, start.usdSen)].filter(Boolean).join(' ')})`,
    boughtOn !== undefined && `${boughtOn} に買った`,
    shop !== undefined && oneLine(shop),
    split && `${split.on} に ${holdingText(asset, split)}から精錬分割`,
    split?.shop !== undefined && oneLine(split.shop),
    split?.fee !== undefined && `手数料 ${String(split.fee)} 円`,
    ...planTexts(start, (amount) => `${String(amount)} 円`),
  ]
    .filter(Boolean)
    .join(' ');
}

const linesOf = (rows: readonly (readonly [string, string])[]): string =>
  rows.map((row) => row.join(' ')).join('\n');

const quantityText = ({ quantity, unit = '' }: { quantity: number; unit?: string }): string =>
  `${String(quantity)} ${oneLine(unit)}`.trimEnd();

/** 「（パネルの保証）」。結び付けていなければ空 */
function itsWarranty(
  product: Parameters<typeof warrantyOf>[0],
  warrantyId: string | undefined,
): string {
  const warranty = warrantyOf(product, { warrantyId });
  return warranty ? `（${warrantyLabel(warranty) ?? warrantyName(warranty)}）` : '';
}

const deadlineText = (deadline: ReturnType<typeof nearestDeadline>): string | undefined =>
  deadline && `${deadline.dueOn} ${oneLine(deadline.name)}`;

/** 新しい画面が足した値は、そのまま入れる */
const howText = (how: string | undefined): string | undefined =>
  how !== undefined && isKnownHow(how) ? DISPOSAL_NAMES[how] : how;

/**
 * 式として動く文字で始まる値には、`'` を付ける。全角の記号も、式とみなす表計算がある。
 * 先頭の空白と見えない文字は、読み込むときに除かれることがあるので、飛ばして確かめる
 */
function cell(value: string | number | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const guarded =
    /^[=+\-@＝＋－＠]/.test(visibleText(value)) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${guarded.replaceAll('"', '""')}"`;
}
