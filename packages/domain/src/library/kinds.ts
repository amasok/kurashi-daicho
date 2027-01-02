import type { NewerProduct, Product } from './product.ts';

/** 種類によって、入れる所があるかが変わる項目。`name` はどの種類にも、`deadlines` は `todo` のほかの種類にある */
type OptionalField =
  | 'nickname'
  | 'maker'
  | 'model'
  /** 設置場所 */
  | 'place'
  | 'purchasedOn'
  | 'price'
  /** 購入先と注文番号 */
  | 'shop'
  | 'orderNumber'
  | 'note'
  | 'siteUrl'
  | 'warranties'
  | 'documents'
  | 'links'
  | 'payments'
  | 'cancellation'
  /** 契約と消耗品の、対象の製品・車・家・人 */
  | 'targets'
  | 'disposal'
  /** 買った記録と、標準の量と、家にある量 */
  | 'purchases'
  /** 定期メンテの、やることと、やった記録 */
  | 'care'
  /** 車両情報・番号・走行距離 */
  | 'vehicle'
  /** 給油 */
  | 'fuel'
  /** 株・投資信託・金の、銘柄のことと、持ち分と、値段 */
  | 'asset'
  /** リマインダーの、いつ・だれに */
  | 'schedule';

export interface KindRule {
  readonly name: string;
  readonly fields: readonly OptionalField[];
  /** 書類と写真を置く所。なければ、書類を入れない */
  readonly documents?: 'above-deadlines' | 'below-deadlines';
}

const COMMON = ['nickname', 'note', 'documents', 'links', 'payments'] as const;

/** 種類ごとの項目 (docs/stage-6.md・docs/supplies.md・docs/care.md・docs/assets.md・docs/stage-8.md・docs/contract-targets.md)。登録・詳細・エージェントの道具が、同じものを使う */
export const KINDS = {
  product: {
    name: '製品',
    fields: [
      ...COMMON,
      'maker',
      'model',
      'place',
      'purchasedOn',
      'price',
      'shop',
      'orderNumber',
      'siteUrl',
      'warranties',
      'disposal',
    ],
    documents: 'above-deadlines',
  },
  car: {
    name: '車',
    fields: [
      ...COMMON,
      'maker',
      'model',
      'purchasedOn',
      'price',
      'shop',
      'orderNumber',
      'siteUrl',
      'warranties',
      'disposal',
      'care',
      'vehicle',
      'fuel',
    ],
    documents: 'below-deadlines',
  },
  home: {
    name: '家',
    fields: [...COMMON, 'purchasedOn', 'price', 'disposal', 'care'],
    documents: 'above-deadlines',
  },
  contract: {
    name: '契約',
    fields: [...COMMON, 'siteUrl', 'cancellation', 'targets', 'disposal'],
    documents: 'below-deadlines',
  },
  // 番号と画像の入る所を作らない。更新のメモも、メモと同じに扱う
  person: { name: '人', fields: ['nickname'] },
  // 続く支払いは入れない。払った額は、買った記録から求める (docs/supplies.md)
  supply: {
    name: '消耗品',
    fields: ['nickname', 'note', 'documents', 'links', 'targets', 'disposal', 'purchases'],
    documents: 'below-deadlines',
  },
  // 購入日と購入金額は入れない。持ち分にある (docs/assets.md)。エージェントには、決めた道具だけで見せる (agent の records.ts)
  asset: {
    name: '資産',
    fields: ['nickname', 'note', 'documents', 'links', 'disposal', 'asset'],
    documents: 'below-deadlines',
  },
  // `reminder` は期限の通知が使っている名前なので、コードでは分ける
  todo: { name: 'リマインダー', fields: ['note', 'schedule'] },
} as const satisfies Record<string, KindRule>;

export type Kind = keyof typeof KINDS;

/** 知らない種類は、製品として扱う */
export const kindOf = ({ kind }: Pick<Product | NewerProduct, 'kind'>): Kind =>
  kind !== undefined && Object.hasOwn(KINDS, kind) ? (kind as Kind) : 'product';

/** この種類に、入れてよい項目か */
export const accepts = (kind: Kind, field: OptionalField): boolean =>
  (KINDS[kind].fields as readonly OptionalField[]).includes(field);
