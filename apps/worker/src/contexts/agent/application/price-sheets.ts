import {
  type CalendarDate,
  countPrices,
  dateInJapan,
  PRICE_SHEET_ASSETS,
  PRICE_SHEET_PARTS,
  type PriceSheet,
  withSheets,
} from '@torisetsu/domain/library';
import { holdsAsset } from './assets.ts';
import type { AgentSession, ChosenProduct, CountedSession, ToolDependencies } from './ports.ts';
import { type AnyProduct, openPriceSheet } from './records.ts';
import type { VaultKeys } from './session.ts';

// 値段の記録を読む (docs/assets.md の「値段の記録」)

/** 値段の記録を書ける場所 */
export interface SheetSlot {
  readonly id: string;
  /** まだなければ undefined */
  readonly held?: { readonly version: number; readonly sheet: PriceSheet };
}

interface OpenedSheets {
  /** 今年の分。使えなくなった ID は入らない */
  readonly slots: readonly SheetSlot[];
  /** 今年と前の年の分 */
  readonly sheets: readonly PriceSheet[];
  readonly products: readonly ChosenProduct[];
  /** 同じ時点の保管庫の、最後の変更の番号 */
  readonly latest: number;
}

export const yearOf = (today: CalendarDate): number => Number(today.slice(0, 4));

/**
 * 今年と前の年の、値段の記録を開く。資産を見せないトークンでは呼ばない
 * @param chosen 一緒に読む製品
 * @returns トークンがもう使えなければ undefined
 */
export async function openPriceSheets(
  reader: ToolDependencies['products'],
  session: CountedSession,
  keys: VaultKeys,
  at: number,
  chosen: { readonly ids: readonly string[]; readonly recordBytes?: number } = { ids: [] },
): Promise<OpenedSheets | undefined> {
  const year = yearOf(dateInJapan(at));
  const places = [year, year - 1].flatMap((each) =>
    Array.from({ length: PRICE_SHEET_PARTS }, (_, part) => ({ year: each, part })),
  );
  const ids = await keys.priceSheetIds(places);
  const found = await reader.choose(session, [{ ids: ids.flat() }, chosen], at);
  if (!found) return undefined;
  const [rows = [], products = []] = found.lists;
  const stored = new Map(rows.map((row) => [row.id, row]));
  const slots = await Promise.all(ids.map((each) => slotOf(session, keys, each, stored)));
  return {
    slots: slots.slice(0, PRICE_SHEET_PARTS).filter((slot) => slot !== undefined),
    sheets: slots.flatMap((slot) => slot?.held?.sheet ?? []),
    products,
    latest: found.latest,
  };
}

/**
 * 鍵を入れ替える前に作ったものがあれば、それを使い続ける。新しく作るのは、いまの鍵の ID だけ
 * @returns 読めないか、もう使えない ID なら undefined
 */
async function slotOf(
  session: AgentSession,
  keys: VaultKeys,
  ids: readonly string[],
  stored: ReadonlyMap<string, ChosenProduct>,
): Promise<SheetSlot | undefined> {
  const row = ids
    .map((id) => stored.get(id))
    .find((each) => each !== undefined && each.record !== null && !each.deleted);
  if (row?.record != null) {
    const sheet = await openPriceSheet(session, keys, { ...row, record: row.record });
    return sheet && { id: row.id, held: { version: row.version, sheet } };
  }
  const [id] = ids;
  return id === undefined || stored.has(id) ? undefined : { id };
}

/** まだ入れられる銘柄の数 */
export const roomIn = ({ held }: SheetSlot): number =>
  PRICE_SHEET_ASSETS - (held ? countPrices(held.sheet) : 0);

/** 見せるために、値段の記録を合わせる。返したものは書かない */
export type ShowPrices = <T extends AnyProduct>(id: string, product: T) => T;

/** 資産があるときだけ、値段の記録を読む */
export async function priceShower(
  reader: ToolDependencies['products'],
  session: CountedSession,
  keys: VaultKeys,
  products: readonly (AnyProduct | undefined)[],
  at: number,
): Promise<ShowPrices> {
  const isNeeded =
    session.assetScope !== 'none' && products.some((product) => product && holdsAsset(product));
  // 途中で使えなくなったことは、次に読むか書く文が断る
  const opened = isNeeded ? await openPriceSheets(reader, session, keys, at) : undefined;
  const sheets = opened?.sheets ?? [];
  return (id, product) => withSheets(product, [id], sheets);
}
