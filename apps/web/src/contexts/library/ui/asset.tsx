import {
  type Asset,
  type AssetTotal,
  assetTotal,
  isGold,
  isKnownWrapper,
  latestQuote,
  type Lot,
  lotFigures,
  oneBarOf,
  oneLine,
  type Quote,
  quotesOf,
  totalWeight,
  WRAPPER_NAMES,
} from '@torisetsu/domain/library';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import {
  goldPurchases,
  gramsText,
  holdingText,
  priceTitle,
  splittableLots,
  typeName,
  weightText,
} from '../application/asset-input.ts';
import { isDisposed, type ProductEntry } from '../application/state.ts';
import { Amount, useAmountsHidden, useCountText } from './amount.tsx';
import type { AssetChartProps } from './asset-chart.tsx';
import { Dividends } from './dividends.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './entry-sections.tsx';
import { dateText } from './messages.ts';
import { lotPath, profilePath, quotePath, splitPath } from './navigation.ts';

const SPACE = '\u3000';

/** 種類と、株ならコード・セクター・地域、金なら純度 */
export function assetLine(asset: Asset | undefined): string {
  if (!asset) return '';
  const { code, sector, region, purity } = asset;
  return [
    typeName(asset),
    ...(isGold(asset) ? [purity && `純度 ${purity}`] : [code, sector, region]),
  ]
    .flatMap((text) => (text ? [oneLine(text)] : []))
    .join(SPACE);
}

export const profileName = (asset: Asset | undefined): string =>
  asset?.type.startsWith('stock') ? '会社のこと' : 'この資産のこと';

export const wrapperText = (wrapper: string): string =>
  isKnownWrapper(wrapper) ? WRAPPER_NAMES[wrapper] : oneLine(wrapper);

export const rateText = (rate: number): string =>
  `${(rate * 100).toLocaleString('ja-JP', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })}%`;

/** 評価額と、買った額との差の帯。どちらも、分からなければ 0 円とみなさない */
export function AssetFigures({
  total: { value, cost, gain },
  label,
  className = '',
  children,
}: {
  total: AssetTotal;
  label: string;
  className?: string;
  children?: ReactNode;
}) {
  const hidden = useAmountsHidden();
  return (
    <dl className={`totals ${className}`}>
      <div>
        <dt>{label}</dt>
        <dd>{value === undefined ? '値段がまだです' : <Amount value={value} />}</dd>
      </div>
      {gain ? (
        <div>
          <dt>買った額との差</dt>
          <dd>
            <Amount value={gain.amount} isSigned />
            {/* 割合からも、額が分かる */}
            {gain.rate !== undefined && !hidden && <span>{rateText(gain.rate)}</span>}
          </dd>
        </div>
      ) : (
        // 評価額と別の持ち分の額を並べると、大きな損に見える
        value === undefined &&
        cost !== undefined && (
          <div>
            <dt>買った額</dt>
            <dd>
              <Amount value={cost} />
            </dd>
          </div>
        )
      )}
      {children}
    </dl>
  );
}

/** 1 つの資産の評価額と差。計算に入れていない持ち分があれば、数を添える */
export function AssetTotals({ entry, today }: Pick<SectionProps, 'entry' | 'today'>) {
  const { product } = entry;
  const { lots = [] } = product;
  if (lots.length === 0 || isDisposed(entry)) return null;
  const price = latestQuote(product, today)?.price;
  const total = assetTotal(lots.map((lot) => lotFigures(product, lot, price)));
  const { value, cost, gain, unvalued, uncosted } = total;
  return (
    <>
      <AssetFigures total={total} label="いまの評価額" className="asset-totals" />
      {value === undefined ? (
        <p className="aside">{priceTitle(product.asset)}を入れると、評価額が出ます。</p>
      ) : (
        unvalued > 0 && (
          <p className="aside">
            数を確かめられない持ち分が {unvalued} つあり、評価額に入れていません。
          </p>
        )
      )}
      {uncosted > 0 && cost !== undefined && (
        <p className="aside">
          買値のない持ち分が {uncosted} つあり、{gain ? '差' : '買った額'}に入れていません。
        </p>
      )}
    </>
  );
}

/** 持ち分と、配当と、金を手に入れた流れと、値段と、会社のこと */
export function AssetSections(props: SectionProps) {
  const hasBars = isGold(props.entry.product.asset);
  return (
    <>
      <Lots {...props} />
      <Dividends {...props} />
      {hasBars && <GoldHistory {...props} />}
      <Quotes {...props} />
      <Profile {...props} />
    </>
  );
}

export const canChange = ({ entry, disabled }: Pick<SectionProps, 'entry' | 'disabled'>): boolean =>
  !disabled && !isDisposed(entry);

/** 見出しと、読み上げで使う名前 */
const lotName = ({ holder }: Lot): string =>
  holder === undefined ? '持ち分' : `${oneLine(holder)}の分`;

function Lots(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const { asset, lots = [] } = product;
  const canEdit = canChange(props);
  const title = isGold(asset) ? '持っている分' : '持ち分';
  const hidden = useAmountsHidden();
  // 手放したものは、いまの値段で計算しない
  const price = isDisposed(entry) ? undefined : latestQuote(product, today)?.price;
  if (lots.length === 0 && !canEdit) return null;
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link to={lotPath(entry.id)} className="section-action">
            持ち分を足す
          </navigation.Link>
        )}
      </SectionHead>
      {lots.map((lot, index) => {
        const card = { entry, lot, price };
        const { account } = lot;
        return (
          <div key={lot.id} className="payment asset-lot">
            {isGold(asset) ? <GoldCard {...card} /> : <LotCard {...card} />}
            {canEdit && (
              <navigation.Link
                to={lotPath(entry.id, lot.id)}
                className="section-action"
                aria-label={`${lotName(lot)}（${[account && oneLine(account), hidden ? `${String(index + 1)} つ目` : holdingText(asset, lot)].filter(Boolean).join('、')}）を直す`}
              >
                直す
              </navigation.Link>
            )}
          </div>
        );
      })}
      {lots.length === 0 && (
        <p className="aside">だれが・どこで・いくつ持っているかを、いくつでも入れられます。</p>
      )}
    </section>
  );
}

interface CardProps {
  readonly entry: ProductEntry;
  readonly lot: Lot;
  readonly price: number | undefined;
}

function LotCard({ entry: { product }, lot, price }: CardProps) {
  const { asset } = product;
  const countText = useCountText();
  const { value, cost } = lotFigures(product, lot, price);
  const { account, wrapper, boughtOn } = lot;
  const place = [account && oneLine(account), wrapper && wrapperText(wrapper)]
    .filter(Boolean)
    .join(SPACE);
  const gain = value !== undefined && cost !== undefined ? value - cost : undefined;
  return (
    <>
      <div className="deadline-head">
        <h3>{lotName(lot)}</h3>
        {value !== undefined && (
          <strong className="asset-value">
            <Amount value={value} />
          </strong>
        )}
      </div>
      {(place !== '' || gain !== undefined) && (
        <p className="asset-line">
          <span>{place}</span>
          {gain !== undefined && (
            <span className="whole">
              <span className="visually-hidden">買った額との差 </span>
              <Amount value={gain} isSigned />
            </span>
          )}
        </p>
      )}
      <p className="aside">
        <span className="whole">{countText(holdingText(asset, lot))}</span>
        {lot.cost !== undefined && (
          <>
            {SPACE}
            <span className="whole">
              買値 <Amount value={lot.cost} />
            </span>
          </>
        )}
        {boughtOn !== undefined && (
          <>
            {SPACE}
            <span className="whole">{dateText(boughtOn)}に買った</span>
          </>
        )}
      </p>
    </>
  );
}

function GoldCard({ entry: { product }, lot, price }: CardProps) {
  const { asset } = product;
  const { holder, account, quantity, weight, split } = lot;
  const one = lotFigures(product, oneBarOf(lot), price);
  const countText = useCountText();
  const each = quantity > 1 ? '1 本の' : '';
  return (
    <>
      <div className="deadline-head">
        <h3>{countText(holdingText(asset, lot))}</h3>
        {weight !== undefined && quantity > 1 && Number.isInteger(quantity) && (
          <strong>合わせて {countText(gramsText(totalWeight(weight, quantity)))}</strong>
        )}
      </div>
      {(holder ?? account) !== undefined && (
        <p className="asset-line">
          <span>
            {[
              holder !== undefined && `${oneLine(holder)}のもの`,
              account !== undefined && `保管場所：${oneLine(account)}`,
            ]
              .filter(Boolean)
              .join(SPACE)}
          </span>
        </p>
      )}
      {split && <p className="aside">精錬分割で受け取ったもの</p>}
      {(one.value ?? one.cost) !== undefined && (
        <dl className="figures">
          {one.value !== undefined && (
            <div>
              <dt>{each}評価額</dt>
              <dd>
                <strong>
                  <Amount value={one.value} />
                </strong>
              </dd>
            </div>
          )}
          {one.cost !== undefined && (
            <div>
              <dt>
                {each}買った額{split && '（分割前の買値から）'}
              </dt>
              <dd>
                <strong>
                  <Amount value={one.cost} />
                </strong>
              </dd>
            </div>
          )}
        </dl>
      )}
    </>
  );
}

/** 金を、いつ・どこで買い、いつ精錬分割したか */
function GoldHistory(props: SectionProps) {
  const { entry, navigation } = props;
  const { product } = entry;
  const { asset, lots = [] } = product;
  const canEdit = canChange(props);
  const hidden = useAmountsHidden();
  const countText = useCountText();
  const purchases = goldPurchases(lots);
  const splits = lots
    .flatMap((lot) => (lot.split ? [{ lot, split: lot.split }] : []))
    .sort((a, b) => a.split.on.localeCompare(b.split.on));
  const canSplit = canEdit && splittableLots(product).length > 0;
  if (purchases.length === 0 && splits.length === 0 && !canSplit) return null;
  const to = (id: string) => (canEdit ? lotPath(entry.id, id) : null);
  return (
    <section className="section" aria-label="手に入れた流れ">
      <SectionHead title="手に入れた流れ">
        {canSplit && (
          <navigation.Link to={splitPath(entry.id)} className="section-action">
            精錬分割を足す
          </navigation.Link>
        )}
      </SectionHead>
      <ul className="rows">
        {purchases.map(({ lotId, lot }) => {
          const { cost } = lotFigures(product, lot, undefined);
          return (
            <HistoryRow
              key={`bought ${lotId}`}
              to={to(lotId)}
              Link={navigation.Link}
              title={
                hidden
                  ? '金を買った'
                  : `${lot.weight === undefined ? '金' : weightText(lot.weight)} を ${String(lot.quantity)} 本買った`
              }
              details={[
                ...(lot.boughtOn === undefined ? [] : [dateText(lot.boughtOn)]),
                ...(lot.shop === undefined ? [] : [oneLine(lot.shop)]),
                ...(lot.cost === undefined
                  ? []
                  : [
                      <>
                        1 g <Amount value={lot.cost} />
                      </>,
                    ]),
              ]}
              amount={cost !== undefined && <Amount value={cost} />}
            />
          );
        })}
        {splits.map(({ lot, split }) => {
          const { weight, quantity } = lot;
          const { into = quantity, fee, shop } = split;
          return (
            <HistoryRow
              key={`split ${lot.id}`}
              to={to(lot.id)}
              Link={navigation.Link}
              title={
                hidden
                  ? '精錬分割'
                  : `${holdingText(asset, { ...(weight !== undefined && { weight }), quantity: into })}に分割`
              }
              details={[
                dateText(split.on),
                ...(shop === undefined ? [] : [oneLine(shop)]),
                ...(weight === undefined
                  ? []
                  : [
                      `${countText(gramsText(totalWeight(split.weight, split.quantity)))} → ${countText(gramsText(totalWeight(weight, into)))}`,
                    ]),
              ]}
              amount={
                fee !== undefined && (
                  <>
                    手数料 <Amount value={fee} />
                  </>
                )
              }
            />
          );
        })}
      </ul>
      {splits.length > 0 && (
        <p className="aside">
          買った日と買値は、分割前のものを引き継ぎます。手数料は買った額に入れず、別に残します。
        </p>
      )}
    </section>
  );
}

function Quotes(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const { asset, quotes = [] } = product;
  const canEdit = canChange(props);
  const latest = latestQuote(product, today);
  if (quotes.length === 0 && !canEdit) return null;
  const title = priceTitle(asset);
  const records = [...quotes].sort((a, b) => b.on.localeCompare(a.on));
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link to={quotePath(entry.id)} className="section-action">
            値段を入れる
          </navigation.Link>
        )}
      </SectionHead>
      {latest ? (
        <p className="asset-price">
          <strong>
            <Amount value={latest.price} />
          </strong>
          <span>
            {isGold(asset) && '買取価格、'}
            {dateText(latest.on)}
          </span>
        </p>
      ) : (
        <p className="aside">値段は、まだありません。</p>
      )}
      <Chart title={title} quotes={quotesOf(product, today)} />
      {isGold(asset) && (
        <p className="aside">売るときの値段で計算します。店で買うときの値段とは違います。</p>
      )}
      {records.length > 0 && (
        <details className="more-fields">
          <summary>値段の記録 {records.length} 件を見る</summary>
          <ul className="rows">
            {records.map((quote) => (
              <HistoryRow
                key={quote.on}
                to={canEdit ? quotePath(entry.id, quote.on) : null}
                Link={navigation.Link}
                title={dateText(quote.on)}
                amount={<Amount value={quote.price} />}
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** 1 度読めたら、覚えておく */
let loaded: ComponentType<AssetChartProps> | null = null;

/** 値段の折れ線。使うときに読み込む。読めなくても、同じ値段が下の記録で見られる。隠している間は、形からも額が分かるので出さない */
function Chart({ title, quotes }: { title: string; quotes: readonly Quote[] }) {
  const hidden = useAmountsHidden();
  const [Loaded, setLoaded] = useState(() => loaded);
  const isShown = quotes.length > 1 && !hidden;
  useEffect(() => {
    if (Loaded || !isShown) return;
    let isWaiting = true;
    import('./asset-chart.tsx').then(
      ({ AssetChart }) => {
        loaded = AssetChart;
        if (isWaiting) setLoaded(() => AssetChart);
      },
      () => undefined,
    );
    return () => {
      isWaiting = false;
    };
  }, [Loaded, isShown]);
  return Loaded && isShown ? <Loaded title={title} quotes={quotes} /> : null;
}

function Profile(props: SectionProps) {
  const { entry, navigation } = props;
  const { asset } = entry.product;
  const canEdit = canChange(props) && asset !== undefined;
  const profile = asset?.profile;
  if (!profile && (!canEdit || isGold(asset))) return null;
  const title = profileName(asset);
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title}>
        {canEdit && (
          <navigation.Link
            to={profilePath(entry.id)}
            className="section-action"
            aria-label={`${title}を${profile ? '直す' : '書く'}`}
          >
            {profile ? '直す' : '書く'}
          </navigation.Link>
        )}
      </SectionHead>
      {profile ? (
        <>
          <p className="note written">{profile.text}</p>
          <p className="aside">{dateText(profile.on)}に書いたもの。</p>
        </>
      ) : (
        <p className="aside">何をしているか、次の決算はいつかなどを残せます。</p>
      )}
    </section>
  );
}
