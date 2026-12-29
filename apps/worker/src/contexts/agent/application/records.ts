import { type AgentToken, decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import {
  accepts,
  fittedRecord,
  type Kind,
  kindOf,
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
 * 資産とリマインダーは、それを扱う道具のほかのすべてで (docs/assets.md・docs/stage-8.md)
 */
export const HIDDEN = 'hidden';

/** 決めた道具だけに見せる種類。道具が、見せると言ったときだけ開く */
export type LimitedKind = 'asset' | 'todo';

/**
 * 暗号文を開く。どの道具も、ここを通る。ナンバーと車台番号は、ここで外す
 * @param shows いつもは見せない種類のうち、見せてよいもの
 * @returns 開けない・形が合わない・新しすぎて読めない、はどれも undefined
 */
export async function openProduct(
  { vaultId, showsPeople }: AgentSession,
  keys: VaultKeys,
  sealed: SealedProduct,
  shows: readonly LimitedKind[] = [],
): Promise<AnyProduct | typeof HIDDEN | undefined> {
  const { id, version, keyVersion } = sealed;
  const key = await keys.at(keyVersion);
  if (!key) return undefined;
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
    return undefined;
  }
  const parsed = parseProduct(json);
  const readable = parsed.status === 'invalid' ? undefined : parsed.product;
  // 新しい版が書いた資産は、数の単位 (通貨など) が分からない。円とみなして渡さない
  const product = parsed.status === 'newer' && readable?.kind === 'asset' ? undefined : readable;
  const isHidden = (kind: unknown) =>
    (kind === PERSON && !showsPeople) ||
    LIMITED_KINDS.some((limited) => kind === limited && !shows.includes(limited));
  if (product) return isHidden(product.kind) ? HIDDEN : withoutNumbers(product);
  // 読めないものの数にも入れない
  return isHidden(kindIn(json)) ? HIDDEN : undefined;
}

const PERSON = 'person' satisfies Kind;
const LIMITED_KINDS = ['asset', 'todo'] as const satisfies readonly Kind[];

/** 形が合わない記録でも、種類だけは見る */
function kindIn(json: string): unknown {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && 'kind' in value ? value.kind : undefined;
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
