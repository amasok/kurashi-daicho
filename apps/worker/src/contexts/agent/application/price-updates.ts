import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  fitsSheet,
  holdsPrices,
  newPriceSheet,
  type PriceSheet,
  priceUnit,
  setQuote,
  sheetCheckedAt,
  type SheetPrice,
  withSheetPrices,
  withSheets,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { type AssetUpdateRefusal, checkedPrice, isListed } from './asset-updates.ts';
import { assetProblemOr, currencyProblem, holdsAsset, inUnits, shownQuote } from './assets.ts';
import { isEditable, settledWrite } from './edit-product.ts';
import { sealNotice } from './notice.ts';
import type { AgentSession, ChosenProduct, McpDependencies } from './ports.ts';
import { openPriceSheets, roomIn, type SheetSlot, yearOf } from './price-sheets.ts';
import { HIDDEN, openAgentName, openProduct, refusesAssets, sealPriceSheet } from './records.ts';
import { openVaultKeys, type VaultKeys } from './session.ts';

// 値段だけを、まとめて 1 つの記録に書く (docs/assets.md の「値段の記録」)

export interface PriceUpdate {
  readonly id: string;
  readonly currency?: Currency | undefined;
  readonly price: number;
  readonly priceOn: string;
  readonly priceChecked?: boolean | undefined;
}

export type PriceRefusal =
  | AssetUpdateRefusal
  /** まとめる記録には入れられない。`update_assets` なら入る */
  | 'use-update-assets';

interface RefusedPrice {
  readonly id: string;
  readonly refusal: PriceRefusal;
  readonly last?: ReturnType<typeof shownQuote>;
}

interface PricesResult {
  readonly written: number;
  readonly unchanged: number;
  readonly refused: readonly RefusedPrice[];
  /** まだ書いていない ID。同じ値段で、もう一度呼んでもらう */
  readonly left: readonly string[];
}

/** 1 回に開く、資産の記録の大きさ (バイト)。CPU の枠から決めた (docs/assets.md の「値段の記録」) */
const PRICES_RECORD_BYTES = 128 * 1024;

/** ほかのエージェントと同時に書いても、読み直してやり直す回数 */
const PRICES_ATTEMPTS = 3;

/** 値段だけを、まとめて 1 つの記録に書く。1 件がだめでも、ほかは書く。送り直しても増えない */
export async function updatePrices(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  updates: readonly PriceUpdate[],
): Promise<PricesResult | { readonly refusal: PriceRefusal }> {
  if (session.assetScope === 'none') return { refusal: 'assets-hidden' };
  const { sessions, now } = dependencies;
  const at = now();
  if (!session.canWrite) return { refusal: 'view-only' };
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted };
  const keys = await openVaultKeys(session, token);
  for (let attempt = 1; attempt <= PRICES_ATTEMPTS; attempt += 1) {
    const result = await writePrices(dependencies, session, token, keys, updates, at);
    if (result !== 'conflict') return result;
  }
  return { refusal: 'busy' };
}

async function writePrices(
  { sessions, products, adder, editor }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  keys: VaultKeys,
  updates: readonly PriceUpdate[],
  at: number,
): Promise<PricesResult | 'conflict' | { readonly refusal: PriceRefusal }> {
  const opened = await openPriceSheets(products, session, keys, at, {
    ids: updates.map(({ id }) => id),
    recordBytes: PRICES_RECORD_BYTES,
  });
  if (!opened) return { refusal: await sessions.whyClosed(session, at) };
  const rows = new Map(opened.products.map((row) => [row.id, row]));
  const checked = await Promise.all(
    updates.map(async (update) => ({
      id: update.id,
      ...(await checkOne(session, keys, rows.get(update.id), opened.sheets, update, at)),
    })),
  );
  const prices = checked.flatMap(({ id, price }) => (price ? [{ id, ...price }] : []));
  const { slot, chosen, left, full } = chooseSlot(opened.slots, prices);
  /** @param elsewhere まとめる記録に入れられなかったもの */
  const resultOf = (written: number, elsewhere: readonly SheetPrice[]): PricesResult => ({
    written,
    unchanged: checked.filter(({ isUnchanged }) => isUnchanged).length,
    refused: [
      ...checked.flatMap(({ id, refusal, last }) =>
        refusal ? [{ id, refusal, ...(last && { last }) }] : [],
      ),
      ...elsewhere.map(({ id }) => ({ id, refusal: 'use-update-assets' }) as const),
    ],
    left: [...checked.flatMap((each) => (each.isLeft ? [each.id] : [])), ...left],
  });
  if (!slot) return resultOf(0, full);

  const name = await openAgentName(session, token, keys);
  const sheet = withSheetPrices(
    slot.held?.sheet ?? newPriceSheet(yearOf(dateInJapan(at)), at),
    chosen,
    { name, ...(session.isShared && { by: session.accountId }) },
    at,
  );
  if (!sheet) return resultOf(0, [...full, ...chosen]);
  const baseVersion = slot.held?.version ?? 0;
  const record = await sealPriceSheet(
    session,
    keys.current,
    { id: slot.id, version: baseVersion + 1 },
    sheet,
  );
  const writer = {
    ...session,
    notice: await sealNotice(session, keys.current, 'edit', name, sheet),
  };
  const write = { productId: slot.id, writeId: crypto.randomUUID(), record };
  const outcome = slot.held
    ? await editor.write(writer, { ...write, action: 'edit', baseVersion, fileIds: [] }, at)
    : await adder.add(writer, { ...write, compared: opened.latest }, at);
  const settled = await settledWrite(sessions, session, outcome, 'edit', at);
  if (settled === 'done') return resultOf(chosen.length, full);
  if (settled === 'conflict') return settled;
  // はじめの 1 つを作れなくても、銘柄の記録には入れられる
  return settled.refusal === 'too-many-products' ? resultOf(0, [...full, ...chosen]) : settled;
}

interface CheckedPrice {
  readonly refusal?: PriceRefusal;
  readonly last?: ReturnType<typeof shownQuote>;
  readonly isUnchanged?: true;
  /** 1 回で開ける大きさを超えたので、まだ見ていない */
  readonly isLeft?: true;
  readonly price?: Omit<SheetPrice, 'id'>;
}

/** `updateOne` と同じ守りを通す */
async function checkOne(
  session: AgentSession,
  keys: VaultKeys,
  row: ChosenProduct | undefined,
  sheets: readonly PriceSheet[],
  { id, price, priceOn, priceChecked, currency }: PriceUpdate,
  at: number,
): Promise<CheckedPrice> {
  const today = dateInJapan(at);
  if (!row || row.deleted || row.record === null) return { refusal: 'not-found' };
  if (row.record === 'too-much') return { isLeft: true };
  const product = await openProduct(session, keys, { ...row, record: row.record }, ['asset-price']);
  if (product === HIDDEN) return { refusal: 'not-found' };
  if (!product || !isEditable(product)) return { refusal: 'unreadable' };
  if (!holdsAsset(product)) return { refusal: 'not-asset' };
  if (refusesAssets(session) && !isListed(product, today)) return { refusal: 'not-found' };
  if (product.disposedOn !== undefined) return { refusal: 'disposed-asset' };
  const wrong = currencyProblem(product, currency, true);
  if (wrong) return { refusal: wrong };

  const shown = withSheets(product, [id], sheets);
  const units = inUnits(product, { price });
  if (typeof units === 'string') return { refusal: units };
  const given = { price: units.price, on: priceOn as CalendarDate, priceChecked };
  const checked = checkedPrice(shown, given, today, at);
  if (checked === 'unchanged') return { isUnchanged: true };
  if (typeof checked === 'string') {
    const isCompared = checked === 'older-price' || checked === 'price-jump';
    const last = isCompared ? shownQuote(shown, today) : undefined;
    return { refusal: checked, ...(last && { last }) };
  }
  // 値段の範囲と、値段の要らない債券は、銘柄の記録に入れるときと同じに断る。銘柄の記録は大きくならない
  const entered = assetProblemOr(setQuote(shown, { ...checked, checkedAt: at }, at));
  if (typeof entered === 'string' && entered !== 'too-large') return { refusal: entered };
  const unit = priceUnit(product.asset);
  const checkedAt = sheetCheckedAt(shown, checked.on, at);
  if (unit === undefined || checkedAt === undefined || !fitsSheet(checked.on)) {
    return { refusal: 'use-update-assets' };
  }
  return { price: { unit, quote: { ...checked, checkedAt } } };
}

/**
 * 1 回に書く記録は 1 つだけ。1 つ目の銘柄が入っているものか、空きのあるはじめのものにする
 * @returns `full` は、もう入れる所がないもの
 */
function chooseSlot(slots: readonly SheetSlot[], prices: readonly SheetPrice[]) {
  const homeOf = (id: string) => slots.find(({ held }) => held && holdsPrices(held.sheet, id));
  const open = slots.find((slot) => roomIn(slot) > 0);
  const full = open ? [] : prices.filter(({ id }) => !homeOf(id));
  const rest = prices.filter((price) => !full.includes(price));
  const [first] = rest;
  const slot = first && (homeOf(first.id) ?? open);
  let room = slot ? roomIn(slot) : 0;
  const chosen: SheetPrice[] = [];
  const left: string[] = [];
  for (const price of rest) {
    const home = homeOf(price.id);
    if (home === slot || (!home && room > 0)) {
      chosen.push(price);
      if (!home) room -= 1;
    } else {
      left.push(price.id);
    }
  }
  return { slot, chosen, left, full };
}
