import type { AgentToken } from '@torisetsu/crypto';
import {
  deletedByAgent,
  editedByAgent,
  filesInUse,
  hasManual,
  type LinkInput,
  MAX_LINKS,
  MAX_LIVE_RECORD_BYTES,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
  type ProductLink,
  readLinkUrl,
  sameContent,
  settled,
  type Warranty,
  type WarrantyType,
  withSitePictureWanted,
} from '@torisetsu/domain/library';
import { attachManual, type ManualUrlProblem, needsCheck } from './manual.ts';
import type { AgentSession, EditAction, McpDependencies } from './ports.ts';
import { detailOf } from './products.ts';
import { type AnyProduct, HIDDEN, openAgentName, openProduct, sealProduct } from './records.ts';
import { openRecordKey } from './session.ts';

interface Target {
  readonly id: string;
  /** エージェントが読んだときの版 */
  readonly version: number;
}

/** 形と長さは、もう確かめてある。渡さなかった項目は変えない。null は「空にする」 */
export interface ProductChange extends Target {
  readonly name?: string | undefined;
  readonly nickname?: string | null | undefined;
  readonly maker?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly purchasedOn?: string | null | undefined;
  readonly price?: number | null | undefined;
  readonly note?: string | null | undefined;
  readonly siteUrl?: string | null | undefined;
  /** `id` があれば直し、なければ足す */
  readonly warranties?: readonly WarrantyChange[] | undefined;
  readonly links?: readonly LinkChange[] | undefined;
  readonly removeWarrantyIds?: readonly string[] | undefined;
  readonly removeLinkIds?: readonly string[] | undefined;
  /** 説明書の PDF の URL。説明書がもうあれば、使わない */
  readonly manualUrl?: string | undefined;
}

/** `months` と `endsOn` は、どちらかだけ。片方を渡すと、もう片方と入れ替わる */
interface WarrantyChange {
  readonly id?: string | undefined;
  readonly type?: WarrantyType | undefined;
  readonly startsOn?: string | null | undefined;
  readonly months?: number | undefined;
  readonly endsOn?: string | undefined;
}
type LinkChange = { readonly [Name in keyof LinkInput]?: LinkInput[Name] | undefined } & {
  readonly id?: string | undefined;
};

export type EditProductRefusal =
  | 'unauthenticated'
  | 'daily-limit'
  | 'not-found'
  | 'unreadable'
  /** 追加の許可がない */
  | 'read-only'
  /** 削除の許可がない */
  | 'cannot-delete'
  /** 直そうとした保証かリンクが、この製品にない */
  | 'unknown-item'
  | 'too-many-links'
  | 'name-mismatch'
  | 'too-large'
  | 'busy'
  | 'storage-full'
  | 'write-daily-limit'
  | 'account-write-daily-limit'
  | 'account-delete-daily-limit';

const refuse = (refusal: EditProductRefusal) => ({ refusal });

/** 読んだ後に版が進んでいたら、読み直して、いまの中身を返す。書き直しはしない */
const MAX_ATTEMPTS = 2;

const FIELDS = [
  'name',
  'nickname',
  'maker',
  'model',
  'purchasedOn',
  'price',
  'note',
  'siteUrl',
] as const;

/** 渡した項目だけを直す。「追加」の許可だけでは、空にすることも、保証やリンクを消すこともできない */
export async function updateProduct(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  change: ProductChange,
) {
  const empties = isEmptying(change);
  if (empties && !session.canDelete) return refuse('cannot-delete');
  return rewrite(dependencies, session, token, change, (product) => ({
    action: empties ? 'empty' : 'edit',
    after: applyChange(product, change),
  }));
}

/** 「消したもの」に移す */
export function deleteProduct(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  target: Target & { readonly name: string },
) {
  return rewrite(dependencies, session, token, target, (product) => ({
    action: 'delete',
    after: product.name === target.name ? product : 'name-mismatch',
  }));
}

/** いまの製品を開いて、`plan` のとおりに書く。版が違えば書かず、いまの中身を返す */
async function rewrite(
  { sessions, products, editor, manuals, now }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  { id, version, manualUrl }: Target & { readonly manualUrl?: string | undefined },
  plan: (product: Product) => {
    readonly action: EditAction;
    /** 書く中身か、版が同じでも書けない理由 */
    readonly after: Product | EditProductRefusal;
  },
) {
  const at = now();
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return refuse(counted);
  const key = await openRecordKey(session, token);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const sealed = await products.find(session, id, at);
    if (sealed === undefined) return refuse('unauthenticated');
    if (sealed === null) return refuse('not-found');
    if (sealed === 'deleted') return { status: 'gone' } as const;
    const product = await openProduct(session, key, sealed);
    if (product === HIDDEN) return refuse('not-found');
    // 新しい形の記録は、使っているファイルが分からず、書くとファイルが外れる
    if (!product || !isEditable(product)) return refuse('unreadable');

    const current = { product: detailOf(sealed, product) };
    const { action, after: planned } = plan(product);
    const isPlanned = typeof planned === 'object';
    const isSame = action !== 'delete' && isPlanned && sameContent(product, planned);
    const checks = isPlanned && needsCheck(planned, manualUrl);
    // 送り直しなら、版は進んでいても、もうその通りになっている
    if (isSame && !checks) {
      return {
        status: 'unchanged',
        ...current,
        manualProblem: ignored(planned, manualUrl),
      } as const;
    }
    if (sealed.version !== version) return { status: 'stale', ...current } as const;
    if (!isPlanned) return refuse(planned);
    // 外を見に行くのは、書くと決まってから、1 度だけ。2 度目に来るのは版が違うときで、上で終わる
    const { product: after, problem } =
      checks && manualUrl !== undefined
        ? await attachManual(manuals, planned, manualUrl)
        : { product: planned, problem: ignored(planned, manualUrl) };
    if (isSame && problem) {
      return { status: 'unchanged', ...current, manualProblem: problem } as const;
    }

    const name = await openAgentName(session, key);
    const written =
      action === 'delete'
        ? deletedByAgent(product, name, at)
        : editedByAgent(product, settled(after), name, at);
    // 読めない記録を書くと、どの端末でも開けなくなる
    const parsed = parseProduct(JSON.stringify(written));
    if (parsed.status !== 'editable') throw new Error('invalid product');
    const next = { id, version: version + 1 };
    const { record, bytes } = await sealProduct(session, key, next, parsed.product);
    // 消す印の分は空けてあるので、消すときは確かめない
    if (action !== 'delete' && bytes > MAX_LIVE_RECORD_BYTES) return refuse('too-large');

    const outcome = await editor.write(
      session,
      {
        ...{ action, record },
        ...{ productId: id, writeId: crypto.randomUUID(), baseVersion: version },
        fileIds: filesInUse(parsed.product).map((file) => file.id),
      },
      at,
    );
    switch (outcome) {
      case 'done':
        return {
          status: 'written',
          product: detailOf(next, parsed.product),
          manualProblem: problem,
        } as const;
      case 'not-found':
      case 'version-conflict':
        break;
      case 'read-only':
        return refuse(action === 'edit' ? 'read-only' : 'cannot-delete');
      case 'daily-limit':
        return refuse('write-daily-limit');
      case 'account-daily-limit':
        return refuse(
          action === 'delete' ? 'account-delete-daily-limit' : 'account-write-daily-limit',
        );
      case 'files-refused':
        return refuse('unreadable');
      case 'unauthenticated':
      case 'storage-full':
        return refuse(outcome);
      default:
        throw new Error('unexpected refusal');
    }
  }
  return refuse('busy');
}

/** 説明書がもうあるので、渡された URL を使わなかった */
const ignored = (product: Product, manualUrl: string | undefined): ManualUrlProblem | undefined =>
  manualUrl !== undefined && hasManual(product) ? 'already_attached' : undefined;

const isEditable = (product: AnyProduct): product is Product => product.format === PRODUCT_FORMAT;

/** 空にするか、保証かリンクを消す。もう空かどうかは見ない */
const isEmptying = (change: ProductChange): boolean =>
  FIELDS.some((name) => change[name] === null) ||
  (change.warranties ?? []).some(({ startsOn }) => startsOn === null) ||
  [change.removeWarrantyIds, change.removeLinkIds].some((ids = []) => ids.length > 0);

function applyChange(
  product: Product,
  change: ProductChange,
): Product | 'unknown-item' | 'too-many-links' {
  const { links: before = [] } = product;
  const warranties = changeItems(
    product.warranties,
    change.warranties,
    change.removeWarrantyIds,
    warrantyOf,
  );
  const links = changeItems(before, change.links, change.removeLinkIds, linkOf);
  if (!warranties || !links) return 'unknown-item';
  // 2 台の分をまとめて超えていても、減らすか直すことはできる
  if (links.length > MAX_LINKS && links.length > before.length) return 'too-many-links';
  const fields = FIELDS.map((name) => {
    const value = change[name];
    return [name, value === undefined ? product[name] : (value ?? undefined)] as const;
  });
  // 形は、書く前に parseProduct で確かめる
  const changed = compact({
    ...product,
    ...Object.fromEntries(fields),
    warranties,
    // 1 つもなくなれば、項目ごとなくす。はじめから空の並びなら、そのままにする
    links: links.length > 0 || product.links?.length === 0 ? links : undefined,
  }) as Product;
  // 同じ公式サイトを送り直しても、人が消した写真や、取れなかった画像を、また取りに行かせない
  return changed.siteUrl === product.siteUrl
    ? changed
    : withSitePictureWanted(changed, crypto.randomUUID());
}

/** 値が undefined の項目をなくす。残すと、中身を比べたときに違うものになる */
const compact = (value: object): object =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/**
 * 渡したものだけを変え、残りは並びの順番も変えない。同じ中身のものがもうあれば、足さない。
 * 応答が届かずに送り直したものを、「変わりなし」にするため
 * @param itemOf `found` に重ねる。新しく足すときは undefined。なくす項目は、値を undefined にして返す
 * @returns 直すものが見つからなければ undefined
 */
function changeItems<
  Item extends { readonly id: string },
  Change extends { id?: string | undefined },
>(
  items: readonly Item[],
  changes: readonly Change[] = [],
  removed: readonly string[] = [],
  itemOf: (id: string, change: Change, found?: Item) => Item,
): readonly Item[] | undefined {
  const kept = items.filter(({ id }) => !removed.includes(id));
  for (const change of changes) {
    if (change.id === undefined) continue;
    const index = kept.findIndex(({ id }) => id === change.id);
    const found = kept[index];
    if (!found) return undefined;
    kept[index] = compact(itemOf(found.id, change, found)) as Item;
  }
  // 足すものは、直した後の中身と比べる。直す前と同じ中身のものを足しても、落とさないように
  for (const change of changes) {
    if (change.id !== undefined) continue;
    const isSame = (found: Item) => isSubset(itemOf(found.id, change), found);
    if (!kept.some(isSame)) kept.push(compact(itemOf(crypto.randomUUID(), change)) as Item);
  }
  return kept;
}

/** `part` の項目が、どれも `whole` と同じ値か。知らない項目は `whole` にだけあってもよい */
const isSubset = (part: object, whole: object): boolean =>
  Object.entries(part).every(([name, value]) => (whole as Record<string, unknown>)[name] === value);

function warrantyOf(
  id: string,
  { type, startsOn, months, endsOn }: WarrantyChange,
  found?: Warranty,
): Warranty {
  const ends = months === undefined && endsOn === undefined ? found : { months, endsOn };
  return {
    ...found,
    id,
    type: type ?? found?.type,
    startsOn: startsOn === undefined ? found?.startsOn : (startsOn ?? undefined),
    months: ends?.months,
    endsOn: ends?.endsOn,
  } as unknown as Warranty;
}

function linkOf(id: string, { type, name, url }: LinkChange, found?: ProductLink): ProductLink {
  return {
    ...found,
    id,
    type: type ?? found?.type,
    name: name ?? found?.name,
    url: url === undefined ? found?.url : readLinkUrl(url).url,
  } as unknown as ProductLink;
}
