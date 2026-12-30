import type { CalendarDate } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { useMemo } from 'react';
import type { AssetList } from '../application/assets.ts';
import {
  canFix,
  costGapOf,
  missingLots,
  oldestAssets,
  rateGapOf,
  valueGapOf,
} from '../application/missing.ts';
import { dateText } from './messages.ts';
import { type Fixing, lotItems, MissingList } from './missing-list.tsx';
import { type Navigation, productPath, quotePath } from './navigation.ts';

/** 「お金」の資産の合計に添える、入れていないものと、目安のもの。`list` と同じ、しぼった分だけ */
export function AssetMissing({
  list,
  rates,
  today,
  Link,
  ...fixing
}: Fixing & {
  list: AssetList;
  rates: readonly UsdRate[];
  today: CalendarDate;
  Link: Navigation['Link'];
}) {
  const { rows, total, oldest } = list;
  const { unvalued, uncosted, unrated, estimated } = useMemo(
    () => missingLots(rows, total),
    [rows, total],
  );
  const figure = total.value === undefined ? '買った額' : '差';
  const rateGap = (item: Parameters<typeof rateGapOf>[0]) => rateGapOf(item, rates, today);
  return (
    <>
      {oldest !== undefined && (
        <MissingList
          title="いちばん古い値段の銘柄"
          items={oldestAssets(list).map(({ entry, quote }) => ({
            ...{ key: entry.id, entry, details: [`${dateText(quote.on)}の値段`] },
            to: canFix(fixing.state, entry, fixing.writable)
              ? quotePath(entry.id)
              : productPath(entry.id),
          }))}
          Link={Link}
        >
          いちばん古い値段は {dateText(oldest)}
        </MissingList>
      )}
      <MissingList
        title="値段か数の分からない持ち分"
        items={lotItems(fixing, unvalued, (item) => valueGapOf(item, today))}
        Link={Link}
      >
        値段か数の分からない持ち分が {unvalued.length} つあり、評価額に入れていません。
      </MissingList>
      <MissingList
        title="買値の分からない持ち分"
        items={lotItems(fixing, uncosted, costGapOf)}
        Link={Link}
      >
        買値の分からない持ち分が {uncosted.length} つあり、{figure}に入れていません。
      </MissingList>
      <MissingList
        title="レートの分からない持ち分"
        items={lotItems(fixing, unrated, rateGap)}
        Link={Link}
      >
        買った日のレートが分からない持ち分が {unrated.length} つあり、{figure}に入れていません。
      </MissingList>
      <MissingList
        title="いまのレートで計算した持ち分"
        items={lotItems(fixing, estimated, rateGap)}
        Link={Link}
      >
        買った日のレートが分からない持ち分が {estimated.length} つあり、{figure}
        は、いまのレートで計算した目安です。
      </MissingList>
    </>
  );
}
