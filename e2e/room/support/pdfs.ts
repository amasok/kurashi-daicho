import { deflateSync } from 'node:zlib';

// テストで使う PDF。すべてここで組み立て、外のファイルは使わない

/** 辞書だけのものか、辞書と中身のあるもの */
type PdfObject = string | readonly [dictionary: string, content: string | Buffer];

/** 番号 1 から並べたものを、1 つの PDF にする。1 が全体の入口 */
function pdf(objects: readonly PdfObject[], trailer = ''): Buffer {
  const parts: Buffer[] = [];
  let length = 0;
  const write = (content: string | Buffer) => {
    const bytes = Buffer.from(content as string, 'latin1');
    parts.push(bytes);
    length += bytes.length;
  };
  write('%PDF-1.7\n');
  const offsets = objects.map((object, index) => {
    const offset = length;
    write(`${String(index + 1)} 0 obj\n`);
    if (typeof object === 'string') write(object);
    else {
      const content = Buffer.from(object[1] as string, 'latin1');
      write(`<< ${object[0]} /Length ${String(content.length)} >>\nstream\n`);
      write(content);
      write('\nendstream');
    }
    write('\nendobj\n');
    return offset;
  });
  const start = length;
  write(`xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`);
  for (const offset of offsets) write(`${String(offset).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R ${trailer} >>\n`);
  write(`startxref\n${String(start)}\n%%EOF\n`);
  return Buffer.concat(parts);
}

interface OnePage {
  content: string;
  /** 5 番から後ろに置くもの */
  objects?: readonly PdfObject[];
  resources?: string;
  box?: string;
  page?: string;
  catalog?: string;
  trailer?: string;
}

/** 1 ページだけの PDF。大きさは、はじめは 100×100 */
function onePage({
  content,
  objects = [],
  resources = '',
  box = '0 0 100 100',
  page = '',
  catalog = '',
  trailer = '',
}: OnePage): Buffer {
  return pdf(
    [
      `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Contents 4 0 R /Resources << ${resources} >> ${page} >>`,
      ['', content],
      ...objects,
    ],
    trailer,
  );
}

/** ページごとに、赤の濃さ (番号 × 20) を変えて塗ったもの */
export function pages(count: number): Buffer {
  const numbers = Array.from({ length: count }, (_, index) => index);
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${numbers.map((index) => `${String(3 + index * 2)} 0 R`).join(' ')}] /Count ${String(count)} >>`,
    ...numbers.flatMap((index): PdfObject[] => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Contents ${String(4 + index * 2)} 0 R >>`,
      ['', `${String(((index + 1) * 20) / 255)} 0 0 rg 0 0 100 200 re f`],
    ]),
  ]);
}

/** 大きさだけを変えた、真っ黒な 1 ページ */
export const sized = (width: number, height: number, page = ''): Buffer =>
  onePage({
    box: `0 0 ${String(width)} ${String(height)}`,
    content: `0 0 ${String(width)} ${String(height)} re f`,
    page,
  });

/** 「亜」の番号 (Adobe-Japan1) */
const CID = 1125;

const japaneseFont = (descriptor: string, map: string): PdfObject[] => [
  '<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
  `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Test /DW 1000 ${map} /FontDescriptor 7 0 R /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> >>`,
  `<< /Type /FontDescriptor /FontName /Test /Flags 4 /FontBBox [0 0 1000 1000] /Ascent 1000 /Descent 0 /CapHeight 1000 /ItalicAngle 0 /StemV 80 ${descriptor} >>`,
];

const JAPANESE = {
  content: 'BT /F1 100 Tf <889F> Tj ET',
  resources: '/Font << /F1 5 0 R >>',
};

/**
 * Shift_JIS の「亜」。入れてあるフォントは、「亜」の番号のところだけが四角で、ほかは空。
 * 文字の対応表を読めたときだけ、真っ黒になる
 */
export function japanese(): Buffer {
  const map = Buffer.alloc(2 * (CID + 1));
  map.writeUInt16BE(1, 2 * CID);
  const font = squareFont();
  return onePage({
    ...JAPANESE,
    objects: [
      ...japaneseFont('/FontFile2 8 0 R', '/CIDToGIDMap 9 0 R'),
      [`/Length1 ${String(font.length)}`, font],
      ['', map],
    ],
  });
}

/** フォントを入れていない「亜」。端末のフォントで描く */
export const japaneseWithoutFont = (): Buffer =>
  onePage({ ...JAPANESE, objects: japaneseFont('', '') });

/** フォントを入れていない Helvetica。代わりのフォントで描く */
export const latinWithoutFont = (): Buffer =>
  onePage({
    content: 'BT /F1 100 Tf 10 10 Td (H) Tj ET',
    resources: '/Font << /F1 5 0 R >>',
    objects: ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  });

/** 2 つの字だけの TrueType フォント。0 番は空、1 番は 1 字分の四角 */
function squareFont(): Buffer {
  const words = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => bytes.writeUInt16BE(value & 0xffff, index * 2));
    return bytes;
  };
  const glyph = Buffer.concat([
    words(1, 0, 0, 1000, 1000, 3, 0),
    Buffer.from([1, 1, 1, 1]),
    words(0, 0, 1000, 0, 0, 1000, 0, -1000),
  ]);
  const tables: [string, Buffer][] = [
    ['glyf', glyph],
    // 版、改訂、検査の値、印 (0x5F0F3CF5)、旗、1000 分の 1 の単位、日付 2 つ、大きさなど
    [
      'head',
      words(
        1,
        0,
        1,
        0,
        0,
        0,
        0x5f0f,
        0x3cf5,
        0,
        1000,
        ...Array<number>(8).fill(0),
        0,
        0,
        1000,
        1000,
        0,
        8,
        2,
        0,
        0,
      ),
    ],
    ['hhea', words(1, 0, 1000, 0, 0, 1000, 0, 0, 1000, 1, 0, 0, 0, 0, 0, 0, 0, 2)],
    ['hmtx', words(1000, 0, 1000, 0)],
    ['loca', words(0, 0, glyph.length / 2)],
    ['maxp', words(1, 0, 2, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)],
  ];
  let offset = 12 + tables.length * 16;
  const directory = tables.map(([name, content]) => {
    const entry = Buffer.alloc(16);
    entry.write(name, 'latin1');
    entry.writeUInt32BE(offset, 8);
    entry.writeUInt32BE(content.length, 12);
    offset += Math.ceil(content.length / 4) * 4;
    return entry;
  });
  return Buffer.concat([
    words(1, 0, tables.length, 64, 2, 32),
    ...directory,
    ...tables.map(([, content]) =>
      Buffer.concat([content, Buffer.alloc((4 - (content.length % 4)) % 4)]),
    ),
  ]);
}

const DRAW_IMAGE = { content: '100 0 0 100 0 0 cm /I Do', resources: '/XObject << /I 5 0 R >>' };

const image = (dictionary: string, content: Buffer): Buffer =>
  onePage({
    ...DRAW_IMAGE,
    objects: [[`/Type /XObject /Subtype /Image ${dictionary}`, content]],
  });

/** 16×16 を (200, 30, 40) で塗った画像を、OpenJPEG の opj_compress で変えたもの */
const RED_JPEG_2000 =
  '/0//UQAvAAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEBAAQEAAH/XAAEQED/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAB1AAH/k8fUPhFQVK/fR7K3AAAAAGEhL9rEQAAAwkJftpkAAAGEhL/B8g8UAFyv9JywPAAAAABhIS/fgYAUAFyv9JywPAAAAABhIS/axEAAAMJCX7aZAAABhIS/bTIAAAMJCX7aZAAABhIS/3//2Q==';

export const jpeg2000 = (): Buffer =>
  image(
    '/Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode',
    Buffer.from(RED_JPEG_2000, 'base64'),
  );

/** 真っ黒な 16×16 を、JBIG2 の中の MMR (ファクスの形式) で書いたもの */
export function jbig2(): Buffer {
  const numbers = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    return bytes;
  };
  const segment = (number: number, type: number, content: Buffer) =>
    Buffer.concat([numbers(number), Buffer.from([type, 0, 1]), numbers(content.length), content]);
  // 1 行目は「白 0、黒 16」、残りの 15 行は「上と同じ」、最後に終わりの印を 2 つ
  const bits = `001001101010000010111${'11'.repeat(15)}${'000000000001'.repeat(2)}`.padEnd(72, '0');
  const rows = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  return image(
    '/Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode',
    Buffer.concat([
      segment(0, 48, Buffer.concat([numbers(16, 16, 0, 0), Buffer.from([0, 0, 0])])),
      segment(1, 38, Buffer.concat([numbers(16, 16, 0, 0), Buffer.from([0, 1]), rows])),
    ]),
  );
}

/** 小さく縮めた、縦横が同じ真っ黒な画像 */
export const hugeImage = (side: number): Buffer =>
  image(
    `/Width ${String(side)} /Height ${String(side)} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
    deflateSync(Buffer.alloc(Math.min(side * side, 50_000_000))),
  );

/** 同じ壊れた画像を、2 つのページで使うもの */
export const brokenImageTwice = (): Buffer =>
  pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[1, 2].map(
      () =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R /Resources << /XObject << /I 6 0 R >> >> >>',
    ),
    ['', DRAW_IMAGE.content],
    [
      '/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode',
      'broken',
    ],
  ]);

/** 型抜き (白黒のスキャンに多い) に使う、壊れた画像 */
export const brokenMask = (): Buffer =>
  image(
    '/Width 16 /Height 16 /ImageMask true /BitsPerComponent 1 /Filter /JPXDecode',
    Buffer.from('broken'),
  );

/** ページの中身に直接書いた、壊れた画像 */
export const brokenInlineImage = (): Buffer =>
  onePage({
    content:
      '100 0 0 100 0 0 cm BI /W 16 /H 16 /CS /RGB /BPC 8 /F /DCT ID \u00ff\u00d8broken\u00ff\u00d9\nEI\n0 0 0 0 re f\n',
  });

/** 開くとすぐに動くもの、外へ送るもの、外から読むものを、思いつくだけ入れたもの */
export function hostile(url: string): Buffer {
  const script = (code: string) => `<< /S /JavaScript /JS (${code}) >>`;
  const send = `this.submitForm\\({cURL: "${url}/script"}\\); app.launchURL\\("${url}/launch", true\\); app.alert\\("x"\\);`;
  return onePage({
    content: '1 0 0 rg 0 0 100 100 re f /I Do',
    resources: '/XObject << /I 5 0 R >>',
    catalog: `/OpenAction ${script(send)}
      /AA << /WC ${script(send)} /DP ${script(send)} >>
      /Names << /JavaScript << /Names [(a) ${script(send)}] >> /EmbeddedFiles << /Names [(a.html) 6 0 R] >> >>
      /AcroForm << /Fields [8 0 R] /NeedAppearances true /XFA 9 0 R >>`,
    page: `/AA << /O << /S /URI /URI (${url}/page-open) >> /C ${script(send)} >> /Annots [8 0 R 10 0 R 11 0 R 12 0 R]`,
    objects: [
      // 中身が外にある画像
      [
        `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /F << /FS /URL /F (${url}/image) >>`,
        '',
      ],
      '<< /Type /Filespec /F (a.html) /EF << /F 7 0 R >> >>',
      ['/Type /EmbeddedFile /Subtype /text#2Fhtml', `<script>fetch("${url}/embedded")</script>`],
      `<< /Type /Annot /Subtype /Widget /FT /Btn /T (send) /Rect [0 0 50 50] /A << /S /SubmitForm /F << /FS /URL /F (${url}/form) >> >> /AA << /E ${script(send)} /PO ${script(send)} >> >>`,
      [
        '',
        `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template xmlns="http://www.xfa.org/schema/xfa-template/3.0/"><subform><field><value><image href="${url}/xfa"/></value></field></subform></template></xdp:xdp>`,
      ],
      `<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /Launch /F << /FS /URL /F (${url}/start) >> >> >>`,
      `<< /Type /Annot /Subtype /RichMedia /Rect [0 0 50 50] /AA << /PV << /S /URI /URI (${url}/media) >> >> >>`,
      `<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /GoToR /F << /FS /URL /F (${url}/other) >> /D [0 /Fit] >> >>`,
    ],
  });
}

/** リンクだけを、左上から 10 ずつ下に並べたもの */
export const linked = (urls: readonly string[]): Buffer =>
  onePage({
    content: '',
    page: `/Annots [${urls.map((_, index) => `${String(5 + index)} 0 R`).join(' ')}]`,
    objects: urls.map(
      (url, index) =>
        `<< /Type /Annot /Subtype /Link /Rect [0 ${String(90 - index * 10)} 50 ${String(100 - index * 10)}] /A << /S /URI /URI (${url}) >> >>`,
    ),
  });

/** 開くのにパスワードが要るもの。鍵の値はでたらめなので、どのパスワードでも開かない */
export const locked = (): Buffer =>
  onePage({
    content: '',
    trailer: `/Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >> /ID [<33> <33>]`,
  });

/** 入れ子の部品を 10 回ずつ呼び、10 の 9 乗回描こうとするもの */
export function explosive(): Buffer {
  const depth = 9;
  return onePage({
    content: '/X Do '.repeat(10),
    resources: '/XObject << /X 5 0 R >>',
    objects: Array.from({ length: depth }, (_, index) => {
      const last = index === depth - 1;
      const next = last ? '' : `/Resources << /XObject << /X ${String(6 + index)} 0 R >> >>`;
      return [
        `/Type /XObject /Subtype /Form /BBox [0 0 100 100] ${next}`,
        last ? '0 0 1 1 re f' : '/X Do '.repeat(10),
      ] as const;
    }),
  });
}

/** 描くものはないのに、読むだけで何分もかかるもの */
export const endless = (): Buffer =>
  onePage({
    content: '/X Do '.repeat(10_000),
    resources: '/XObject << /X 5 0 R >>',
    objects: [
      [
        '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode',
        deflateSync(Buffer.alloc(20_000_000, ' ')),
      ],
    ],
  });

/** 1 ページ目は描けて、2 ページ目を読むのに何分もかかるもの */
export const endlessLater = (): Buffer =>
  pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 6 0 R /Resources << /XObject << /X 7 0 R >> >> >>',
    ['', '1 0 0 rg 0 0 100 100 re f'],
    ['', '/X Do '.repeat(10_000)],
    [
      '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode',
      deflateSync(Buffer.alloc(20_000_000, ' ')),
    ],
  ]);

/** 途中から壊れていて、ページを 1 つも読めないもの */
export const broken = (): Buffer =>
  Buffer.from(`%PDF-1.7\n${'\u00ff\u0000<<[('.repeat(1000)}`, 'latin1');
