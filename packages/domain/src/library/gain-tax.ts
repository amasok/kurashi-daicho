import { isCrypto, isGold, isKnownWrapper } from './asset.ts';
import type { Asset, Lot } from './product.ts';
import { nameKey } from './similar.ts';

// いま売ったときの、利益にかかる税の目安 (docs/assets.md の「いま売ったときの税金」)。決まりは国税庁の
// タックスアンサー No.1463 (株式等)・No.1535 (NISA)・No.3161 (金地金) で確かめた

/**
 * - `taxed`: ほかの所得と分けて、20.315 % がかかる
 * - `nisa`: 税がかからない。損は、なかったものとみなされる
 * - `ideco`: 売っただけではかからず、受け取るときに別の決まりになる
 * - `other`: 金融所得でないもの。ほかの所得と合わせて計算するので、額が決まらない
 * - `unknown`: この版の知らない種類か区分
 */
export type GainGroup = 'taxed' | 'nisa' | 'ideco' | 'other' | 'unknown';

/** 20.315 % がかかる種類。知らない種類が黙って入らないように、入れるものを並べる */
const TAXED_TYPES: readonly string[] = ['stock-jp', 'stock-foreign', 'etf', 'fund', 'bond', 'mmf'];

/** 金と暗号資産と MMF に区分はない。「ほか」は、区分があれば、その決まりが先。区分のないものは、特定口座などと同じとみなす */
export function gainGroupOf(
  asset: Pick<Asset, 'type'> | undefined,
  { wrapper }: Pick<Lot, 'wrapper'>,
): GainGroup {
  if (isGold(asset) || isCrypto(asset)) return 'other';
  if (wrapper !== undefined && !isKnownWrapper(wrapper)) return 'unknown';
  if (wrapper?.startsWith('nisa')) return 'nisa';
  if (wrapper === 'ideco') return 'ideco';
  if (asset?.type === 'other') return 'other';
  return asset && TAXED_TYPES.includes(asset.type) ? 'taxed' : 'unknown';
}

/**
 * 所得税 15 %、その 2.1 % (復興特別所得税。2027 年からは防衛特別所得税と合わせて 2.1 %)、住民税 5 %。10 万分の 1 の単位。
 * 配当の `TAX` と値は同じでも、別の決まりで、片方だけが変わりうるので、まとめない
 */
const GAIN_TAX = 20_315n;
const WHOLE = 100_000n;

/** 利益にかかる税の目安 (円)。1 円未満は切り捨てる。損なら 0 */
const gainTaxOf = (gain: number): number =>
  gain > 0 ? Number((BigInt(gain) * GAIN_TAX) / WHOLE) : 0;

export interface PersonGain {
  /** はじめの書き方。持ち主を入れていないものは undefined */
  readonly holder: string | undefined;
  /** 損と得を差し引いた、差の合計 */
  readonly gain: number;
  readonly tax: number;
}

/** 税は人ごとにかかるので、損と得も人ごとに差し引く。持ち主のないものは、まとめて 1 人とみなす */
export function gainsByPerson(
  lots: readonly { readonly holder?: string | undefined; readonly gain: number }[],
): PersonGain[] {
  const people = new Map<string | null, { holder: string | undefined; gain: number }>();
  for (const { holder, gain } of lots) {
    const name = holder?.trim() ? holder.trim() : undefined;
    const key = name === undefined ? null : nameKey(name);
    const person = people.get(key) ?? { holder: name, gain: 0 };
    person.gain += gain;
    people.set(key, person);
  }
  return [...people.values()].map((person) => ({ ...person, tax: gainTaxOf(person.gain) }));
}
