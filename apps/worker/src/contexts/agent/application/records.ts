import { type AgentToken, decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import {
  accepts,
  fittedRecord,
  type Kind,
  kindOf,
  KINDS,
  MAX_LIVE_RECORD_BYTES,
  type NewerProduct,
  oneLine,
  parseProduct,
  type Product,
} from '@torisetsu/domain/library';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AgentSession, SealedProduct } from './ports.ts';
import { openRecordKey, type VaultKeys } from './session.ts';

// 製品とトークンの名前の暗号文を、開くか作る。平文のバイト列は、使い終わったら 0 で埋める

/** 記録。ナンバーと車台番号は、`openProduct` で外してある (docs/care.md) */
export type AnyProduct = Product | NewerProduct;

/**
 * 外した番号。道具に渡した記録ごとに覚えておき、書くときに戻す。道具は、番号があることも知らない。
 * 記録が使い終わられると、一緒に消える
 */
const heldNumbers = new WeakMap<object, Product['vehicleNumbers']>();

function withoutNumbers(product: Product | NewerProduct): AnyProduct {
  const { vehicleNumbers, ...shown } = product;
  heldNumbers.set(shown, vehicleNumbers);
  return shown;
}

/**
 * 車なら、番号がなくても空けておく大きさ (バイト)。番号のあるときだけ早く断ると、入る大きさを試して、
 * 番号があることと、その長さが分かる。どちらも上限の 40 文字で 283 バイト
 */
const NUMBERS_RESERVE = 300;

/** 名前を開けないトークンの、代わりの名前 */
const UNKNOWN_AGENT = 'AI のエージェント';

/**
 * 道具に見せない記録。ないものとして扱う。種類が「人」のものは、保管庫で許すまで (docs/stage-5.md)、
 * 資産とリマインダーは、それを扱う道具のほかのすべてで (docs/assets.md・docs/stage-8.md)。
 * 資産は、それを扱う道具でも、持ち主がトークンに許した範囲だけ (docs/stage-4.md の「資産を見せる範囲」)
 */
export const HIDDEN = 'hidden';

/**
 * 決めた道具だけに見せる種類。道具が、見せると言ったときだけ開く。
 * `asset-price` は、資産の値段の更新に要るものだけを返す道具が使う
 */
export type LimitedKind = 'asset' | 'asset-price' | 'todo';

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
 * 暗号文を開く。どの道具も、ここを通る。ナンバーと車台番号は、ここで外す
 * @param shows いつもは見せない種類のうち、見せてよいもの
 * @returns 開けない・形が合わない・新しすぎて読めない、はどれも undefined。資産をすべては見せないトークンでは、
 * 資産でないと分かるものだけ。種類が分からないものは、資産かもしれないので `HIDDEN`
 */
export async function openProduct(
  { vaultId, showsPeople, assetScope }: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
  shows: readonly LimitedKind[] = [],
): Promise<AnyProduct | typeof HIDDEN | undefined> {
  const { id, version, keyVersion } = sealed;
  const key = await keys.at(keyVersion);
  const unknown = assetScope === 'all' ? undefined : HIDDEN;
  if (!key) return unknown;
  let json: string;
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const plaintext = await decryptRecord(key, context, fromBase64Url(sealed.record));
    try {
      json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return unknown;
  }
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
        // 中身を読めない資産は、値段の更新の相手かどうかも分からない
        return !(assetScope === 'prices' && shows.includes('asset-price') && product);
      case undefined:
        return assetScope !== 'all';
      default:
        return false;
    }
  };
  // 読めないものの数にも入れない
  if (isHidden(readable ? knownKind(readable) : kindIn(json))) return HIDDEN;
  return product && withoutNumbers(product);
}

/** 種類。書いていなければ製品。この版が知らなければ undefined */
function knownKind(record: object): Kind | undefined {
  if (!('kind' in record)) return 'product';
  const { kind } = record;
  return typeof kind === 'string' && Object.hasOwn(KINDS, kind) ? (kind as Kind) : undefined;
}

/** 形が合わない記録でも、種類だけは見る */
function kindIn(json: string): Kind | undefined {
  try {
    const value: unknown = JSON.parse(json);
    const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value);
    return isRecord ? knownKind(value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * ナンバーと車台番号は、道具が入れても捨て、`openProduct` で外したものを戻す
 * @param version 書いた後の版
 * @returns `fits` は、大きさの上限に収まるか。前より小さくなるなら、超えていても収まるとみなす。減らせなくなるため
 * @param opened 直すときは、`openProduct` が返したもの。新しく足すときは undefined
 */
export async function sealProduct(
  { vaultId, keyVersion }: AgentSession,
  key: RecordKey,
  { id, version }: Pick<SealedProduct, 'id' | 'version'>,
  product: Product,
  opened: object | undefined,
): Promise<{ readonly record: string; readonly fits: boolean }> {
  // 外したことを忘れて書くと、人が入れた番号が消える
  if (opened ? !heldNumbers.has(opened) : version !== 1) throw new Error('not an opened product');
  const vehicleNumbers = opened && heldNumbers.get(opened);
  const held = vehicleNumbers ? byteLength({ vehicleNumbers }) - 1 : 0;
  const room = Math.max(held, accepts(kindOf(product), 'vehicle') ? NUMBERS_RESERVE : 0);
  // 何を足したときも、大きすぎると断る前に、古い給油をまとめる (docs/care.md)
  const shown = { ...fittedRecord(product, room), vehicleNumbers: undefined };
  const plaintext = new TextEncoder().encode(JSON.stringify({ ...shown, vehicleNumbers }));
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const record = await encryptRecord(key, context, plaintext);
    const bytes = record.length - held + room;
    const fits =
      bytes <= MAX_LIVE_RECORD_BYTES ||
      (opened !== undefined && byteLength(shown) <= byteLength(opened));
    return { record: toBase64Url(record), fits };
  } finally {
    plaintext.fill(0);
  }
}

const byteLength = (value: object): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/** 開いた名前。まとめて書くときに、1 件ごとに開かない。鍵が使い終わられると、一緒に消える */
const openedNames = new WeakMap<VaultKeys, Promise<string>>();

/** トークンに付けた名前 */
export function openAgentName(
  session: AgentSession,
  token: AgentToken,
  keys: VaultKeys,
): Promise<string> {
  const opened = openedNames.get(keys) ?? readAgentName(session, token, keys);
  openedNames.set(keys, opened);
  return opened;
}

async function readAgentName(
  { id, accountId, home, isShared, name }: AgentSession,
  token: AgentToken,
  keys: VaultKeys,
): Promise<string> {
  const { vaultId, keyVersion } = home;
  try {
    const key = isShared ? await openRecordKey(home, accountId, token) : keys.current;
    const context = { vault: vaultId, keyVersion, type: 'agent-token', id, version: 1 };
    const plaintext = await decryptRecord(key, context, fromBase64Url(name));
    const opened = oneLine(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)).trim();
    plaintext.fill(0);
    return opened !== '' && opened.length <= MAX_AGENT_NAME_LENGTH ? opened : UNKNOWN_AGENT;
  } catch {
    return UNKNOWN_AGENT;
  }
}
