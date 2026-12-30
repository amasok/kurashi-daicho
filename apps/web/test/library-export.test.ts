// 保管庫ごとの書き出し。名前は、ほかの人が付けたものとして扱う。記録は架空のもの
import type { Bytes } from '@torisetsu/crypto';
import type { Product, ProductFile } from '@torisetsu/domain/library';
import { parseCalendarDate } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { exportProducts, type VaultExport } from '../src/contexts/library/application/export.ts';
import { LibraryError } from '../src/contexts/library/application/ports.ts';
import type { LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
  personalOnly,
  text,
} from './support/library.ts';
import { jpeg } from './support/photos.ts';

const AT = Date.parse('2026-12-27T09:00:00.000Z');
const FILE_KEY = 'file-key-that-must-not-leave';
const day = (value: string) => {
  const found = parseCalendarDate(value);
  if (!found) throw new Error(value);
  return found;
};
const file = (id: string): ProductFile => ({
  ...{ id, key: FILE_KEY, type: 'jpeg', size: 3, pages: 1 },
});
const BYTES: Bytes = new Uint8Array([1, 2, 3]);
const read = () => Promise.resolve(BYTES);

const CAR = {
  ...{ format: 1, kind: 'car', name: '架空の軽自動車', nickname: '青い車', editedAt: 1 },
  warranties: [],
  documents: [{ id: 'd1', type: 'receipt', name: '車検証', files: [file('f1')], addedAt: 1 }],
  deadlines: [
    { id: 'x1', name: '車検', dueOn: day('2027-03-10'), action: 'renew', later: [1] },
    { id: 'x2', name: '保険', dueOn: day('2027-02-01'), action: 'renew' },
  ],
  payments: [{ id: 'p1', name: '保険料', later: 'x' }],
  history: [
    { id: 'h1', on: day('2026-01-01'), paymentId: 'p1', amount: 40_000, every: 12 },
    { id: 'h2', on: day('2026-02-01'), paymentId: 'p1', amount: 42_000, every: 12 },
  ],
  later: { deep: [{ colour: '白' }] },
} as unknown as Product;

const DISPOSED = {
  ...{ format: 1, name: '加湿器', warranties: [], documents: [], editedAt: 2 },
  disposedOn: day('2026-11-03'),
  disposal: { how: 'sold', amount: 5000, to: '=架空の店', later: true },
} as unknown as Product;

const pathsOf = (files: ReadonlyMap<string, Bytes>) => [...files.keys()];

describe('ZIP の形', () => {
  it('保管庫ごとのフォルダに分け、知らない項目も含めて、入れたものと同じものが入る', async () => {
    const vaults: VaultExport[] = [
      { name: '自分', kind: 'personal', items: [{ id: 'r1', product: CAR }] },
      { name: '山の家', kind: 'shared', items: [{ id: 'r2', product: DISPOSED }] },
    ];
    const { files } = await exportedBy(exportProducts(vaults, AT, read));
    expect(pathsOf(files)).toEqual([
      'export.json',
      '自分/products.json',
      '自分/products.csv',
      '山の家/products.json',
      '山の家/products.csv',
      '自分/青い車/車検証.jpg',
    ]);
    expect(JSON.parse(text(files.get('export.json')))).toEqual({
      format: 1,
      exportedAt: '2026-12-27T09:00:00.000Z',
      vaults: [
        { folder: '自分', name: '自分', kind: 'personal' },
        { folder: '山の家', name: '山の家', kind: 'shared' },
      ],
    });
    expect(files.get('自分/青い車/車検証.jpg')).toEqual(BYTES);
    const { key, ...rest } = file('f1');
    const [document] = CAR.documents;
    expect(JSON.parse(text(files.get('自分/products.json')))).toEqual({
      products: [
        {
          ...CAR,
          id: 'r1',
          documents: [{ ...document, files: [{ ...rest, path: '自分/青い車/車検証.jpg' }] }],
        },
      ],
      missing: 0,
    });
    expect(JSON.parse(text(files.get('山の家/products.json')))).toEqual({
      products: [{ ...DISPOSED, id: 'r2' }],
      missing: 0,
    });
    for (const bytes of files.values()) expect(text(bytes)).not.toContain(key);
  });

  it('表に、保管庫・種類・いちばん近い期限・いまの金額・手放した記録を入れる', async () => {
    const items = [
      { id: 'r1', product: CAR },
      { id: 'r2', product: DISPOSED },
    ];
    const { csv } = await exportedBy(exportProducts(personalOnly(items), AT, read));
    expect(csv).toContain(
      '"いちばん近い期限","いまの金額と周期","手放した日・解約した日","どう手放したか","手放した金額","手放した相手"',
    );
    expect(csv).toContain('"自分","車","架空の軽自動車","青い車"');
    expect(csv).toContain('"2027-02-01 保険","保険料 42000 円 (12 か月ごと)"');
    // 相手の名前も、式として動かさない。手放したものの期限は出さない
    expect(csv).toContain(`"2026-11-03","売った",5000,"'=架空の店"`);
  });

  it('解約した契約は、解約した日とメモが表に入り、いまの金額は入らない', async () => {
    const product = {
      ...{ ...DISPOSED, kind: 'contract', name: '架空の回線', disposal: { note: '=乗り換え' } },
      payments: [{ id: 'p1', name: '月額' }],
      history: [{ id: 'h1', on: day('2026-01-01'), paymentId: 'p1', amount: 980, every: 1 }],
    } as unknown as Product;
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), AT, read),
    );
    const [header = '', row = ''] = csv.split('\r\n');
    expect(header).toMatch(
      /,"解約したときのメモ","銘柄のこと","持ち分","売買の記録","値段","配当の予定","入った配当","株主優待","残高"$/,
    );
    expect(row).toMatch(/,"'=乗り換え","","","","","","","",""$/);
    expect(row).toContain('"2026-11-03"');
    expect(row).not.toContain('980');
  });
});

describe('信用できない保管庫の名前', () => {
  const HOSTILE = [
    '../../etc',
    '..',
    '/',
    '\\\\server\\share',
    'C:\\Windows',
    'export.json',
    'ＥＸＰＯＲＴ.JSON',
    '入らなかったもの.txt',
    '山\u0000の\u202e家\n',
    '山の家',
    '山の家',
    'CON',
    'あ'.repeat(5000),
    '',
  ];

  it('フォルダの外に出ず、ほかの保管庫やいちばん上のファイルと重ならない', async () => {
    const vaults = HOSTILE.map((name): VaultExport => ({
      name,
      kind: 'shared',
      items: [{ id: 'r', product: CAR }],
    }));
    const { files } = await exportedBy(exportProducts(vaults, AT, read));
    const paths = pathsOf(files);
    expect(paths).toHaveLength(1 + HOSTILE.length * 3);
    for (const path of paths) {
      expect(path).not.toMatch(/\\|^\/|:|[\p{Cc}\p{Cf}]/u);
      for (const piece of path.split('/')) {
        expect(piece).not.toMatch(/^\.*$/);
        expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(255);
      }
    }
    const tops = new Set(paths.map((path) => path.split('/')[0]?.normalize('NFKC').toLowerCase()));
    expect(tops.size).toBe(1 + HOSTILE.length);
    const { vaults: written } = JSON.parse(text(files.get('export.json'))) as {
      vaults: { folder: string; name: string }[];
    };
    expect(written.map(({ name }) => name)).toEqual(HOSTILE);
    for (const { folder } of written) expect(files.has(`${folder}/products.json`)).toBe(true);
  });
});

describe('端末からの書き出し', () => {
  async function openTwo() {
    const server = new FakeLibraryServer();
    const hanako = await newAccount('hanako');
    const shared = (await newAccount('shared')).vaults;
    const account: LibraryAccount = { ...hanako, vaults: [...hanako.vaults, ...shared] };
    const device = new FakeDevice(server, ['hanako']);
    const library = await device.open(hanako);
    const picture = { type: 'receipt' as const, name: 'レシート', pages: [jpeg()] };
    expect(await library.edit().save(input({ name: '炊飯器' }))).toMatchObject({ status: 'saved' });
    expect(await library.addDocument(only(library).id, picture)).toBeNull();
    await flush(library);
    return { server, hanako, account, library, device };
  }

  it('選んだ保管庫だけを、渡された名前で入れる。アカウントと保管庫の ID は入らない', async () => {
    const { hanako, library } = await openTwo();
    const [vault] = hanako.vaults;
    if (!vault) throw new Error('保管庫がない');
    const chosen = [{ id: vault.id, name: '自分' }];
    const { files, count } = await exportedBy(library.exportAll(chosen));
    expect(count).toBe(1);
    for (const [path, bytes] of files) {
      expect(path).not.toContain(vault.id);
      expect(text(bytes)).not.toContain(vault.id);
      expect(text(bytes)).not.toContain('hanako');
    }
    expect((await exportedBy(library.exportAll([]))).count).toBe(0);
  });

  it('開けない保管庫は、入れずに、名前を伝える', async () => {
    const { library } = await openTwo();
    const chosen = [{ id: crypto.randomUUID(), name: '山の家' }];
    expect(await exportedBy(library.exportAll(chosen))).toMatchObject({
      ...{ count: 0, missing: 0, unopened: ['山の家'] },
    });
  });

  it('1 日に受け取れる数に達したら、入らなかったものの名前と、達したことを伝える', async () => {
    const { server, hanako } = await openTwo();
    const second = await new FakeDevice(server, ['hanako']).open(hanako);
    server.before = (method) => {
      if (method === 'chunk') throw new LibraryError('file-daily-limit');
    };
    const result = await exportedBy(second.exportAll());
    expect(result).toMatchObject({
      ...{ count: 1, lost: 1, limited: true, lostPaths: ['自分/炊飯器/レシート.jpg'] },
    });
    expect(text(result.files.get('入らなかったもの.txt'))).toContain('レシート.jpg');
  });
});
