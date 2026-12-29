import { type CalendarDate, oneLine } from '@torisetsu/domain/library';
import { useMemo } from 'react';
import { typeName } from '../application/asset-input.ts';
import {
  ASSET_WAYS,
  type AssetGroup,
  type AssetRow,
  type AssetWay,
  groupAssets,
  heldText,
  holderChoice,
  listAssets,
  staleAssets,
} from '../application/assets.ts';
import type { Holder } from '../application/ports.ts';
import { shownVaultOf } from '../application/state.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { AssetFigures, rateText } from './asset.tsx';
import { HolderFilter, holderName } from './filters.tsx';
import { calledName, dateText } from './messages.ts';
import { NEW_ASSET_PATH, productPath, STALE_ASSETS_PATH } from './navigation.ts';
import { Icon } from './pictures.tsx';
import { useNow } from './reminders.tsx';
import type { TopPaneProps } from './top-pane.tsx';

const SPACE = '\u3000';

const NOTES: Partial<Record<AssetWay, string>> = {
  account: '金は、証券口座の代わりに保管場所で分けます。',
  sector: '投資信託と ETF の中身までは分けません。',
};

/** 「お金」の「資産」。選んだ保管庫と、選んだ人の持ち分だけで計算する */
export function AssetMoney({
  pane,
  today,
  way,
  onWay,
}: {
  pane: TopPaneProps;
  today: CalendarDate;
  /** 内訳の分け方 */
  way: AssetWay;
  onWay: (way: AssetWay) => void;
}) {
  const { library, state, navigation, writable } = pane;
  const { entries, vaults, holders, complete } = state;
  const hidden = useAmountsHidden();
  const now = useNow();
  const vaultId = shownVaultOf(state)?.id;
  const { options, chosen } = useMemo(() => holderChoice({ entries, holders }), [entries, holders]);
  const list = useMemo(
    () =>
      listAssets(
        entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId),
        chosen,
        today,
        hidden,
      ),
    [entries, vaultId, chosen, today, hidden],
  );
  const stale = useMemo(
    () => staleAssets({ entries, vaults }, today, now).length,
    [entries, vaults, today, now],
  );
  const { rows, total, oldest } = list;
  const hasLots = rows.some(({ lots }) => lots.length > 0);
  return (
    <>
      {/* 受け取り終わるまでは、いる人がまだ分からない */}
      {complete && (
        <HolderFilter
          options={options}
          chosen={chosen}
          onChoose={(holders) => {
            library.prefer({ holders });
          }}
        />
      )}
      {/* 途中の額を、合計として見せない */}
      {complete && hasLots && <AssetFigures total={total} label={totalLabel(options, chosen)} />}
      <div className="list">
        {complete && hasLots && (
          <div className="stack-tight">
            {oldest !== undefined && <p className="aside">いちばん古い値段は {dateText(oldest)}</p>}
            {total.unvalued > 0 && (
              <p className="aside">
                値段か数の分からない持ち分が {total.unvalued} つあり、評価額に入れていません。
              </p>
            )}
            {total.uncosted > 0 && (
              <p className="aside">
                買値の分からない持ち分が {total.uncosted} つあり、
                {total.value === undefined ? '買った額' : '差'}に入れていません。
              </p>
            )}
          </div>
        )}
        {complete && hasLots && (
          <section className="stack-groups" aria-label="内訳">
            <h2>内訳</h2>
            <div className="orders" role="group" aria-label="内訳の分け方">
              {(Object.keys(ASSET_WAYS) as AssetWay[]).map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={each === way}
                  onClick={() => {
                    onWay(each);
                  }}
                >
                  {ASSET_WAYS[each]}
                </button>
              ))}
            </div>
            <ul className="asset-groups">
              {groupAssets(list, way, options, hidden).map((group) => (
                <Group key={group.name} group={group} />
              ))}
            </ul>
            {NOTES[way] && <p className="aside">{NOTES[way]}</p>}
          </section>
        )}
        {stale > 0 && (
          <ul className="rows">
            <li>
              <navigation.Link to={STALE_ASSETS_PATH}>
                <div>
                  <strong>値段の更新が要るもの {stale} 件</strong>
                  <span>確かめてから 1 日以上たったものと、まだ値段のないもの</span>
                </div>
                <Icon name="forward" size={20} />
              </navigation.Link>
            </li>
          </ul>
        )}
        <section aria-label="持っているもの">
          <h2>持っているもの</h2>
          {rows.length > 0 ? (
            <ul className="items">
              {rows.map((row) => (
                <Row key={row.entry.id} row={row} pane={pane} />
              ))}
            </ul>
          ) : (
            complete && (
              <p className="aside">
                {chosen.length > 0
                  ? '選んだ人の分は、ここにはありません。'
                  : 'この保管庫には、資産がありません。'}
              </p>
            )
          )}
        </section>
        <button
          type="button"
          className="button button-main"
          aria-disabled={!writable}
          onClick={() => {
            if (writable) navigation.goTo(NEW_ASSET_PATH);
          }}
        >
          <Icon name="add" />
          資産を足す
        </button>
      </div>
    </>
  );
}

function totalLabel(options: readonly Holder[], chosen: readonly Holder[]): string {
  if (options.length === 0) return 'いまの評価額';
  return `${chosen.length === 0 ? 'みんな' : chosen.map(holderName).join('と')}の評価額`;
}

function Group({ group: { name, value, share, unvalued } }: { group: AssetGroup }) {
  const hidden = useAmountsHidden();
  return (
    <li>
      <div className="breakdown-row">
        <strong>{name}</strong>{' '}
        <span className="whole">
          <strong>{value === undefined ? '値段がまだです' : <Amount value={value} />}</strong>
          {/* 割合と棒からも、額が分かる */}
          {value !== undefined && !hidden && <span className="share">{shareText(share)}</span>}
        </span>
      </div>
      {value !== undefined && !hidden && (
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${String(share * 100)}%` }} />
        </span>
      )}
      {value !== undefined && unvalued > 0 && (
        <p className="aside">ほかに、評価額の分からない持ち分が {unvalued} つ</p>
      )}
    </li>
  );
}

/** 少しでもあるものを「0%」としない */
const shareText = (share: number): string =>
  share > 0 && share < 0.01 ? '1% 未満' : `${String(Math.round(share * 100))}%`;

function Row({
  row: { entry, lots, total },
  pane: { navigation, selected },
}: {
  row: AssetRow;
  pane: TopPaneProps;
}) {
  const hidden = useAmountsHidden();
  const { asset } = entry.product;
  const [only, ...others] = lots;
  const { value, gain } = total;
  const place =
    only && [only.holder, only.account].flatMap((text) => (text ? [oneLine(text)] : []));
  return (
    <li>
      <navigation.Link
        to={productPath(entry.id)}
        aria-current={entry.id === selected ? 'page' : undefined}
      >
        <span className="item-text">
          <strong>{calledName(entry.product)}</strong>
          <span>{[typeName(asset), ...(only ? [heldText(asset, lots)] : [])].join(SPACE)}</span>
          {!place ? (
            <span>持ち分がまだです</span>
          ) : others.length > 0 ? (
            <span>{lots.length} つの持ち分</span>
          ) : (
            place.length > 0 && <span>{place.join(SPACE)}</span>
          )}
        </span>
        {only && (
          <span className="asset-amount">
            <strong>{value === undefined ? '値段がまだです' : <Amount value={value} />}</strong>
            {gain?.rate !== undefined && !hidden && (
              <span>
                <span className="visually-hidden">買った額との差 </span>
                {rateText(gain.rate)}
              </span>
            )}
          </span>
        )}
        <Icon name="forward" size={20} />
      </navigation.Link>
    </li>
  );
}
