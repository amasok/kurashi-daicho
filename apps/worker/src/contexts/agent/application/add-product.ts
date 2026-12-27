import { type AgentToken, decryptRecord, encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import {
  addedByAgent,
  type CalendarDate,
  checkLink,
  dateInJapan,
  hasManual,
  type LinkInput,
  MAX_LIVE_RECORD_BYTES,
  oneLine,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
  similarTo,
  type WarrantyType,
} from '@torisetsu/domain/library';
import { openCursor, sealCursor } from './cursor.ts';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type { AddRefusal, AgentSession, McpDependencies } from './ports.ts';
import { detailOf, openPage, type ReadRefusal, summaryOf } from './products.ts';
import { openRecordKey } from './session.ts';

/** 形と長さは、もう確かめてある */
export interface ProductToAdd {
  readonly name: string;
  readonly nickname?: string | undefined;
  readonly maker?: string | undefined;
  readonly model?: string | undefined;
  readonly purchasedOn?: string | undefined;
  readonly price?: number | undefined;
  readonly note?: string | undefined;
  readonly warranties?:
    | readonly {
        readonly type: WarrantyType;
        readonly startsOn?: string | undefined;
        readonly months?: number | undefined;
        readonly endsOn?: string | undefined;
      }[]
    | undefined;
  readonly links?: readonly LinkInput[] | undefined;
  /** 似ていても、別のものだと分かっている製品の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
}

type Refusal =
  | Extract<ReadRefusal, 'unauthenticated' | 'daily-limit' | 'cursor-mismatch'>
  | 'too-large'
  | 'busy'
  | 'write-daily-limit'
  | 'account-write-daily-limit'
  | Extract<AddRefusal, 'read-only' | 'too-many-products' | 'storage-full'>;
export type AddProductRefusal = Refusal;

type Refused = { readonly refusal: Refusal };
const refuse = (refusal: Refusal): Refused => ({ refusal });

/** 確かめた後にほかの書き込みが挟まったら、増えた分だけを比べ直して、もう 1 度だけ書く */
const MAX_ATTEMPTS = 2;
/** 名前を開けないトークンの、代わりの名前 */
const UNKNOWN_AGENT = 'AI のエージェント';

/**
 * いまある製品と比べ、似たものがなければ 1 つ足す (docs/stage-4.md の「2 重に登録しにくくする」)。
 * 比べ終わらなければ、書かずに続きの `cursor` を返す
 */
export async function addProduct(
  { sessions, products, adder, now }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  { cursor, ...input }: ProductToAdd & { readonly cursor?: string | undefined },
) {
  const at = now();
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return refuse(counted);

  const key = await openRecordKey(session, token);
  const asked = queryOf(input);
  const start = cursor === undefined ? 0 : await openCursor(session, key, cursor, asked);
  if (start === undefined) return refuse('cursor-mismatch');

  const today = dateInJapan(at);
  const isSimilar = similarTo({
    name: input.name,
    ...(input.model !== undefined && { model: input.model }),
  });
  const known = new Set(input.notDuplicateOf);
  let after = start;
  let unreadable = 0;
  let sealed: Awaited<ReturnType<typeof sealNew>> | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const page = await products.page(session, after, at);
    if (!page) return refuse('unauthenticated');
    const opened = await openPage(session, key, page.products);
    unreadable += opened.filter(({ product }) => !product).length;
    const similar = opened.flatMap(({ sealed: found, product }) =>
      product && !known.has(found.id) && isSimilar(product)
        ? [summaryOf(found, product, today)]
        : [],
    );
    if (similar.length > 0) return { status: 'similar', similar, unreadable } as const;
    const last = page.products.at(-1);
    if (page.more && last) {
      const next = await sealCursor(session, key, last.change, asked);
      return { status: 'unfinished', cursor: next, unreadable } as const;
    }

    sealed ??= await sealNew(session, key, input, at);
    if (sealed.bytes > MAX_LIVE_RECORD_BYTES) return refuse('too-large');
    const { productId, writeId, record, product } = sealed;
    const write = { productId, writeId, record, compared: page.latest };
    const outcome = await adder.add(session, write, at);
    switch (outcome) {
      case 'done':
        return {
          status: 'added',
          product: detailOf({ id: productId, version: 1 }, product),
          unreadable,
        } as const;
      case 'vault-changed':
        after = page.latest;
        break;
      case 'daily-limit':
        return refuse('write-daily-limit');
      case 'account-daily-limit':
        return refuse('account-write-daily-limit');
      case 'unauthenticated':
      case 'read-only':
      case 'too-many-products':
      case 'storage-full':
        return refuse(outcome);
      default:
        throw new Error('unexpected refusal');
    }
  }
  return refuse('busy');
}

/** `cursor` を結び付ける引数。書いた順番が違っても、同じ中身なら同じになる */
const queryOf = (input: ProductToAdd): readonly unknown[] => {
  const { name, nickname, maker, model, purchasedOn, price, note } = input;
  const { warranties = [], links = [], notDuplicateOf = [] } = input;
  return [
    'add_product',
    ...[name, nickname, maker, model, purchasedOn, price, note],
    warranties.map(({ type, startsOn, months, endsOn }) => [type, startsOn, months, endsOn]),
    links.map(({ type, name: label, url }) => [type, label, url]),
    [...notDuplicateOf].sort(),
  ];
};

/** 新しい記録を作って暗号化する。ID は、どれもここで作る */
async function sealNew(session: AgentSession, key: RecordKey, input: ProductToAdd, at: number) {
  const { vaultId, keyVersion } = session;
  const productId = crypto.randomUUID();
  const product = newProduct(input, await openName(session, key), at);
  const plaintext = new TextEncoder().encode(JSON.stringify(product));
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id: productId, version: 1 };
    const record = await encryptRecord(key, context, plaintext);
    return {
      productId,
      writeId: crypto.randomUUID(),
      product,
      bytes: record.length,
      record: toBase64Url(record),
    };
  } finally {
    plaintext.fill(0);
  }
}

function newProduct(input: ProductToAdd, agent: string, at: number): Product {
  const { name, nickname, maker, model, purchasedOn, price, note } = input;
  const links = (input.links ?? []).flatMap((link) => checkLink(link) ?? []);
  const product = {
    format: PRODUCT_FORMAT,
    ...{ name, nickname, maker, model, price, note },
    purchasedOn: purchasedOn as CalendarDate | undefined,
    warranties: (input.warranties ?? []).map((warranty) => ({
      id: crypto.randomUUID(),
      ...warranty,
    })),
    documents: [],
    links:
      links.length > 0 ? links.map((link) => ({ id: crypto.randomUUID(), ...link })) : undefined,
    editedAt: at,
  } as unknown as Product;
  const marked = addedByAgent(
    hasManual(product) ? product : { ...product, manual: { status: 'not-found' } },
    agent,
    at,
  );
  // 読めない記録を書くと、どの端末でも開けなくなる。渡さなかった項目も、ここでなくなる
  const parsed = parseProduct(JSON.stringify(marked));
  if (parsed.status !== 'editable') throw new Error('invalid product');
  return parsed.product;
}

/** トークンに付けた名前 */
async function openName(
  { id, vaultId, keyVersion, name }: AgentSession,
  key: RecordKey,
): Promise<string> {
  try {
    const context = { vault: vaultId, keyVersion, type: 'agent-token', id, version: 1 };
    const plaintext = await decryptRecord(key, context, fromBase64Url(name));
    const opened = oneLine(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)).trim();
    plaintext.fill(0);
    return opened !== '' && opened.length <= MAX_AGENT_NAME_LENGTH ? opened : UNKNOWN_AGENT;
  } catch {
    return UNKNOWN_AGENT;
  }
}
