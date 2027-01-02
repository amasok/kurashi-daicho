import type { AgentToken } from '@torisetsu/crypto';
import {
  agentText,
  type CalendarDate,
  changeTargets,
  type ContractTarget,
  dateInJapan,
  deletedByAgent,
  disposalOf,
  askedKeyOf,
  editedByAgent,
  itemsToCheck,
  filesInUse,
  hasManual,
  isDollar,
  isKnownFormat,
  type Kind,
  kindOf,
  type LinkInput,
  isPriceLost,
  losesChecked,
  MAX_LINKS,
  MAX_WARRANTIES,
  parseProduct,
  type Product,
  type ProductLink,
  readLinkUrl,
  sameContent,
  sameToAgent,
  settled,
  targetIdsOf,
  type Warranty,
  type WarrantyType,
  withShownQuotes,
  withSitePictureWanted,
  withShownPrice,
} from '@torisetsu/domain/library';
import {
  applyAsset,
  type AssetChanges,
  type AssetRefusal,
  currencyProblem,
  hasAmounts,
  isEmptyingAsset,
  losesDividends,
  touchesAsset,
  type UsdSenOn,
} from './assets.ts';
import { losesBenefits } from './benefits.ts';
import { allRead } from './all-read.ts';
import { applyCare, type CareChanges, type CareProblem, isEmptyingCare } from './care.ts';
import { hasAccountNumber } from './balances.ts';
import { readTargets } from './contract-targets.ts';
import { changeItems, compact, listOrNone } from './change-items.ts';
import {
  applyEntries,
  type EntryChanges,
  type EntryProblem,
  hasUnsupported,
  isEmptyingEntries,
  warrantyNotice,
  withNotice,
} from './entries.ts';
import { attachManual, type ManualUrlProblem, needsCheck } from './manual.ts';
import { sealNotice } from './notice.ts';
import { rateNow, ratesOnDates } from './rates.ts';
import type {
  AddRefusal,
  AgentSession,
  CallOutcome,
  EditAction,
  EditRefusal,
  ProductEdit,
  ToolDependencies,
  WritingSession,
} from './ports.ts';
import { priceShower } from './price-sheets.ts';
import { detailOf } from './products.ts';
import {
  type AnyProduct,
  type AssetsRefusal,
  HIDDEN,
  type LimitedKind,
  openAgentName,
  openProduct,
  overflowsHeld,
  refusesAssets,
  sealProduct,
} from './records.ts';
import {
  applySupplies,
  isEmptyingSupplies,
  type SupplyChanges,
  type SupplyProblem,
} from './purchases.ts';
import { applyFuel, type FuelChanges, type FuelProblem, isEmptyingFuel } from './fuel.ts';
import { enterToWrite, openVaultKeys, type VaultKeys } from './session.ts';
import { hasWarranties, warrantyIdOf } from './warranty-ref.ts';

interface Target {
  readonly id: string;
  /** エージェントが読んだときの版 */
  readonly version: number;
}

/** 形と長さは、もう確かめてある。渡さなかった項目は変えない。null は「空にする」 */
export interface ProductChange
  extends Target, EntryChanges, SupplyChanges, CareChanges, FuelChanges, AssetChanges {
  readonly name?: string | undefined;
  readonly nickname?: string | null | undefined;
  readonly maker?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly place?: string | null | undefined;
  readonly purchasedOn?: string | null | undefined;
  readonly price?: number | null | undefined;
  /** 購入先 */
  readonly shop?: string | null | undefined;
  readonly orderNumber?: string | null | undefined;
  readonly note?: string | null | undefined;
  readonly siteUrl?: string | null | undefined;
  /** `id` があれば直し、なければ足す */
  readonly warranties?: readonly WarrantyChange[] | undefined;
  readonly links?: readonly LinkChange[] | undefined;
  readonly removeWarrantyIds?: readonly string[] | undefined;
  readonly removeLinkIds?: readonly string[] | undefined;
  /** 契約か消耗品の対象に足すものの ID。いまあるものは外さない */
  readonly targetIds?: readonly string[] | undefined;
  readonly removeTargetIds?: readonly string[] | undefined;
  /** 手放した日。契約なら解約した日。null は、使っているものに戻す */
  readonly disposedOn?: string | null | undefined;
  /** 解約したときのメモ。契約だけ。`disposedOn` と一緒に渡す */
  readonly disposalNote?: string | undefined;
  /** 説明書の PDF の URL。説明書がもうあれば、使わない */
  readonly manualUrl?: string | undefined;
  /** その説明書を結び付ける保証の、ID か名前。`manualUrl` と一緒に渡す */
  readonly manualWarranty?: string | undefined;
}

/** `months` と `endsOn` は、どちらかだけ。片方を渡すと、もう片方と入れ替わる */
interface WarrantyChange {
  readonly id?: string | undefined;
  readonly type?: WarrantyType | undefined;
  readonly name?: string | null | undefined;
  readonly maker?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly covers?: string | null | undefined;
  readonly contact?: string | null | undefined;
  readonly startsOn?: string | null | undefined;
  readonly months?: number | undefined;
  readonly endsOn?: string | undefined;
  readonly noticeDays?: readonly number[] | undefined;
}
type LinkChange = {
  readonly [Name in Exclude<keyof LinkInput, 'warrantyId'>]?: LinkInput[Name] | undefined;
} & {
  readonly id?: string | undefined;
  /** 結び付ける保証の、ID か名前。null は外す */
  readonly warranty?: string | null | undefined;
};

export type EditProductRefusal =
  | Exclude<CallOutcome, 'counted'>
  | AssetsRefusal
  | 'not-found'
  | 'unreadable'
  /** 追加の許可がない */
  | 'read-only'
  /** 持ち主が「見るだけ」の人 */
  | 'view-only'
  /** 削除の許可がない */
  | 'cannot-delete'
  /** 「削除」の許可がなく、足すと、人が入れたか確かめた記録が、数の上限で外れる */
  | 'drops-checked'
  /** 直そうとした保証・リンク・期限・支払いが、この製品にないとき ('unknown-item') など */
  | EntryProblem
  | SupplyProblem
  | CareProblem
  | FuelProblem
  | AssetRefusal
  /** いまある配当の予定が減るか、「いつまで持つか」がなくなる */
  | 'drops-dividends'
  /** 優待の、いまある段階・額・使う前提・権利の月が減る */
  | 'drops-benefits'
  /** この種類には入れられない項目 */
  | 'unsupported-item'
  | 'too-many-links'
  | 'too-many-warranties'
  /** 結び付ける保証が、ないか、1 つに決まらない */
  | 'unknown-warranty'
  /** 新しく付ける対象が、使う保管庫の、消していない、対象になれる記録でない。見せていない分と合わせて上限を超えるときも。どれが、なぜかは分けない */
  | 'unknown-target'
  | 'too-many-targets'
  | 'name-mismatch'
  /** リマインダーが、読んだ後に変わっていた */
  | 'stale-reminder'
  | 'too-large'
  | 'busy'
  | 'too-many-reminders'
  | 'too-many-products'
  | 'storage-full'
  | 'write-daily-limit'
  | 'account-write-daily-limit'
  | 'account-delete-daily-limit';

const refuse = (refusal: EditProductRefusal) => ({ refusal });

/** 読んだ後に版が進んでいたら、読み直して、いまの中身を返す。書き直しはしない */
const MAX_ATTEMPTS = 2;

/** `applyChange` が、そのまま入れ替える項目 */
const FIELDS = [
  'name',
  'nickname',
  'maker',
  'model',
  'place',
  'purchasedOn',
  'price',
  'shop',
  'orderNumber',
  'note',
  'siteUrl',
] as const;

/** ここで直すもの。ほかは、それぞれの `apply…` が、残らず取り出す */
type OwnChange = Omit<
  ProductChange,
  | keyof Target
  | (typeof FIELDS)[number]
  | keyof EntryChanges
  | keyof SupplyChanges
  | keyof CareChanges
  | keyof FuelChanges
  | keyof AssetChanges
>;

/** 渡した項目だけを直す。「追加」の許可だけでは、空にすることも、保証やリンクを消すこともできない */
export async function updateProduct(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  change: ProductChange,
) {
  // 直すものが資産かどうかは、見ずに断る
  const closed = touchesAsset(change) ? refusesAssets(session) : undefined;
  if (closed) return refuse(closed);
  const empties = isEmptying(change);
  if (empties && !session.canDelete) return refuse('cannot-delete');
  return rewrite(
    dependencies,
    session,
    token,
    change,
    async (product, today, at) => {
      const usdSenOn = await purchaseRates(dependencies, product, change);
      const isDropping = losesDividends(product, change.dividends);
      const isLosing = losesBenefits(product, change);
      return {
        action: empties || isDropping || isLosing ? 'empty' : 'edit',
        after:
          isDropping && !session.canDelete
            ? 'drops-dividends'
            : isLosing && !session.canDelete
              ? 'drops-benefits'
              : applyChange(product, change, today, at, usdSenOn),
      };
    },
    ['asset'],
  );
}

/** 持ち分と売買の日の、ドル円。円の資産なら、読まない */
const purchaseRates = (
  { rates }: ToolDependencies,
  product: Product,
  { lots = [], trades = [] }: ProductChange,
) =>
  ratesOnDates(
    rates,
    isDollar(product.asset)
      ? [
          ...lots.map(
            ({ id, boughtOn }) => boughtOn ?? product.lots?.find((lot) => lot.id === id)?.boughtOn,
          ),
          ...trades.map(({ id, on }) => on ?? product.trades?.find((each) => each.id === id)?.on),
        ]
      : [],
  );

/** 「消したもの」に移す */
export function deleteProduct(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  target: Target & { readonly name: string },
) {
  return rewrite(
    dependencies,
    session,
    token,
    target,
    (product) => ({
      action: 'delete',
      // エージェントに見せた形で比べる
      after: agentText(product.name) === agentText(target.name) ? product : 'name-mismatch',
    }),
    // リマインダーを消す道具は、分けない (docs/stage-8.md)
    ['asset', 'todo'],
  );
}

interface Plan {
  readonly action: EditAction;
  /** 書く中身か、版が同じでも書けない理由 */
  readonly after: Product | EditProductRefusal;
}

/** いまの製品を開いて、`plan` のとおりに書く。版が違えば書かず、いまの中身を返す */
async function rewrite(
  { sessions, products, editor, manuals, rates, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  {
    id,
    version,
    manualUrl,
    manualWarranty,
  }: Target & Pick<ProductChange, 'manualUrl' | 'manualWarranty'>,
  plan: (product: Product, today: CalendarDate, at: number) => Plan | Promise<Plan>,
  shows: readonly LimitedKind[],
) {
  const at = now();
  const today = dateInJapan(at);
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const keys = await openVaultKeys(session, token);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const sealed = await products.find(session, id, at);
    if (sealed === undefined) return refuse(await sessions.whyClosed(session, at));
    if (sealed === null) return refuse('not-found');
    const product = await openProduct(session, keys, sealed, today, shows);
    // 消してあることも、「人」なら伝えない
    if (product === HIDDEN) return refuse('not-found');
    if (sealed.deleted) return product ? ({ status: 'gone' } as const) : refuse('not-found');
    // 新しい形の記録は、使っているファイルが分からず、書くとファイルが外れる
    if (!product || !isEditable(product)) return refuse('unreadable');

    // 目安と燃費の計算は重いので、書けたときは求めない
    const rate = await rateNow(rates, [product], today);
    const show = await priceShower(products, session, keys, [product], at);
    const current = () => ({ product: detailOf(sealed, show(id, product), today, rate) });
    const first = await plan(product, today, at);
    // まとめて入れた値段しかないと、暗号資産の持ち方が替わって、値段が消えて見える。写してから替える
    const isLost = typeof first.after === 'object' && isPriceLost(product, first.after);
    const copied = isLost ? withShownQuotes(product, show(id, product)) : product;
    const { action, after: planned } = isLost ? await plan(copied, today, at) : first;
    const isPlanned = typeof planned === 'object';
    const isSame = action !== 'delete' && isPlanned && sameContent(product, planned);
    const checks = isPlanned && needsCheck(planned, manualUrl);
    // 送り直しなら、版は進んでいても、もうその通りになっている
    if (isSame && !checks) {
      return {
        status: 'unchanged',
        ...current(),
        manualProblem: ignored(planned, manualUrl),
      } as const;
    }
    if (sealed.version !== version) {
      // リマインダーの文は、製品の道具では返さない
      if (kindOf(product) === 'todo') return refuse('stale-reminder');
      return { status: 'stale', ...current() } as const;
    }
    if (!isPlanned) return refuse(planned);
    // もう付いているものは確かめない
    const linked = targetIdsOf(product);
    const ids = targetIdsOf(planned).filter((each) => !linked.includes(each));
    const from = kindOf(product);
    const added = await readTargets(products, session, keys, { from, ids }, at);
    if (!added) return refuse(await sessions.whyClosed(session, at));
    if (added === 'unknown-target' || overflowsHeld(product, planned)) {
      return refuse('unknown-target');
    }
    const known = withTargets(planned, added);
    // 外を見に行くのは、書くと決まってから、1 度だけ。2 度目に来るのは版が違うときで、上で終わる
    const { product: after, problem } =
      checks && manualUrl !== undefined
        ? await attachManual(
            manuals,
            known,
            manualUrl,
            // 渡されなければ、前の結び付きを残す。外すのは「削除」なので
            manualWarranty === undefined
              ? planned.manual?.warrantyId
              : warrantyIdOf(planned, manualWarranty),
          )
        : { product: known, problem: ignored(planned, manualUrl) };
    if (isSame && problem) {
      return { status: 'unchanged', ...current(), manualProblem: problem } as const;
    }

    const written = await writeEdit({ sessions, editor }, session, token, keys, {
      ...{ id, version, action, at },
      ...{ before: product, after: withShownPrice(after, show(id, after)) },
      // 写した値段に、確かめてもらうものがあれば、その印も写す
      unchecked: itemsToCheck(copied).filter((key) => askedKeyOf(key) !== undefined),
    });
    if (written === 'conflict') continue;
    if ('refusal' in written) return written;
    return {
      status: 'written',
      product: detailOf(written, show(id, written.product), today, rate),
      manualProblem: problem,
    } as const;
  }
  return refuse('busy');
}

/**
 * エージェントの印を付けて暗号にし、読んだ版が変わっていなければ書く
 * @returns 書いた後の版と中身。読んだ後に変わっていたら 'conflict'
 */
export async function writeEdit(
  { sessions, editor }: Pick<ToolDependencies, 'sessions' | 'editor'>,
  session: WritingSession,
  token: AgentToken,
  keys: VaultKeys,
  {
    id,
    version,
    action,
    before,
    after,
    signal,
    unchecked,
    routine,
    at,
  }: Target & {
    readonly action: EditAction;
    readonly before: Product;
    readonly after: Product;
    readonly signal?: ProductEdit['signal'];
    /** 値の違いからは分からない、人に確かめてもらう項目 */
    readonly unchecked?: readonly string[] | undefined;
    /** 「資産の更新」で書いたので、確かめてもらわない項目 */
    readonly routine?: readonly string[] | undefined;
    readonly at: number;
  },
) {
  // 足すことだけを許されたトークンが、上限まで足して、人の記録を消せないようにする
  if (action === 'edit' && !session.canDelete && losesChecked(before, after)) {
    return refuse('drops-checked');
  }
  const name = await openAgentName(session, token, keys);
  const by = session.isShared ? session.accountId : undefined;
  const written =
    action === 'delete'
      ? deletedByAgent(before, name, at, by)
      : editedByAgent(before, settled(after), name, at, by, unchecked, routine);
  // 読めない記録を書くと、どの端末でも開けなくなる
  const parsed = parseProduct(JSON.stringify(written));
  if (parsed.status !== 'editable') throw new Error('invalid product');
  const { product } = parsed;
  const next = { id, version: version + 1 };
  const { record, fits } = await sealProduct(session, keys.current, next, product, before);
  // 消す印の分は空けてあるので、消すときは確かめない
  if (action !== 'delete' && !fits) return refuse('too-large');

  const notice = await sealNotice(session, keys.current, action, name, product);
  const outcome = await editor.write(
    { ...session, notice },
    {
      ...{ action, record, signal },
      ...{ productId: id, writeId: crypto.randomUUID(), baseVersion: version },
      fileIds: filesInUse(product).map((file) => file.id),
    },
    at,
  );
  const result = await settledWrite(sessions, session, outcome, action, at);
  return result === 'done' ? { ...next, product } : result;
}

/** 書く文の答えを、道具の答えにする。読んだ後に変わっていたら 'conflict' */
export async function settledWrite(
  sessions: ToolDependencies['sessions'],
  session: AgentSession,
  outcome: 'done' | EditRefusal | AddRefusal,
  action: EditAction,
  at: number,
): Promise<'done' | 'conflict' | { readonly refusal: EditProductRefusal }> {
  switch (outcome) {
    case 'done':
      return 'done';
    case 'not-found':
    case 'version-conflict':
    case 'vault-changed':
      return 'conflict';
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
      return refuse(await sessions.whyClosed(session, at));
    case 'view-only':
    case 'too-many-products':
    case 'too-many-reminders':
    case 'storage-full':
      return refuse(outcome);
    default:
      throw new Error('unexpected refusal');
  }
}

/** 説明書がもうあるので、渡された URL を使わなかった */
const ignored = (product: Product, manualUrl: string | undefined): ManualUrlProblem | undefined =>
  manualUrl !== undefined && hasManual(product) ? 'already_attached' : undefined;

export const isEditable = (product: AnyProduct): product is Product => isKnownFormat(product);

/** 空にするか、保証・リンク・期限・支払い・記録を消す。もう空かどうかは見ない */
const isEmptying = (change: ProductChange): boolean =>
  FIELDS.some((name) => change[name] === null) ||
  change.disposedOn === null ||
  (change.warranties ?? []).some((item) =>
    [item.startsOn, item.name, item.maker, item.model, item.covers, item.contact].includes(null),
  ) ||
  (change.links ?? []).some(({ warranty }) => warranty === null) ||
  [change.removeWarrantyIds, change.removeLinkIds, change.removeTargetIds].some(
    (ids = []) => ids.length > 0,
  ) ||
  isEmptyingEntries(change) ||
  isEmptyingSupplies(change) ||
  isEmptyingCare(change) ||
  isEmptyingFuel(change) ||
  isEmptyingAsset(change);

function applyChange(
  product: Product,
  change: ProductChange,
  today: CalendarDate,
  at: number,
  usdSenOn: UsdSenOn,
):
  | Product
  | EntryProblem
  | SupplyProblem
  | CareProblem
  | FuelProblem
  | AssetRefusal
  | 'unsupported-item'
  | 'unknown-warranty'
  | 'too-many-warranties'
  | 'too-many-links'
  | 'too-many-targets' {
  const own: OwnChange = change;
  const { warranties: changedWarranties, removeWarrantyIds, ...others } = own;
  const { links: changedLinks, removeLinkIds, ...remaining } = others;
  const { disposedOn, disposalNote, manualUrl, manualWarranty, ...left } = remaining;
  const { targetIds, removeTargetIds, ...rest } = left;
  allRead(rest);
  if (hasUnsupported(kindOf(product), change)) return 'unsupported-item';
  const wrong = currencyProblem(product, change.currency, hasAmounts(change));
  if (wrong) return wrong;
  // 新しく書く文だけを見る。人が打った文は、そのまま送り返されても断らない
  const written = [
    ...(['name', 'nickname', 'note'] as const).map((name) => [change[name], product[name]]),
    ...(change.links ?? []).map(({ id, name }) => [
      name,
      product.links?.find((link) => link.id === id)?.name,
    ]),
  ].flatMap(([given, before]) => (sameToAgent(given, before) === before ? [] : [given]));
  if (hasAccountNumber(product.asset, written)) return 'account-number';
  const entered = applyEntries(product, change, today);
  if (typeof entered === 'string') return entered;
  const supplied = applySupplies(entered, change, today);
  if (typeof supplied === 'string') return supplied;
  const cared = applyCare(supplied, change, today);
  if (typeof cared === 'string') return cared;
  const fueled = applyFuel(cared, change, today);
  if (typeof fueled === 'string') return fueled;
  const held = applyAsset(fueled, change, today, at, usdSenOn);
  if (typeof held === 'string') return held;
  const parted = applyDisposal(held, { disposedOn, disposalNote }, today);
  if (typeof parted === 'string') return parted;
  const linked = applyTargets(parted, { targetIds, removeTargetIds }, at);
  if (typeof linked === 'string') return linked;
  const { links: before = [] } = product;
  const warranties = changeItems(
    product.warranties,
    changedWarranties,
    removeWarrantyIds,
    (id, each, found) => warrantyOf(kindOf(product), id, each, found),
  );
  if (!warranties) return 'unknown-item';
  if (warranties.length > MAX_WARRANTIES && warranties.length > product.warranties.length) {
    return 'too-many-warranties';
  }
  const given = [...(changedLinks ?? []).map(({ warranty }) => warranty), manualWarranty];
  if (!hasWarranties({ warranties }, given)) return 'unknown-warranty';
  const links = changeItems(before, changedLinks, removeLinkIds, (id, link, found) =>
    linkOf(id, link, found, { warranties }),
  );
  if (!links) return 'unknown-item';
  // 2 台の分をまとめて超えていても、減らすか直すことはできる
  if (links.length > MAX_LINKS && links.length > before.length) return 'too-many-links';
  const fields = FIELDS.map((name) => {
    const value = sameToAgent(change[name], product[name]);
    return [name, value === undefined ? product[name] : (value ?? undefined)] as const;
  });
  // 形は、書く前に parseProduct で確かめる
  const changed = compact({
    ...withManualWarranty(linked, { manualUrl, manualWarranty }, { warranties }),
    ...Object.fromEntries(fields),
    warranties,
    links: listOrNone(links, product.links),
  }) as Product;
  // 同じ公式サイトを送り直しても、人が消した写真や、取れなかった画像を、また取りに行かせない
  return changed.siteUrl === product.siteUrl
    ? changed
    : withSitePictureWanted(changed, crypto.randomUUID());
}

/** 足すものが対象になれるかと、人かどうかは、書くと決まってから `readTargets` が確かめる */
function applyTargets(
  product: Product,
  { targetIds = [], removeTargetIds = [] }: Pick<ProductChange, 'targetIds' | 'removeTargetIds'>,
  at: number,
): Product | 'unsupported-item' | 'unknown-item' | 'too-many-targets' {
  if (targetIds.length + removeTargetIds.length === 0) return product;
  const linked = targetIdsOf(product);
  if (removeTargetIds.some((id) => !linked.includes(id))) return 'unknown-item';
  const add = targetIds.map((id) => ({ id }));
  const changed = changeTargets(product, { add, remove: removeTargetIds }, at);
  return changed === 'not-linkable' ? 'unsupported-item' : changed;
}

/** 足した対象を、確かめた形に替える */
const withTargets = (product: Product, added: readonly ContractTarget[]): Product =>
  product.targets && added.length > 0
    ? {
        ...product,
        targets: product.targets.map((each) => added.find(({ id }) => id === each.id) ?? each),
      }
    : product;

/** 同じ URL の説明書を、もう待っているときの、結び付ける保証。新しい URL なら、確かめた後に `attachManual` が入れる */
function withManualWarranty(
  product: Product,
  { manualUrl, manualWarranty }: Pick<ProductChange, 'manualUrl' | 'manualWarranty'>,
  after: Pick<Product, 'warranties'>,
): Product {
  const { manual } = product;
  if (!manual || manualUrl === undefined || manualWarranty === undefined) return product;
  const warrantyId = warrantyIdOf(after, manualWarranty);
  return warrantyId !== undefined && !needsCheck(product, manualUrl)
    ? { ...product, manual: { ...manual, warrantyId } }
    : product;
}

/** 画面の「手放した」「解約した」と「一覧に戻す」と同じにする。渡さなかったものは残す */
function applyDisposal(
  product: Product,
  { disposedOn, disposalNote }: Pick<ProductChange, 'disposedOn' | 'disposalNote'>,
  today: CalendarDate,
): Product | 'future-date' {
  if (disposedOn === undefined) return product;
  if (disposedOn === null) {
    return compact({ ...product, disposedOn: undefined, disposal: undefined }) as Product;
  }
  if (disposedOn > today && disposedOn !== product.disposedOn) return 'future-date';
  // 日のない記録は、前の画面で取り消した残り
  const before = disposalOf(product);
  const note = sameToAgent(disposalNote, before?.note) ?? before?.note;
  const disposal = compact({ ...before, note });
  return compact({
    ...product,
    disposedOn,
    disposal: before || Object.keys(disposal).length > 0 ? disposal : undefined,
  }) as Product;
}

function warrantyOf(
  kind: Kind,
  id: string,
  change: Omit<WarrantyChange, 'id'>,
  found?: Warranty,
): Warranty {
  const { type, name, maker, model, covers, contact, startsOn, ...others } = change;
  const { months, endsOn, noticeDays, ...rest } = others;
  allRead(rest);
  const ends = months === undefined && endsOn === undefined ? found : { months, endsOn };
  const textOf = (given: string | null | undefined, before: string | undefined) =>
    given === null ? undefined : (sameToAgent(given, before) ?? before);
  const warranty = {
    ...found,
    id,
    type: type ?? found?.type,
    name: textOf(name, found?.name),
    maker: textOf(maker, found?.maker),
    model: textOf(model, found?.model),
    covers: textOf(covers, found?.covers),
    contact: textOf(contact, found?.contact),
    startsOn: startsOn === undefined ? found?.startsOn : (startsOn ?? undefined),
    months: ends?.months,
    endsOn: ends?.endsOn,
  } as unknown as Warranty;
  return withNotice(warranty, noticeDays, found && warrantyNotice({ kind }, found));
}

function linkOf(
  id: string,
  { type, name, url, warranty, ...rest }: Omit<LinkChange, 'id'>,
  found: ProductLink | undefined,
  product: Pick<Product, 'warranties'>,
): ProductLink {
  allRead(rest);
  return {
    ...found,
    id,
    type: type ?? found?.type,
    name: sameToAgent(name, found?.name) ?? found?.name,
    url: url === undefined ? found?.url : readLinkUrl(url).url,
    warrantyId:
      warranty === undefined
        ? found?.warrantyId
        : warranty === null
          ? undefined
          : warrantyIdOf(product, warranty),
  } as unknown as ProductLink;
}
