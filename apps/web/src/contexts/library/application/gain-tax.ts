import {
  type GainGroup,
  gainGroupOf,
  gainsByPerson,
  type LotFigures,
  type PersonGain,
  wrappersFor,
} from '@torisetsu/domain/library';
import { typeName } from './asset-input.ts';
import type { AssetRow, LotOfAsset } from './assets.ts';
import { byEntryName } from './missing.ts';

// いま全部売ったときの利益と税の目安 (docs/assets.md の「いま売ったときの税金」)。差は `listAssets` の `figures` を
// そのまま使うので、組の差を足すと「取得額との差」と必ず同じになる

const JAPANESE = new Intl.Collator('ja');

interface GainLot extends LotOfAsset {
  readonly gain: number;
}

export interface TaxedGain {
  /** 差の合計 */
  readonly gain: number;
  /** 人ごとの税の合計 */
  readonly tax: number;
  /** `gain` から `tax` を引いたもの */
  readonly net: number;
  /** 名前の順で、持ち主なしは最後 */
  readonly people: readonly PersonGain[];
  /** 2 人以上いて、損の出ている持ち分がある。人ごとの内訳を見ないと、税の額が合わなく見える */
  readonly isOffset: boolean;
  /** 区分を選べるのに入れていないので、特定口座などと同じとみなした持ち分 */
  readonly unwrapped: readonly LotOfAsset[];
}

export interface GainTax {
  readonly taxed: TaxedGain | undefined;
  /** 差の合計。差の分かる持ち分がなければ undefined */
  readonly nisa: number | undefined;
  readonly ideco: number | undefined;
  /** 金融所得でないもの。種類ごとで、名前の順 */
  readonly others: readonly {
    readonly name: string;
    readonly type: string;
    readonly gain: number;
  }[];
  /** 税の扱いの分からないもの。差がなければ undefined */
  readonly unknown: number | undefined;
  /** 取得額か評価額が分からず、どの組にも入れていない持ち分 */
  readonly excluded: readonly LotOfAsset[];
  /** 取得額を、いまのレートで計算した持ち分が入っているか */
  readonly isEstimated: boolean;
}

const sumOf = (lots: readonly GainLot[]): number | undefined =>
  lots.length > 0 ? lots.reduce((all, { gain }) => all + gain, 0) : undefined;

function taxedOf(lots: readonly GainLot[]): TaxedGain | undefined {
  const gain = sumOf(lots);
  if (gain === undefined) return undefined;
  const people = gainsByPerson(lots.map(({ lot, gain }) => ({ holder: lot.holder, gain }))).sort(
    (a, b) =>
      Number(a.holder === undefined) - Number(b.holder === undefined) ||
      JAPANESE.compare(a.holder ?? '', b.holder ?? ''),
  );
  const tax = people.reduce((all, person) => all + person.tax, 0);
  return {
    ...{ gain, tax, net: gain - tax, people },
    isOffset: people.length > 1 && lots.some((each) => each.gain < 0),
    unwrapped: lots
      .filter(
        ({ entry, lot }) =>
          lot.wrapper === undefined && wrappersFor(entry.product.asset).length > 0,
      )
      .sort(byEntryName),
  };
}

/** @returns 差の分かる持ち分が、どの組にもなければ undefined */
export function gainTaxIn(
  rows: readonly Pick<AssetRow, 'entry' | 'lots' | 'figures' | 'estimated'>[],
): GainTax | undefined {
  const groups: Record<GainGroup, GainLot[]> = {
    ...{ taxed: [], nisa: [], ideco: [], other: [], unknown: [] },
  };
  const excluded: LotOfAsset[] = [];
  const others = new Map<string, { name: string; type: string; gain: number }>();
  for (const { entry, lots, figures } of rows) {
    const { asset } = entry.product;
    lots.forEach((lot, index) => {
      const figure: LotFigures | undefined = figures[index];
      // 現金・預金と、残高がまだの MMF には、差がない
      if (!figure || figure.isEmpty || figure.isCostless) return;
      const { value, cost } = figure;
      if (value === undefined || cost === undefined) {
        excluded.push({ entry, lot });
        return;
      }
      const gain = value - cost;
      const group = gainGroupOf(asset, lot);
      groups[group].push({ entry, lot, gain });
      if (group !== 'other' || !asset) return;
      const kind = others.get(asset.type) ?? { name: typeName(asset), type: asset.type, gain: 0 };
      kind.gain += gain;
      others.set(asset.type, kind);
    });
  }
  const found = {
    ...{ taxed: taxedOf(groups.taxed), nisa: sumOf(groups.nisa), ideco: sumOf(groups.ideco) },
    others: [...others.values()].sort((a, b) => JAPANESE.compare(a.name, b.name)),
    // 差の出ないものは、税の扱いを気にしなくてよい
    unknown: sumOf(groups.unknown) || undefined,
  };
  const hasAny =
    found.taxed !== undefined ||
    found.nisa !== undefined ||
    found.ideco !== undefined ||
    found.others.length > 0 ||
    found.unknown !== undefined;
  if (!hasAny) return undefined;
  return {
    ...found,
    excluded: excluded.sort(byEntryName),
    isEstimated: rows.some(({ estimated }) => estimated.some(({ value }) => value !== undefined)),
  };
}
