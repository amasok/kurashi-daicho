import {
  careId,
  type HeldLot,
  heldLot,
  isAtPar,
  isBond,
  isCrypto,
  isDollar,
  isGold,
  oneLine,
  type Product,
  splitPriceDay,
  splitsOfLot,
  tradableFrom,
  type Trade,
  type TradeKind,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { holdingText, pricedUnitText, unitOf } from '../application/asset-input.ts';
import type { WriteProblem } from '../application/state.ts';
import {
  canEditTrade,
  previewTrade,
  type SeenTrades,
  seenTrades,
  toTrade,
  TRADE_NAMES,
  tradeFields,
  tradeName,
  type TradeFields,
  shownTradeRate,
  withShownTradeRate,
} from '../application/trade-input.ts';
import { Amount, Dollars, UnitPrice, useCountText } from './amount.tsx';
import { currencyName, quantityHelp, unitPriceHelp } from './asset-fields.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  CountField,
  DateField,
  EntryScreen,
  Radios,
  useEntryForm,
} from './fields.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';
import { RATE_MISTAKE, RateField } from './rate-field.tsx';
import { useUsdRates } from './rates.tsx';

// 売買の記録を、1 つずつ足して直す画面 (docs/assets.md の「売買の記録」)

/** 持ち分に、買い増したこと・一部を売ったこと・実際の数を入れる */
export function NewTradeScreen({ lotId, ...props }: ScreenOf & { lotId: string }) {
  const found = props.entry ? seenTrades(props.entry.product, lotId) : undefined;
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={props.entry && !found ? 'この持ち分は見つかりません' : null}
    >
      {({ key, seen, ...form }) => seen && <TradeForm key={key} {...form} seen={{ lot: seen }} />}
    </AssetScreen>
  );
}

/** 入れた売買を直すか、消す */
export function TradeScreen({ tradeId, ...props }: ScreenOf & { tradeId: string }) {
  const { product } = props.entry ?? {};
  const found = product?.trades?.find(({ id }) => id === tradeId);
  const lot = product && found && seenTrades(product, found.lotId);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={
        props.entry && !lot
          ? 'この売買の記録は見つかりません'
          : found && product && !canEditTrade(product, found)
            ? 'この記録は、ここでは直せません。精錬分割なら、分割した持ち分の画面で取り消せます'
            : null
      }
    >
      {({ key, seen, ...form }) =>
        seen && lot && <TradeForm key={key} {...form} seen={{ lot, trade: seen }} />
      }
    </AssetScreen>
  );
}

interface Seen {
  readonly lot: SeenTrades;
  /** 直すもの。足すときは、ない */
  readonly trade?: Trade;
}

function TradeForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen: { lot: from, trade: before },
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Seen>) {
  const { asset } = product;
  const { lot } = from;
  const [tradeId] = useState(() => before?.id ?? careId(crypto.randomUUID()));
  const [input, setInput] = useState<TradeFields>(() => ({
    ...tradeFields(before, today, asset),
    // 精錬分割した持ち分には、買い足せない
    ...(!before && lot.split && { kind: 'sell' as const }),
  }));
  const { kind } = input;
  const { rates } = useUsdRates(isDollar(asset));
  const trade = toTrade(
    { id: tradeId, lotId: lot.id },
    withShownTradeRate(input, before, rates, { product, lot }),
    product,
    today,
    before,
  );
  const preview =
    typeof trade === 'string' ? undefined : previewTrade(product, trade, !before, rates, today);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const hasBars = isGold(asset);
  const countName = `${COUNT_NAMES[kind]}${isBond(asset) ? '額面' : '数'}`;
  // 個人向け国債は、いつも額面と同じ額なので、値段を聞かない。入っている値段は、見せる
  const [asksPrice] = useState(() => !isAtPar(asset) || input.price !== '');
  const form = useEntryForm({
    mistakes: {
      on: `${DAY_NAMES[kind]}を、今日までの日付で入れてください。`,
      quantity: hasBars
        ? '本数を、「3」のように数字で入れてください。'
        : isBond(asset)
          ? '額面を、「1000000」のように数字で入れてください。'
          : quantityHelp(asset),
      price: `${kind === 'adjust' ? '平均の買値' : '値段'}は、${unitPriceHelp(asset).replace('入れてください', '入れるか、空にしてください')}`,
      usdRate: RATE_MISTAKE,
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (typeof trade === 'string' ? trade : null),
    save: () =>
      saveBy(async () => {
        if (typeof trade === 'string') return 'invalid';
        return finish(
          before
            ? await library.entries.editTrade(id, before, trade)
            : await library.entries.addTrade(id, from, trade),
        );
      }),
  });
  const set = (name: Exclude<keyof TradeFields, 'kind' | 'usdRate'>) => ({
    ...form.field(name),
    value: input[name],
    onChange: (entered: string) => {
      setInput((all) => ({ ...all, [name]: entered }));
    },
  });
  const unit = hasBars ? '本' : unitOf(asset);
  const kinds = (Object.keys(TRADE_NAMES) as TradeKind[]).filter(
    (each) => each !== 'buy' || !lot.split,
  );
  const now = heldLot(product, lot);
  const start = tradableFrom(lot);
  return (
    <EntryScreen
      title={before ? '売買の記録' : '売買を足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        before && (
          <Confirm
            label="この記録を消す"
            question={`この売買の記録を消しますか。いまの数と平均の買値を、計算し直します。元に戻せません。${before.from === 'plan' || before.from === 'reinvest' ? '積立や再投資でできた分は、消しても、もう一度は記録しません。' : ''}`}
            answer="消す"
            disabled={!writable}
            action={() => saveBy(async () => finish(await library.entries.removeTrade(id, before)))}
          />
        )
      }
    >
      {isMoved && <Moved />}
      <p className="current-price">
        <strong>{calledName(product)}</strong>
        <span className="aside">
          {[lot.holder && `${oneLine(lot.holder)}の分`, lot.account && oneLine(lot.account)]
            .filter(Boolean)
            .join('、')}
        </span>
        <span className="aside">
          いまは <Holding lot={now} product={product} />
        </span>
      </p>
      {before ? (
        <p>
          <strong>{tradeName(before)}</strong>
        </p>
      ) : (
        <Radios
          legend="したこと"
          value={kind}
          options={kinds.map((each) => [each, TRADE_NAMES[each]])}
          onChange={(chosen) => {
            // レートの意味が変わるので、入れ直す
            setInput((all) => ({ ...all, kind: chosen, usdRate: 'kept' }));
          }}
        />
      )}
      <DateField
        {...set('on')}
        label={DAY_NAMES[kind]}
        required
        max={before && before.on > today ? before.on : today}
        hint={
          start === undefined
            ? undefined
            : `${dateText(start)}${lot.split ? 'の精錬分割' : 'に買ったとき'}より後の分を入れます。`
        }
      />
      {splitsOfLot(product, lot).some((split) => input.on < splitPriceDay(product, split)) &&
        input.on !== '' && (
          <p className="aside">
            この日より後に、株式分割か併合があります。数と値段は、この日のもの（分割の前）を入れます。
          </p>
        )}
      {splitsOfLot(product, lot).some(
        (split) => splitPriceDay(product, split) <= input.on && input.on < split.on,
      ) && (
        <p className="aside">
          株式分割か併合の権利落ち日から後なので、数と値段は、分割の後のものを入れます。
        </p>
      )}
      <CountField
        {...set('quantity')}
        label={`${countName}${unit ? `（${unit}）` : ''}`}
        inputMode={hasBars ? 'numeric' : 'decimal'}
        required
        hint={
          kind === 'sell'
            ? `全部売ったときは、持っている${isBond(asset) ? '額面' : '数'}を入れます。`
            : undefined
        }
      />
      {asksPrice && (kind !== 'adjust' || !lot.split) && (
        <AmountField
          {...set('price')}
          label={`${PRICE_NAMES[kind]}（${pricedUnitText(asset)}、${currencyName(asset)}）`}
          inputMode="decimal"
          hint={
            kind === 'adjust'
              ? '分かれば入れます。空なら、いままでの平均を引き継ぎます。'
              : kind === 'buy'
                ? '分からなければ空にします。平均の買値が出なくなります。'
                : undefined
          }
        />
      )}
      {isDollar(asset) && (kind !== 'adjust' || input.price.trim() !== '') && (
        <RateField
          field={form.field('usdRate')}
          label={RATE_NAMES[kind]}
          day={DAY_NAMES[kind]}
          shown={shownTradeRate(input, before, rates, { product, lot })}
          isAverage={kind === 'adjust'}
          on={input.on}
          onChange={(usdRate) => {
            setInput((all) => ({ ...all, usdRate }));
          }}
        />
      )}
      {preview && (
        <p className="note trade-preview">
          {typeof preview === 'string' ? (
            problemTextFor(product)(preview)
          ) : (
            <>
              保存すると <Holding lot={preview.lot} product={product} />
              {preview.dollarGain !== undefined && (
                <>
                  。売ったときの差は <Dollars cents={preview.dollarGain} isSigned />
                </>
              )}
              {preview.gain !== undefined && (
                <>
                  {preview.dollarGain === undefined ? '。売ったときの差は ' : '、円では '}
                  <Amount value={preview.gain} isSigned />
                </>
              )}
            </>
          )}
        </p>
      )}
      <p className="aside">
        {kind === 'adjust'
          ? `${isCrypto(asset) ? '取引所やウォレット' : '証券会社'}の画面と数がずれたときに使います。これより前の売買は、記録には残りますが、計算には使いません。`
          : '目安の計算なので、手数料と税は入れません。'}
      </p>
      {!before && hasBars && !lot.split && kind === 'buy' && (
        <p className="aside">
          1 本の重さが同じバーだけを足せます。違うものは、別の持ち分にします。
        </p>
      )}
    </EntryScreen>
  );
}

const DAY_NAMES: Record<TradeKind, string> = {
  buy: '買った日',
  sell: '売った日',
  adjust: 'いつの数か',
};
const COUNT_NAMES: Record<TradeKind, string> = {
  buy: '買った',
  sell: '売った',
  adjust: '実際の',
};
const RATE_NAMES: Record<TradeKind, string> = {
  buy: '買った日のレート',
  sell: '売った日のレート',
  adjust: '平均の買値のレート',
};
const PRICE_NAMES: Record<TradeKind, string> = {
  buy: '買った値段',
  sell: '売った値段',
  adjust: '平均の買値',
};

/** 「150 株、平均の買値 1,500円」 */
function Holding({ lot, product: { asset } }: { lot: HeldLot; product: Pick<Product, 'asset'> }) {
  const countText = useCountText();
  const average = lot.quantity === 0 ? undefined : lot.average;
  return (
    <>
      <span className="whole">
        {countText(holdingText(asset, lot))}
        {average !== undefined && '、'}
      </span>
      {average !== undefined && (
        <span className="whole">
          平均の買値 <UnitPrice asset={asset} price={average} />
        </span>
      )}
    </>
  );
}
