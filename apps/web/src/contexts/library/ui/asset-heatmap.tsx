import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type AssetTotal, isCash } from '@torisetsu/domain/library';
import type { AssetGroup } from '../application/assets.ts';
import { heatmapOf, heatStep, type HeatTile } from '../application/heatmap.ts';
import { Amount } from './amount.tsx';
import { rateText } from './asset.tsx';
import { calledName } from './messages.ts';
import { type Navigation, productPath } from './navigation.ts';
import { Icon } from './pictures.tsx';

/** `.heat-map` の高さと同じ */
const HEIGHT = 430;
const UNKNOWN = '増減は不明';
/** 現金・預金だけの四角。買った額というものがない */
const STILL = '現金・預金';

const KEYS = [
  ['−25%', -0.25],
  ['−10%', -0.1],
  ['減', -0.01],
  ['0', 0],
  ['増', 0.01],
  ['+10%', 0.1],
  ['+25%', 0.25],
] as const;

const minus = (text: string): string => text.replace('-', '−');
const gainText = (rate: number | undefined): string =>
  rate === undefined ? UNKNOWN : minus(rateText(rate));
const isAllCash = (holdings: HeatTile['holdings']): boolean =>
  holdings.every(({ entry }) => isCash(entry.product.asset));
/** 一覧より細かい割合。小さい四角も比べられるように、小数 1 桁まで出す */
const partText = (share: number): string =>
  share < 0.001 ? '0.1% 未満' : `${(share * 100).toFixed(1)}%`;

const nameOf = ({ holdings, hasSiblings }: HeatTile): string => {
  const [first, ...others] = holdings;
  if (first && others.length === 0) return calledName(first.entry.product);
  return `${hasSiblings ? 'ほか ' : ''}${String(holdings.length)} 件`;
};

/** 割合の元にする、評価額の合計 */
interface Whole {
  readonly value: number;
  /** 「全体」など */
  readonly name: string;
}

/**
 * 内訳のヒートマップ。大きさが評価額、色が買った額との差の割合。
 * どちらからも額が分かるので、金額を隠している間は、呼ぶ側で出さない
 */
export function AssetHeatmap({
  groups,
  whole,
  Link,
}: {
  groups: readonly AssetGroup[];
  whole: Whole;
  Link: Navigation['Link'];
}) {
  const map = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<string>();
  useLayoutEffect(() => {
    const element = map.current;
    if (!element) return;
    const measure = () => {
      setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const { heads, tiles } = useMemo(() => heatmapOf(groups, width, HEIGHT), [groups, width]);
  const tile = tiles.find(({ id }) => id === picked);
  // 選んだ四角がなくなったら、あとで同じものが出てきても、選んだままにしない
  if (picked !== undefined && width > 0 && !tile) setPicked(undefined);
  return (
    <div className="heat">
      <p className="aside">四角の大きさは評価額の割合、色は買った額との差です。</p>
      <div ref={map} className="heat-map" role="group" aria-label="内訳のヒートマップ">
        {heads.map(({ name, box }) => (
          <span
            key={`${String(box.x)} ${String(box.y)}`}
            className="heat-head"
            // 四角の読み上げに、まとまりの名前を入れてある
            aria-hidden="true"
            style={{ left: box.x + 2, top: box.y, width: box.width - 6 }}
          >
            {name}
          </span>
        ))}
        {tiles.map((each) => (
          <Tile
            key={each.id}
            tile={each}
            isPicked={each.id === picked}
            onPick={() => {
              setPicked(each.id === picked ? undefined : each.id);
            }}
          />
        ))}
      </div>
      <div
        className="heat-key"
        role="img"
        aria-label="色の見方。増えたものは赤、減ったものは青で、1%、10%、25% を境に濃くなります。差が 1% より小さいものと、増減の分からないものと、現金・預金は灰色です。"
      >
        {KEYS.map(([text, rate]) => (
          <span key={text} className={`heat-${heatStep(rate)}`}>
            {text}
          </span>
        ))}
      </div>
      <div className="heat-pick">
        <div role="status">
          {tile ? (
            <>
              <strong>{nameOf(tile)}</strong>
              <Facts
                group={tile.group}
                total={tile.total}
                whole={whole}
                isStill={isAllCash(tile.holdings)}
              />
            </>
          ) : (
            '四角を押すと、ここに詳しい額が出ます。'
          )}
        </div>
        {tile && <Links tile={tile} whole={whole} Link={Link} />}
      </div>
    </div>
  );
}

function Tile({
  tile,
  isPicked,
  onPick,
}: {
  tile: HeatTile;
  isPicked: boolean;
  onPick: () => void;
}) {
  const { x, y, group, total } = tile;
  const rate = total.gain?.rate;
  const name = nameOf(tile);
  const isStill = isAllCash(tile.holdings);
  // となりとの間を空ける。極端に細いものは、なくならない分だけにする
  const [gapX, gapY] = [Math.min(1, tile.width / 4), Math.min(1, tile.height / 4)];
  const [width, height] = [tile.width - gapX * 2, tile.height - gapY * 2];
  const text = (
    isStill
      ? []
      : rate === undefined
        ? [UNKNOWN, '不明']
        : [gainText(rate), gainText(rate).slice(0, 1)]
  ).find((each) => height >= 18 && widthOf(each) * 13 <= width - 4);
  const size = Math.max(
    13,
    Math.min(19, Math.sqrt(width * height) / 7, (width - 4) / widthOf(text ?? '')),
  );
  const lines = Math.floor(height / (size * 1.25)) - 1;
  return (
    <button
      type="button"
      className={`heat-tile heat-${heatStep(rate)}`}
      aria-pressed={isPicked}
      onClick={onPick}
      style={{ left: x + gapX, top: y + gapY, width, height, fontSize: size }}
    >
      <span className="visually-hidden">
        {name}、{group}、<Amount value={total.value ?? 0} />、
        {isStill ? STILL : rate === undefined ? UNKNOWN : `買った額との差 ${gainText(rate)}`}
      </span>
      {width >= 50 && lines > 0 && (
        <span
          className="heat-name"
          aria-hidden="true"
          style={{ WebkitLineClamp: Math.min(3, lines) }}
        >
          {name}
        </span>
      )}
      {text !== undefined && (
        <span className="heat-rate" aria-hidden="true">
          {text}
        </span>
      )}
    </button>
  );
}

/** 文字の大きさを 1 としたときの、おおよその幅 */
const widthOf = (text: string): number =>
  Array.from(text).reduce((sum, letter) => sum + (letter > '\u2fff' ? 1 : 0.66), 0);

function Facts({
  group,
  total,
  whole,
  isStill,
}: {
  group: string;
  total: AssetTotal;
  whole: Whole;
  isStill: boolean;
}) {
  const { value = 0, gain } = total;
  const uncosted = total.uncosted + total.unrated;
  return (
    <>
      <span>
        {group}・<Amount value={value} />（{whole.name}の {partText(value / whole.value)}）
      </span>
      <br />
      <span>
        {isStill
          ? STILL
          : gain?.rate === undefined
            ? UNKNOWN
            : `買った額との差 ${gainText(gain.rate)}`}
        {gain?.rate !== undefined &&
          uncosted > 0 &&
          `（買った額かレートの分からない持ち分 ${String(uncosted)} つを除く）`}
      </span>
    </>
  );
}

function Links({
  tile: { holdings },
  whole,
  Link,
}: {
  tile: HeatTile;
  whole: Whole;
  Link: Navigation['Link'];
}) {
  const [first, ...others] = holdings;
  if (!first) return null;
  if (others.length === 0) {
    const { id, product } = first.entry;
    return (
      <Link to={productPath(id)} className="section-action">
        {calledName(product)}の画面を開く
      </Link>
    );
  }
  return (
    <ul className="rows">
      {holdings.map(({ group, entry, total }) => (
        <li key={`${entry.id} ${group}`}>
          <Link to={productPath(entry.id)}>
            <div>
              <strong>{calledName(entry.product)}</strong>
              <span>
                <Facts {...{ group, total, whole }} isStill={isCash(entry.product.asset)} />
              </span>
            </div>
            <Icon name="forward" size={20} />
          </Link>
        </li>
      ))}
    </ul>
  );
}
