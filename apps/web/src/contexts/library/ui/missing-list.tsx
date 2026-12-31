import type { CalendarDate } from '@torisetsu/domain/library';
import { keepsBalance, oneLine } from '@torisetsu/domain/library';
import type { ReactNode } from 'react';
import type { LotOfAsset } from '../application/assets.ts';
import { canFix, type Gap } from '../application/missing.ts';
import type { ProductEntry } from '../application/state.ts';
import { wrapperText } from './asset-fields.tsx';
import { calledName, dateText } from './messages.ts';
import { fixPath, type Navigation, productPath } from './navigation.ts';
import { Icon } from './pictures.tsx';
import type { TopPaneProps } from './top-pane.tsx';

/** 並べる 1 つ。押すと `to` へ移る */
export interface MissingItem {
  readonly key: string;
  readonly entry: ProductEntry;
  readonly to: string;
  /** 持ち主や、足りないもの。額は入れない */
  readonly details: readonly string[];
}

/** 注意書きと、それがどれのことか。数は、並びの長さから出す。1 つもなければ出さない */
export function MissingList({
  title,
  unit = 'つ',
  items,
  Link,
  children,
}: {
  /** 「買値の分からない持ち分」 */
  title: string;
  unit?: string;
  items: readonly MissingItem[];
  Link: Navigation['Link'];
  /** 注意書きの文 */
  children: ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="aside">{children}</p>
      <details className="more-fields">
        <summary>
          {title} {items.length} {unit}を見る
        </summary>
        <ul className="rows">
          {items.map(({ key, entry, to, details }) => (
            <li key={key}>
              <Link to={to}>
                <div>
                  <strong>{calledName(entry.product)}</strong>
                  {details.map((detail) => (
                    <span key={detail}>{detail}</span>
                  ))}
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** 直せるかどうかを決めるもの */
export type Fixing = Pick<TopPaneProps, 'state' | 'writable'>;

/** 持ち分の並び。持ち主・口座・区分と、足りないものを添え、直せるなら、入れる所へつなぐ */
export const lotItems = (
  { state, writable }: Fixing,
  lots: readonly LotOfAsset[],
  gapOf?: (item: LotOfAsset) => Gap,
): MissingItem[] =>
  lots.map((item) => {
    const { entry, lot } = item;
    const gap = gapOf?.(item);
    const at = canFix(state, entry, writable) ? (gap ? gap.at : 'lot') : undefined;
    const place = [
      lot.holder?.trim() && oneLine(lot.holder),
      // 残高で持つものの口座の名前は、題と同じ
      !keepsBalance(entry.product.asset) && lot.account?.trim() && oneLine(lot.account),
      lot.wrapper && wrapperText(lot.wrapper),
    ].filter((text) => text);
    return {
      ...{ key: `${entry.id} ${lot.id}`, entry },
      to: at === undefined ? productPath(entry.id) : fixPath(entry.id, lot.id, at),
      details: [
        ...(place.length > 0 ? [place.join('\u3000')] : []),
        ...(gap ? [gapText(gap)] : []),
        // 開いた画面は、買い増しから始まる
        ...(at === 'adjust' ? ['「実際の数に合わせる」で直せます'] : []),
      ],
    };
  });

const onText = (on: CalendarDate | undefined, before: string): string =>
  on === undefined ? '' : `${dateText(on)}${before}`;

function gapText({ lacks, on }: Gap): string {
  switch (lacks) {
    case 'cost':
      return `${onText(on, 'の売買の')}買値がありません`;
    case 'folded-cost':
      return 'まとめた古い売買に、値段のないものがあります';
    case 'count':
      return '数を確かめられません';
    case 'price':
      return '値段がありません';
    case 'bought-on':
      return '買った日とレートがありません';
    case 'rate':
      return `${onText(on, 'の')}レートがありません`;
    case 'average-rate':
      return `${onText(on, 'に合わせた')}平均の買値に、レートがありません`;
    case 'folded-rate':
      return 'まとめた古い売買に、レートの分からないものがあります';
    case 'rate-now':
      return 'いまのドル円のレートを読めません';
    case 'paid':
      return '円で払った額がありません';
    case 'paid-moved':
      return '残高が変わったので、円で払った額を入れ直してください';
  }
}
