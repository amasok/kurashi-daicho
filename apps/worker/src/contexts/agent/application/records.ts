import { type AgentToken, decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import {
  accepts,
  canBeTargetOf,
  type ContractTarget,
  fittedRecord,
  isPersonTarget,
  keepsBalance,
  isKeptPriced,
  isKnownFormat,
  isPriceSheet,
  type Kind,
  kindOf,
  KINDS,
  type AgentMark,
  MAX_LIVE_RECORD_BYTES,
  MAX_TARGETS,
  type NewerProduct,
  oneLine,
  parseProduct,
  pastDates,
  type PriceSheet,
  type Product,
  readPriceSheet,
  type CalendarDate,
  withDueSplits,
} from '@torisetsu/domain/library';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AgentSession, CountedCall, SealedProduct } from './ports.ts';
import { openRecordKey, type VaultKeys } from './session.ts';

// 製品とトークンの名前の暗号文を、開くか作る。平文のバイト列は、使い終わったら 0 で埋める

/** 記録。ナンバーと車台番号と、見せない人の対象は、`openProduct` で外してある (docs/care.md・docs/contract-targets.md) */
export type AnyProduct = Product | NewerProduct;

interface Held {
  readonly vehicleNumbers: Product['vehicleNumbers'];
  /** 人の対象を外したときだけ、外す前の並び */
  readonly targets?: readonly ContractTarget[];
}
/**
 * 外したもの。道具に渡した記録ごとに覚えておき、書くときに戻す。道具は、外したものがあることも知らない。
 * 記録が使い終わられると、一緒に消える
 */
const heldParts = new WeakMap<object, Held>();

function withoutHeld(product: AnyProduct, showsPeople: boolean): AnyProduct {
  const { vehicleNumbers, ...rest } = product;
  const { targets, ...others } = rest;
  const left = showsPeople ? targets : targets?.filter((target) => !isPersonTarget(target));
  const hides = targets !== undefined && left?.length !== targets.length;
  const shown = hides ? { ...others, ...(left?.length && { targets: left }) } : rest;
  heldParts.set(shown, { vehicleNumbers, ...(hides && { targets }) });
  return shown;
}

/** 外した人の対象を、元の所に戻した並び */
function withHeldTargets(
  { targets: all }: Partial<Held>,
  shown: readonly ContractTarget[] | undefined,
): readonly ContractTarget[] | undefined {
  if (!all) return shown;
  const left = new Map(shown?.map((target) => [target.id, target]));
  const known = new Set(all.map(({ id }) => id));
  return [
    ...all.flatMap((target) => (isPersonTarget(target) ? target : (left.get(target.id) ?? []))),
    ...(shown ?? []).filter(({ id }) => !known.has(id)),
  ];
}

/** 足すと、見せていない分と合わせて、対象の上限を超えるか。見せている分だけで超えるかは、`changeTargets` が見る */
export function overflowsHeld(opened: Product, { targets = [] }: Product): boolean {
  const all = heldParts.get(opened)?.targets ?? [];
  const isMore = targets.length > (opened.targets?.length ?? 0);
  return isMore && all.filter(isPersonTarget).length + targets.length > MAX_TARGETS;
}

/**
 * 車なら、番号がなくても空けておく大きさ (バイト)。番号のあるときだけ早く断ると、入る大きさを試して、
 * 番号があることと、その長さが分かる。どちらも上限の 40 文字で 283 バイト
 */
const NUMBERS_RESERVE = 300;
/** 契約なら、人を見せていないときに、同じわけで空けておく大きさ。人の対象は 1 つ 62 バイト */
const PEOPLE_RESERVE = 62 * MAX_TARGETS + 20;
/** 隠した分も入れた、暗号文の上限。端末が書ける大きさ (`packages/contract` の `MAX_RECORD_BYTES`) と同じ */
const MAX_SEALED_BYTES = 32 * 1024;

/** 名前を開けないトークンの、代わりの名前 */
const UNKNOWN_AGENT = 'AI のエージェント';

/**
 * 道具に見せない記録。ないものとして扱う。種類が「人」のものは、保管庫で許すまで (docs/stage-5.md)、
 * 資産とリマインダーは、それを扱う道具のほかのすべてで (docs/assets.md・docs/stage-8.md)。
 * 資産は、それを扱う道具でも、持ち主がトークンに許した範囲だけ (docs/stage-4.md の「資産を見せる範囲」)
 */
export const HIDDEN = 'hidden';

/** 決めた道具だけに見せる種類。道具が、見せると言ったときだけ開く */
export type LimitedKind = 'asset' | 'todo';
/** `asset-price` は、値段の更新のために `openPriced` だけが使う */
type Shown = LimitedKind | 'asset-price';

/** 資産の道具を、持ち主が許していない。登録したものは見ずに、トークンの範囲だけで決める */
export type AssetsRefusal = 'assets-hidden' | 'assets-prices-only';

/** すべてを見せる範囲でだけ使える、資産の道具と引数を断る理由。使えれば undefined */
export const refusesAssets = ({
  assetScope,
}: Pick<AgentSession, 'assetScope'>): AssetsRefusal | undefined =>
  assetScope === 'all'
    ? undefined
    : assetScope === 'prices'
      ? 'assets-prices-only'
      : 'assets-hidden';

/**
 * 暗号文を開く。どの道具も、ここを通る。ナンバーと車台番号と、見せない人の対象は、ここで外す。株式分割は、その日が来ていれば、ここで当てる
 * @param today 株式分割を当てる日。資産を扱わない道具だけ、undefined でよい
 * @param shows いつもは見せない種類のうち、見せてよいもの
 * @returns 開けない・形が合わない・新しすぎて読めない、はどれも undefined。資産をすべては見せないトークンでは、
 * 資産でないと分かるものだけ。種類が分からないものは、資産かもしれないので `HIDDEN`
 */
export const openProduct = (
  session: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
  today: CalendarDate | undefined,
  shows: readonly LimitedKind[] = [],
): Promise<AnyProduct | typeof HIDDEN | undefined> => open(session, keys, sealed, today, shows);

async function open(
  { vaultId, showsPeople, assetScope }: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
  today: CalendarDate | undefined,
  shows: readonly Shown[],
): Promise<AnyProduct | typeof HIDDEN | undefined> {
  const json = await openText(vaultId, keys, sealed);
  if (json === undefined) return assetScope === 'all' ? undefined : HIDDEN;
  const parsed = parseProduct(json);
  const readable = parsed.status === 'invalid' ? undefined : parsed.product;
  // 新しい版が書いた資産は、数の単位 (通貨など) が分からない。円とみなして渡さない
  const product = parsed.status === 'newer' && readable?.kind === 'asset' ? undefined : readable;
  const isHidden = (kind: Kind | undefined) => {
    switch (kind) {
      case 'person':
        return !showsPeople;
      case 'todo':
        return !shows.includes('todo');
      case 'asset':
        if (assetScope === 'all')
          return !(shows.includes('asset') || shows.includes('asset-price'));
        // 中身を読めない資産は、値段の更新の相手かどうかも分からない。現金・預金と MMF には値段がないので、あるとも伝えない
        return !(
          assetScope === 'prices' &&
          shows.includes('asset-price') &&
          product &&
          !keepsBalance(product.asset)
        );
      case undefined:
        return assetScope !== 'all';
      default:
        return false;
    }
  };
  // 値段の記録は、製品としては、どの範囲でも見せない
  if (readable ? isPriceSheet(readable) : isPriceSheet(jsonOf(json))) return HIDDEN;
  // 読めないものの数にも入れない
  if (isHidden(readable ? knownKind(readable) : kindIn(json))) return HIDDEN;
  return product && withoutHeld(today ? withDueSplits(product, today) : product, showsPeople);
}

/**
 * 値段の更新に要る項目だけ。持ち主・口座・数・買値・売買・入った配当・優待・メモと、それらの前の内容は、型から外してある。
 * 値段の更新だけを許したトークンの答えに、うっかり入れないため。外した項目も、書くときに消えないように、中身には残る。
 * `Product` を受け取る関数には渡せてしまうので、答えに出ないことは test/mcp-prices-only-answers.test.ts でも確かめる
 */
export type PricedProduct = {
  readonly agent?: Omit<AgentMark, 'before'>;
} & Pick<
  Product,
  | ('kind' | 'name' | 'disposedOn' | 'asset' | 'quotes' | 'quotesGone' | 'stockSplits')
  | 'dividends'
  // どの記録にもあるもの。計算と書く関数に渡すのに要る
  | ('format' | 'warranties' | 'documents' | 'editedAt')
>;

/**
 * 値段を更新する資産を開く。値段の道具は、`openProduct` ではなく、どれもここを通る
 * @returns 更新の相手でなければ、断る理由。値段の更新だけのトークンには、`list_stale_assets` が返さないものを、
 * あるとも伝えない
 */
export async function openPriced(
  session: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
  today: CalendarDate,
): Promise<PricedProduct | 'not-found' | 'unreadable' | 'not-asset'> {
  const product = await open(session, keys, sealed, today, ['asset-price']);
  if (product === HIDDEN) return 'not-found';
  // 新しい形の記録は、ここでは書けない
  if (!product || !isKnownFormat(product)) return 'unreadable';
  if (!accepts(kindOf(product), 'asset')) return 'not-asset';
  return refusesAssets(session) && !isListed(product, today) ? 'not-found' : product;
}

/**
 * 持ち分と入った配当も使ってよい記録。`PricedProduct` から外した項目を読むときは、必ずここを通る
 * @returns 値段の更新だけのトークンなら undefined
 */
export const wholeOf = (session: AgentSession, product: PricedProduct): Product | undefined =>
  refusesAssets(session) ? undefined : product;

/** 値段などが古くなったら、`list_stale_assets` が返すものか */
const isListed = (product: Product, today: CalendarDate): boolean =>
  isKeptPriced(product) || pastDates(product, today).length > 0;

/** 種類。書いていなければ製品。この版が知らなければ undefined */
function knownKind(record: object): Kind | undefined {
  if (!('kind' in record)) return 'product';
  const { kind } = record;
  return typeof kind === 'string' && Object.hasOwn(KINDS, kind) ? (kind as Kind) : undefined;
}

/** 形が合わない記録でも、種類だけは見る */
function kindIn(json: string): Kind | undefined {
  const value = jsonOf(json);
  const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value);
  return isRecord ? knownKind(value) : undefined;
}

function jsonOf(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** @returns 開けなければ undefined */
async function openText(
  vaultId: string,
  keys: VaultKeys,
  { id, version, keyVersion, record }: SealedProduct,
): Promise<string | undefined> {
  try {
    const key = await keys.at(keyVersion);
    if (!key) return undefined;
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const plaintext = await decryptRecord(key, context, fromBase64Url(record));
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return undefined;
  }
}

/** 値段の記録を開く。資産を見せないトークンでは呼ばない */
export async function openPriceSheet(
  { vaultId, assetScope }: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
): Promise<PriceSheet | undefined> {
  if (assetScope === 'none') return undefined;
  const json = await openText(vaultId, keys, sealed);
  return json === undefined ? undefined : readPriceSheet(jsonOf(json));
}

/** 大きさは、`withSheetPrices` が上限に収めてある */
export const sealPriceSheet = (
  session: AgentSession,
  key: RecordKey,
  place: Pick<SealedProduct, 'id' | 'version'>,
  sheet: PriceSheet,
): Promise<string> => sealText(session, key, place, JSON.stringify(sheet));

async function sealText(
  { vaultId, keyVersion }: AgentSession,
  key: RecordKey,
  { id, version }: Pick<SealedProduct, 'id' | 'version'>,
  json: string,
): Promise<string> {
  const plaintext = new TextEncoder().encode(json);
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    return toBase64Url(await encryptRecord(key, context, plaintext));
  } finally {
    plaintext.fill(0);
  }
}

/**
 * ナンバーと車台番号は、道具が入れても捨て、`openProduct` で外したものを戻す。見せていない人の対象も戻す
 * @param version 書いた後の版
 * @returns `fits` は、大きさの上限に収まるか。前より小さくなるなら、超えていても収まるとみなす。減らせなくなるため
 * @param opened 直すときは、`openProduct` が返したもの。新しく足すときは undefined
 */
export async function sealProduct(
  session: AgentSession,
  key: RecordKey,
  place: Pick<SealedProduct, 'id' | 'version'>,
  product: Product,
  opened: object | undefined,
): Promise<{ readonly record: string; readonly fits: boolean }> {
  // 外したことを忘れて書くと、人が入れた番号が消える
  const found = opened && heldParts.get(opened);
  if (opened ? !found : place.version !== 1) throw new Error('not an opened product');
  const { vehicleNumbers } = found ?? {};
  const numbers = vehicleNumbers ? byteLength({ vehicleNumbers }) - 1 : 0;
  const kind = kindOf(product);
  const hidesPeople = canBeTargetOf(kind, { kind: 'person' }) && !session.showsPeople;
  const room =
    Math.max(numbers, accepts(kind, 'vehicle') ? NUMBERS_RESERVE : 0) +
    (hidesPeople ? PEOPLE_RESERVE : 0);
  // 何を足したときも、大きすぎると断る前に、古い給油をまとめる (docs/care.md)
  const shown = { ...fittedRecord(product, room), vehicleNumbers: undefined };
  const targets = withHeldTargets(found ?? {}, shown.targets);
  const whole = JSON.stringify({ ...shown, targets, vehicleNumbers });
  const record = await sealText(session, key, place, whole);
  // base64url (`=` なし) の、元のバイト数
  const bytes = Math.floor((record.length * 3) / 4);
  // 見せている中身と、決まった空きだけで決める。隠した対象の数で変わると、あることが分かる
  const people = byteLength({ ...shown, targets }) - byteLength(shown);
  const fits =
    (bytes - numbers - people + room <= MAX_LIVE_RECORD_BYTES && bytes <= MAX_SEALED_BYTES) ||
    (opened !== undefined && byteLength(shown) <= byteLength(opened));
  return { record, fits };
}

const byteLength = (value: object): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/** 開いた名前。まとめて書くときに、1 件ごとに開かない。鍵が使い終わられると、一緒に消える */
const openedNames = new WeakMap<VaultKeys, Promise<string>>();

/** トークンに付けた名前 */
export function openAgentName(
  session: CountedCall,
  token: AgentToken,
  keys: VaultKeys,
): Promise<string> {
  const opened = openedNames.get(keys) ?? readAgentName(session, token, keys);
  openedNames.set(keys, opened);
  return opened;
}

async function readAgentName(
  session: CountedCall,
  token: AgentToken,
  keys: VaultKeys,
): Promise<string> {
  const { id, home, isShared, name } = session;
  const { vaultId, keyVersion } = home;
  try {
    const key = isShared ? await openRecordKey(session, home, token) : keys.current;
    const context = { vault: vaultId, keyVersion, type: 'agent-token', id, version: 1 };
    const plaintext = await decryptRecord(key, context, fromBase64Url(name));
    const opened = oneLine(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)).trim();
    plaintext.fill(0);
    return opened !== '' && opened.length <= MAX_AGENT_NAME_LENGTH ? opened : UNKNOWN_AGENT;
  } catch {
    return UNKNOWN_AGENT;
  }
}
