// 記録の項目を足したときに、書き出す表と検索で「扱う / わざと扱わない」を選ばせる。記録は架空のもの
import {
  type CalendarDate,
  matchesSearch,
  type Product,
  searchKeys,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { unzip } from './support/zip.ts';

const id = (last: number) => `00000000-0000-4000-8000-${String(last).padStart(12, '0')}`;
const day = (text: string) => text as CalendarDate;
const AT = Date.parse('2026-12-30T03:00:00.000Z');

const PLAIN: Product = { format: 1, name: '架空の品', warranties: [], documents: [], editedAt: 1 };
const STOCK = { kind: 'asset', asset: { type: 'stock-jp' } } as const;
const HELD = { ...STOCK, lots: [{ id: id(1), quantity: 100 }] };
const DISPOSED = { disposedOn: day('2026-02-01') };
const FILE = { id: id(1), key: 'A'.repeat(43), type: 'jpeg', size: 1, pages: 1 } as const;
const PAID = { payments: [{ id: id(1), name: '会費' }] };

interface Use {
  /** この項目を入れる前の記録。ほかの項目がないと出ないもののため */
  readonly on?: Partial<Product>;
  readonly value: unknown;
  /** 書き出す表 (products.csv) に出す。JSON には、どの項目も入る */
  readonly csv: boolean;
  /** 検索で見つかる言葉。null は、わざと探さない */
  readonly search: string | null;
}

/** `Product` に項目を足すと、ここに足すまで型エラーになる */
const USES: Record<Exclude<keyof Product, 'format' | 'editedAt'>, Use> = {
  kind: { value: 'car', csv: true, search: '車' },
  name: { value: 'ほしぞら炊飯器', csv: true, search: 'ほしぞら' },
  nickname: { value: '台所の', csv: true, search: '台所' },
  maker: { value: 'ミナト電機', csv: true, search: 'ミナト' },
  model: { value: 'RC-55K', csv: true, search: 'RC55K' },
  place: { value: '寝室', csv: true, search: '寝室' },
  purchasedOn: { value: day('2026-01-02'), csv: true, search: null },
  price: { value: 12_800, csv: true, search: null },
  // 表に出すのは、画面の欄と一緒に作る (docs/contract-targets.md の段 4)
  shop: { value: 'ほしぞら電器', csv: false, search: 'ほしぞら' },
  orderNumber: { value: 'AB-0001', csv: false, search: 'ab0001' },
  note: { value: '引き出しの中', csv: true, search: '引き出し' },
  siteUrl: { value: 'https://example.com/rice', csv: true, search: 'example.com' },
  disposedOn: { value: day('2026-02-01'), csv: true, search: null },
  disposal: {
    ...{ on: DISPOSED, value: { how: 'sold', amount: 500, to: '架空の店' } },
    ...{ csv: true, search: '架空の店' },
  },
  warranties: { value: [{ id: id(1), name: '延長保証', months: 12 }], csv: true, search: '延長' },
  documents: {
    value: [{ id: id(1), type: 'receipt', name: '領収書', files: [FILE] }],
    ...{ csv: true, search: '領収書' },
  },
  links: {
    value: [{ id: id(1), type: 'manual', name: '使い方', url: 'https://example.com/' }],
    ...{ csv: true, search: null },
  },
  deadlines: {
    value: [{ id: id(1), name: '車検', action: 'renew', dueOn: day('2027-03-10') }],
    ...{ csv: true, search: '車検' },
  },
  history: {
    on: PAID,
    value: [{ id: id(2), on: day('2026-01-01'), paymentId: id(1), amount: 500, every: 1 }],
    ...{ csv: true, search: null },
  },
  payments: {
    on: {
      history: [{ id: id(2), on: day('2026-01-01'), paymentId: id(1), amount: 500, every: 1 }],
    },
    ...{ value: PAID.payments, csv: true, search: '会費' },
  },
  standard: { value: { quantity: 2, unit: '本' }, csv: true, search: null },
  purchases: {
    value: [{ id: id(1), on: day('2026-01-02'), shop: '青空商店' }],
    ...{ csv: true, search: '青空' },
  },
  stocks: { value: [{ id: id(1), on: day('2026-01-02'), quantity: 3 }], csv: true, search: null },
  care: { value: [{ id: id(1), name: '洗濯槽の掃除' }], csv: true, search: '洗濯槽' },
  careLog: {
    value: [{ id: id(1), taskId: id(2), on: day('2026-01-02'), shop: '青空工場' }],
    ...{ csv: true, search: '青空' },
  },
  vehicle: { value: { grade: 'G' }, csv: true, search: null },
  // エージェントの検索も同じ関数を使うので、探さない
  vehicleNumbers: { value: { plate: '架空 500 あ 1' }, csv: true, search: null },
  fuel: {
    value: [{ id: id(1), on: day('2026-01-02'), shop: '青空石油' }],
    ...{ csv: true, search: '青空' },
  },
  fuelYears: {
    value: [{ year: 2025, count: 3, price: 9000, quantity: 60 }],
    ...{ csv: true, search: null },
  },
  asset: { on: { kind: 'asset' }, value: { type: 'stock-jp' }, csv: true, search: '日本株' },
  lots: {
    ...{ on: STOCK, value: [{ id: id(1), quantity: 100, account: '青空証券' }] },
    ...{ csv: true, search: '青空' },
  },
  quotes: {
    ...{ on: HELD, value: [{ on: day('2026-01-05'), price: 1000, checkedAt: 1 }] },
    ...{ csv: true, search: null },
  },
  balances: {
    ...{ on: { format: 5, kind: 'asset', asset: { type: 'cash' } } },
    ...{ value: [{ on: day('2026-01-05'), amount: 1000, checkedAt: 1 }], csv: true, search: null },
  },
  dividends: {
    ...{ on: HELD, value: [{ id: id(1), amount: 1000, month: 6, checkedAt: 1 }] },
    ...{ csv: true, search: null },
  },
  dividendLog: {
    ...{ on: HELD, value: [{ id: id(1), on: day('2026-06-30'), amount: 1000 }] },
    ...{ csv: true, search: null },
  },
  benefits: {
    ...{ on: HELD, value: [{ id: id(1), name: 'お米券', kind: 'goods', months: [3], steps: [] }] },
    ...{ csv: true, search: 'お米券' },
  },
  trades: {
    on: HELD,
    value: [{ id: id(2), lotId: id(1), on: day('2026-01-05'), kind: 'buy', quantity: 100 }],
    ...{ csv: true, search: null },
  },
  tradeSums: {
    on: HELD,
    value: [
      {
        ...{ id: id(2), lotId: id(1), kind: 'buy', count: 2, quantity: '1000000', amount: '0' },
        ...{ from: day('2024-01-05'), to: day('2024-02-05') },
      },
    ],
    ...{ csv: true, search: null },
  },
  stockSplits: {
    ...{ on: HELD, value: [{ id: id(2), on: day('2027-04-01'), from: 1, to: 2 }] },
    ...{ csv: true, search: null },
  },
  // 名前は対象の記録にあるので、1 つの記録だけでは探せず、表にも出せない。JSON には ID が入る
  targets: { on: { kind: 'contract' }, value: [{ id: id(1) }], csv: false, search: null },
  cancellation: {
    ...{ on: { kind: 'contract' }, value: { phone: '0000', note: '電話だけ' } },
    ...{ csv: false, search: null },
  },
  // 解約の方法は、JSON にだけ入る
  // 同じ記録を 2 度足さないためや、端末が続きをするための印。人が読むものではない
  fuelFolded: { value: [{ id: id(1) }], csv: false, search: null },
  quotesGone: { on: HELD, value: [{ on: day('2026-01-05'), at: 1 }], csv: false, search: null },
  tradeFolded: {
    ...{ on: HELD, value: [{ id: id(3), sum: id(2), quantity: 1 }] },
    ...{ csv: false, search: null },
  },
  tradeFoldedIds: { on: HELD, value: [id(3)], csv: false, search: null },
  rounds: {
    ...{ on: HELD, value: [{ id: id(1), plan: { until: '2026-01' } }] },
    ...{ csv: false, search: null },
  },
  // リマインダーは、表に入れない
  schedule: {
    ...{ on: { kind: 'todo' }, value: { repeat: 'daily', time: '08:00', from: 1 } },
    ...{ csv: false, search: null },
  },
  picture: { value: { documentId: id(1), thumbnail: 'AAAA' }, csv: false, search: null },
  agent: {
    value: { name: '架空の道具', at: 1, action: 'added', unchecked: ['name'] },
    ...{ csv: false, search: null },
  },
  manual: { value: { status: 'not-found' }, csv: false, search: null },
  sitePicture: { value: { status: 'found' }, csv: false, search: null },
  // 消したものは、書き出す前に外す
  deletedAt: { value: 1, csv: false, search: null },
};

async function csvOf(product: Product): Promise<string> {
  const vaults = [{ name: '自分', kind: 'personal' as const, items: [{ id: id(9), product }] }];
  const { blob } = await exportProducts(vaults, AT, () => Promise.resolve(null)).next(
    new AbortController().signal,
  );
  const files = unzip(new Uint8Array(await blob.arrayBuffer()));
  return new TextDecoder().decode(files.get('自分/products.csv'));
}

describe('記録のどの項目も、表と検索で扱うかを決めてある', () => {
  it.each(Object.entries(USES))('%s', async (field, { on = {}, value, csv, search }) => {
    const before: Product = { ...PLAIN, ...on };
    const after = { ...before, [field]: value };
    expect((await csvOf(after)) !== (await csvOf(before))).toBe(csv);
    const keys = searchKeys(after);
    if (search === null) expect(keys).toEqual(searchKeys(before));
    else {
      expect(matchesSearch(keys, search)).toBe(true);
      expect(matchesSearch(searchKeys(before), search)).toBe(false);
    }
  });
});
