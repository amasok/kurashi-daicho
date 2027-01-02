import { priceShower } from './price-sheets.ts';
import type { AgentToken } from '@torisetsu/crypto';
import {
  accepts,
  addedByAgent,
  type CalendarDate,
  canBeTargetOf,
  type Cancellation,
  checkLink,
  type ContractTarget,
  dateInJapan,
  hasManual,
  isSameName,
  type Kind,
  kindOf,
  type LinkInput,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
  withFormat,
  similarTo,
  targetOf,
  type Warranty,
  type WarrantyType,
  withSitePictureWanted,
  type DollarProblem,
  dollarProblem,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { compact } from './change-items.ts';
import { readTargets } from './contract-targets.ts';
import { openCursor, sealCursor } from './cursor.ts';
import {
  type DeadlineToAdd,
  hasLoanAhead,
  hasUnsupported,
  newEntries,
  withNotice,
  type PaymentToAdd,
} from './entries.ts';
import {
  type AssetRefusal,
  type AssetToAdd,
  holdsAsset,
  type UsdSenOn,
  withNewAsset,
} from './assets.ts';
import { type CareToAdd, newCare, newCareId, shownVehicle } from './care.ts';
import { attachManual, type ManualUrlProblem } from './manual.ts';
import type {
  AddRefusal,
  AgentSession,
  ManualChecker,
  NewProduct,
  ToolDependencies,
  WritingSession,
} from './ports.ts';
import { detailOf, openPage, type ReadRefusal, summaryOf } from './products.ts';
import { sealNotice } from './notice.ts';
import { rateNow, ratesOnDates } from './rates.ts';
import { holdsPurchases, type NewPurchase, type NewStock, withNewPurchase } from './purchases.ts';
import { openAgentName, refusesAssets, sealProduct } from './records.ts';
import { enterToWrite, openVaultKeys, type VaultKeys } from './session.ts';
import { hasWarranties, warrantyIdOf } from './warranty-ref.ts';

/** 形と長さは、もう確かめてある */
export interface ProductToAdd
  extends CareToAdd, Pick<AssetToAdd, 'asset' | 'lots' | 'dividends' | 'benefits'> {
  /** なければ製品 */
  readonly kind?: Kind | undefined;
  readonly name: string;
  readonly nickname?: string | undefined;
  readonly maker?: string | undefined;
  readonly model?: string | undefined;
  /** 設置場所。製品だけ */
  readonly place?: string | undefined;
  readonly purchasedOn?: string | undefined;
  readonly price?: number | undefined;
  /** 購入先。製品と車だけ */
  readonly shop?: string | undefined;
  readonly orderNumber?: string | undefined;
  readonly note?: string | undefined;
  /** 製品の公式サイト。ここでは見に行かない */
  readonly siteUrl?: string | undefined;
  readonly warranties?:
    | readonly {
        readonly type: WarrantyType;
        readonly name?: string | undefined;
        readonly maker?: string | undefined;
        readonly model?: string | undefined;
        readonly covers?: string | undefined;
        readonly contact?: string | undefined;
        readonly startsOn?: string | undefined;
        readonly months?: number | undefined;
        readonly endsOn?: string | undefined;
        readonly noticeDays?: readonly number[] | undefined;
      }[]
    | undefined;
  readonly deadlines?: readonly DeadlineToAdd[] | undefined;
  readonly payments?: readonly PaymentToAdd[] | undefined;
  readonly cancellation?:
    { readonly [Name in keyof Cancellation]: Cancellation[Name] | undefined } | undefined;
  /** 消耗品の、1 回に買う量 */
  readonly standard?: { readonly quantity: number; readonly unit?: string | undefined } | undefined;
  /** 消耗品の、いま家にある量。日付がなければ、日本の今日 */
  readonly stock?: (Omit<NewStock, 'on'> & { readonly on?: string | undefined }) | undefined;
  readonly links?:
    | readonly (Omit<LinkInput, 'warrantyId'> & {
        /** 結び付ける、`warranties` の名前 */
        readonly warranty?: string | undefined;
      })[]
    | undefined;
  /** 契約か消耗品の、対象にするものの ID */
  readonly targetIds?: readonly string[] | undefined;
  /** 説明書の PDF の URL */
  readonly manualUrl?: string | undefined;
  /** その説明書を結び付ける、`warranties` の名前 */
  readonly manualWarranty?: string | undefined;
  /** 似ていても、別のものだと分かっている製品の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
}

type Refusal =
  | Exclude<ReadRefusal, 'not-found' | 'unreadable'>
  /** この種類には入れられない項目 */
  | 'unsupported-item'
  /** 結び付ける保証が、ないか、1 つに決まらない */
  | 'unknown-warranty'
  /** 付ける対象が、使う保管庫の、消していない、対象になれる記録でない。どれが、なぜかは分けない */
  | 'unknown-target'
  /** `manualUrl` のない `manualWarranty` */
  | 'manual-url-required'
  | AssetRefusal
  /** 資産なのに、銘柄の種類がない */
  | 'asset-required'
  | DollarProblem
  | 'too-large'
  | 'busy'
  | 'write-daily-limit'
  | 'account-write-daily-limit'
  | Extract<
      AddRefusal,
      'read-only' | 'view-only' | 'too-many-products' | 'too-many-reminders' | 'storage-full'
    >;
export type AddProductRefusal = Refusal;

type Refused = { readonly refusal: Refusal };
const refuse = (refusal: Refusal): Refused => ({ refusal });

/** 確かめた後にほかの書き込みが挟まったら、増えた分だけを比べ直して、もう 1 度だけ書く */
const MAX_ATTEMPTS = 2;

/**
 * いまある製品と比べ、似たものがなければ 1 つ足す (docs/stage-4.md の「2 重に登録しにくくする」)。
 * 比べ終わらなければ、書かずに続きの `cursor` を返す
 */
export async function addProduct(
  { sessions, products, adder, manuals, rates, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  { cursor, ...input }: ProductToAdd & { readonly cursor?: string | undefined },
) {
  const closed = input.kind === 'asset' ? refusesAssets(uncounted) : undefined;
  if (closed) return refuse(closed);
  // 引数の間違いなので、回数に数えない
  if (hasUnsupported(input.kind ?? 'product', input)) return refuse('unsupported-item');
  if (input.manualWarranty !== undefined && input.manualUrl === undefined) {
    return refuse('manual-url-required');
  }
  const linked = [...(input.links ?? []).map(({ warranty }) => warranty), input.manualWarranty];
  if (!hasWarranties({ warranties: withIds(input.warranties) }, linked)) {
    return refuse('unknown-warranty');
  }
  const at = now();
  const today = dateInJapan(at);
  if (input.stock?.on !== undefined && input.stock.on > today) return refuse('future-date');
  if (hasLoanAhead(input.payments, today)) return refuse('future-date');
  const { kind = 'product', payments } = input;
  const wrong = dollarProblem({ kind, ...newEntries(kind, [], payments, today) });
  if (wrong) return refuse(wrong);
  if (input.kind === 'asset') {
    if (!input.asset) return refuse('asset-required');
    const entered = newProduct(input, at);
    if (typeof entered === 'string') return refuse(entered);
  }
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;

  const keys = await openVaultKeys(session, token);
  const asked = queryOf(input);
  const start = cursor === undefined ? 0 : await openCursor(session, keys.current, cursor, asked);
  if (start === undefined) return refuse('cursor-mismatch');

  const isSimilar = similarTo({
    name: input.name,
    ...(input.model !== undefined && { model: input.model }),
  });
  const { lots = [] } = input;
  const { code, currency } = input.asset ?? {};
  const isUsd = currency === 'usd';
  /** 名前が違っても、証券コードが同じなら、同じ銘柄 */
  const isSameCode = ({ asset }: Pick<Product, 'asset'>) =>
    code != null && asset?.code !== undefined && isSameName(asset.code, code);
  const known = new Set(input.notDuplicateOf);
  let after = start;
  let unreadable = 0;
  let sealed: Awaited<ReturnType<typeof sealNew>> | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const page = await products.page(session, after, at);
    if (!page) return refuse(await sessions.whyClosed(session, at));
    const opened = await openPage(session, keys, page.products, today, ['asset']);
    unreadable += opened.filter(({ product }) => !product).length;
    const similar = opened.flatMap(({ sealed: found, product }) =>
      product && !known.has(found.id) && (isSimilar(product) || isSameCode(product))
        ? [{ sealed: found, product }]
        : [],
    );
    if (similar.length > 0) {
      const alike = similar.map(({ product }) => product);
      const show = await priceShower(products, session, keys, alike, at);
      return {
        status: 'similar',
        similar: similar.map(({ sealed: { id, version }, product }) =>
          summaryOf({ id, version }, show(id, product), today),
        ),
        unreadable,
      } as const;
    }
    const last = page.products.at(-1);
    if (page.more && last) {
      const next = await sealCursor(session, keys.current, last.change, asked);
      return { status: 'unfinished', cursor: next, unreadable } as const;
    }

    if (!sealed) {
      // 比べるために開いたばかりのものは、もう一度開かない (docs/stage-4.md の「CPU」)
      const seen = new Map(
        opened.flatMap(({ sealed: { id }, product }) =>
          product && canBeTargetOf(kind, product) ? [[id, targetOf(id, product)] as const] : [],
        ),
      );
      const wanted = [...new Set(input.targetIds)];
      const ids = wanted.filter((id) => !seen.has(id));
      const read = await readTargets(products, session, keys, { from: kind, ids }, at);
      if (!read) return refuse(await sessions.whyClosed(session, at));
      if (read === 'unknown-target') return refuse(read);
      for (const target of read) seen.set(target.id, target);
      // 外を見に行くのは、書くと決まってから、1 度だけ
      sealed = await sealNew(session, token, keys, input, manuals, at, {
        targets: wanted.flatMap((id) => seen.get(id) ?? []),
        usdSenOn: await ratesOnDates(rates, isUsd ? lots.map(({ boughtOn }) => boughtOn) : []),
      });
    }
    if (!sealed.fits) return refuse('too-large');
    const outcome = await insert({ sessions, adder }, session, sealed, page.latest, at);
    if (typeof outcome === 'object') return outcome;
    if (outcome === 'done') {
      const { productId, product, manualProblem } = sealed;
      return {
        status: 'added',
        product: detailOf(
          { id: productId, version: 1 },
          product,
          today,
          await rateNow(rates, [product], today),
        ),
        manualProblem,
        unreadable,
      } as const;
    }
    after = page.latest;
  }
  return refuse('busy');
}

/** 比べた後に保管庫が変わっていなければ書く。変わっていたら 'vault-changed' */
export async function insert(
  { sessions, adder }: Pick<ToolDependencies, 'sessions' | 'adder'>,
  session: WritingSession,
  { productId, writeId, record, notice }: Awaited<ReturnType<typeof sealAdded>>,
  compared: number,
  at: number,
  signal?: NewProduct['signal'],
): Promise<'done' | 'vault-changed' | Refused> {
  const outcome = await adder.add(
    { ...session, notice },
    { productId, writeId, record, compared, signal },
    at,
  );
  switch (outcome) {
    case 'done':
    case 'vault-changed':
      return outcome;
    case 'daily-limit':
      return refuse('write-daily-limit');
    case 'account-daily-limit':
      return refuse('account-write-daily-limit');
    case 'unauthenticated':
      return refuse(await sessions.whyClosed(session, at));
    case 'read-only':
    case 'view-only':
    case 'too-many-products':
    case 'too-many-reminders':
    case 'storage-full':
      return refuse(outcome);
    default:
      throw new Error('unexpected refusal');
  }
}

/** `cursor` を結び付ける引数。書いた順番が違っても、同じ中身なら同じになる */
const queryOf = (input: ProductToAdd): readonly unknown[] => {
  const { name, nickname, maker, model, purchasedOn, price, note, siteUrl } = input;
  const { warranties = [], links = [], manualUrl, notDuplicateOf = [] } = input;
  const { web, url, phone, fee, note: cancellationNote } = input.cancellation ?? {};
  return [
    'add_product',
    ...[name, nickname, maker, model, purchasedOn, price, note, siteUrl],
    // 名前も結び付きもなければ、前の版が渡した cursor と同じ並びにする
    warranties.map(({ type, startsOn, months, endsOn, name: label, maker: by, ...others }) => {
      const { model: number, covers, contact, noticeDays } = others;
      return [
        ...[type, startsOn, months, endsOn],
        ...([label, by, number].some((text) => text !== undefined) ? [label, by, number] : []),
        ...whenGiven({ covers, contact, noticeDays }),
      ];
    }),
    links.map(({ type, name: label, url, warranty }) => [
      ...[type, label, url],
      ...(warranty === undefined ? [] : [warranty]),
    ]),
    manualUrl,
    [...notDuplicateOf].sort(),
    input.kind,
    (input.deadlines ?? []).map(({ name: label, action, dueOn, months, noticeDays }) => [
      ...[label, action, dueOn, months],
      ...whenGiven({ noticeDays }),
    ]),
    (input.payments ?? []).map(({ name: label, amount, currency, every, startsOn, loan }) => [
      ...[label, amount, every, startsOn],
      ...(currency === 'usd' ? [currency] : []),
      // ドルでもローンでもなければ、前の版が渡した cursor と同じ並びにする
      ...(loan ? [loan.balance, loan.on, loan.ratePercent] : []),
    ]),
    [web, url, phone, fee, cancellationNote],
    [input.standard?.quantity, input.standard?.unit],
    (input.care ?? []).map((task) => [task.name, task.every, task.unit, task.distance]),
    shownVehicle(input.vehicle ?? {}),
    [input.stock?.quantity, input.stock?.unit, input.stock?.on],
    input.place,
    ...(input.manualWarranty === undefined ? [] : [{ manualWarranty: input.manualWarranty }]),
    // 対象も、なければ前の版と同じ並びにする
    ...(input.targetIds?.length ? [{ targetIds: [...input.targetIds].sort() }] : []),
    ...whenGiven({ shop: input.shop, orderNumber: input.orderNumber }),
    // 資産でなければ、前の版が渡した cursor と同じ並びにする
    ...(input.kind === 'asset' ? [assetQueryOf(input)] : []),
  ];
};

/** 後の版で足した引数。どれも渡していなければ、前の版が渡した cursor と同じ並びにする */
const whenGiven = (given: object): readonly object[] => {
  const entered = compact(given);
  return Object.keys(entered).length > 0 ? [entered] : [];
};

const assetQueryOf = ({ asset, lots = [], dividends, benefits = [] }: ProductToAdd) => [
  ...[asset?.type, asset?.code, asset?.sector, asset?.region, asset?.purity],
  ...[asset?.highDividend, asset?.payoutRatio, asset?.profile],
  lots.map(({ holder, account, wrapper, quantity, weight, cost, boughtOn, shop, split }) => [
    ...[holder, account, wrapper, quantity, weight, cost, boughtOn, shop],
    split && [split.on, split.weight, split.quantity, split.into, split.shop, split.fee],
  ]),
  dividends?.map(({ amount, month, holdUntil }) => [amount, month, holdUntil]),
  // 債券でなければ、前の版が渡した cursor と同じ並びにする
  ...(asset?.bond
    ? [
        [asset.bond.ratePercent, asset.bond.interestMonths, asset.bond.maturesOn],
        [asset.bond.retail, asset.bond.floating],
      ]
    : []),
  // 現金・預金と MMF でなければ、前の版と同じ並びにする
  ...(asset?.type === 'cash' ? [[asset.holder, asset.balance, asset.balanceOn]] : []),
  ...(asset?.type === 'mmf'
    ? [[asset.holder, asset.balance, asset.balanceOn, asset.yieldPercent, asset.paidYen]]
    : []),
  // 円なら、前の版と同じ並びにする
  ...(asset?.cheapCoin ? [asset.cheapCoin] : []),
  ...(asset?.currency === 'usd' ? [[asset.currency, lots.map(({ usdRate }) => usdRate)]] : []),
  // 優待も、なければ前の版と同じ並びにする
  ...(benefits.length > 0
    ? [
        benefits.map(({ name, kind, months, steps, spend, cap, unused, note }) => [
          ...[name, kind, months, steps?.map(({ quantity, value }) => [quantity, value])],
          ...[spend, cap, unused, note],
        ]),
      ]
    : []),
];

/**
 * 新しい記録を作って暗号化する。ID は、どれもここで作る
 * @param purchase 消耗品の、1 回目の買った記録
 * @param targets 確かめてある対象
 * @param usdSenOn ドル建ての、買った日のレートを引く
 */
export async function sealNew(
  session: WritingSession,
  token: AgentToken,
  keys: VaultKeys,
  input: ProductToAdd,
  manuals: ManualChecker,
  at: number,
  {
    purchase,
    targets = [],
    usdSenOn,
  }: {
    readonly purchase?: NewPurchase | undefined;
    readonly targets?: readonly ContractTarget[];
    readonly usdSenOn?: UsdSenOn;
  } = {},
) {
  const made = newProduct(input, at, usdSenOn);
  // 書く前に、もう確かめてある
  if (typeof made === 'string') throw new Error('invalid asset');
  const { product: entered, problem: manualProblem } = await withManual(
    manuals,
    withFirstPurchase({ ...made, ...(targets.length > 0 && { targets }) }, purchase),
    input,
  );
  return { ...(await sealAdded(session, token, keys, entered, at)), manualProblem };
}

/** エージェントの印を付けて、新しい記録として暗号化する */
export async function sealAdded(
  session: WritingSession,
  token: AgentToken,
  keys: VaultKeys,
  entered: Product,
  at: number,
) {
  const productId = crypto.randomUUID();
  const name = await openAgentName(session, token, keys);
  const by = session.isShared ? session.accountId : undefined;
  const product = readable(addedByAgent(entered, name, at, by));
  const target = { id: productId, version: 1 };
  const sealed = await sealProduct(session, keys.current, target, product, undefined);
  const notice = await sealNotice(session, keys.current, 'add', name, product);
  return { ...sealed, productId, writeId: crypto.randomUUID(), product, notice };
}

function withFirstPurchase(product: Product, purchase: NewPurchase | undefined): Product {
  const added = purchase ? withNewPurchase(product, crypto.randomUUID(), purchase) : product;
  if (typeof added === 'string') throw new Error('invalid purchase');
  return added;
}

/** 説明書のリンクも一緒に渡されたら、リンクだけを残す */
async function withManual(
  manuals: ManualChecker,
  product: Product,
  { manualUrl, manualWarranty }: Pick<ProductToAdd, 'manualUrl' | 'manualWarranty'>,
): Promise<{ readonly product: Product; readonly problem?: ManualUrlProblem }> {
  if (!accepts(kindOf(product), 'documents')) return { product };
  if (hasManual(product)) {
    return { product, ...(manualUrl !== undefined && { problem: 'already_attached' }) };
  }
  // 消耗品と資産の説明書は、探してもらわない
  const waiting =
    holdsPurchases(product) || holdsAsset(product)
      ? product
      : { ...product, manual: { status: 'not-found' } };
  if (manualUrl === undefined) return { product: waiting };
  const warrantyId = manualWarranty && warrantyIdOf(product, manualWarranty);
  return attachManual(manuals, waiting, manualUrl, warrantyId);
}

function newProduct(input: ProductToAdd, at: number, usdSenOn?: UsdSenOn): Product | AssetRefusal {
  // 説明書は `withManual` が、対象と似たものの ID は `addProduct` が使う
  const own: Omit<ProductToAdd, 'manualUrl' | 'manualWarranty' | 'targetIds' | 'notDuplicateOf'> =
    input;
  const { name, nickname, maker, model, place, purchasedOn, price, note, siteUrl, ...bought } = own;
  const { shop, orderNumber, ...items } = bought;
  const { kind = 'product', deadlines, payments, standard, stock, ...others } = items;
  const { warranties: newWarranties, links: newLinks, care, vehicle, ...left } = others;
  const { cancellation: howToCancel = {}, ...assets } = left;
  const { asset, lots, dividends, benefits, ...rest } = assets;
  allRead(rest);
  const warranties = withIds(newWarranties);
  const links = (newLinks ?? []).flatMap(({ type, name: linkName, url, warranty, ...unread }) => {
    allRead(unread);
    const link = checkLink({ type, name: linkName, url });
    const warrantyId = warranty && warrantyIdOf({ warranties }, warranty);
    return link ? [{ ...link, ...(warrantyId && { warrantyId }) }] : [];
  });
  const today = dateInJapan(at);
  const cancellation = compact(howToCancel);
  const product = {
    format: PRODUCT_FORMAT,
    kind: kind === 'product' ? undefined : kind,
    ...{ name, nickname, maker, model, place, price, shop, orderNumber, note, siteUrl },
    purchasedOn: purchasedOn as CalendarDate | undefined,
    warranties,
    ...newEntries(kind, deadlines, payments, today),
    standard: standard && usualOf(standard),
    // 大きさは、暗号にした後に確かめる
    stocks: stock && [firstStock(stock, today, standard)],
    ...newCare({ care, vehicle }),
    cancellation: Object.keys(cancellation).length > 0 ? cancellation : undefined,
    documents: [],
    links:
      links.length > 0 ? links.map((link) => ({ id: crypto.randomUUID(), ...link })) : undefined,
    editedAt: at,
  } as unknown as Product;
  const made = withSitePictureWanted(withFormat(product), crypto.randomUUID());
  if (kind !== 'asset') return made;
  return withNewAsset(made, { asset, lots, dividends, benefits }, today, at, usdSenOn);
}

const withIds = (warranties: ProductToAdd['warranties'] = []): readonly Warranty[] =>
  warranties.map(({ type, name, maker, model, covers, contact, startsOn, ...others }) => {
    const { months, endsOn, noticeDays, ...rest } = others;
    allRead(rest);
    const given = { type, name, maker, model, covers, contact, startsOn, months, endsOn };
    const warranty = { id: crypto.randomUUID(), ...given } as unknown as Warranty;
    return withNotice(warranty, noticeDays, undefined);
  });

const usualOf = ({ quantity, unit, ...rest }: NonNullable<ProductToAdd['standard']>) => {
  allRead(rest);
  return { quantity, unit };
};

/** いま家にある量。単位がなければ、いつも買う量の単位にする */
function firstStock(
  { on, quantity, unit, ...rest }: NonNullable<ProductToAdd['stock']>,
  today: CalendarDate,
  standard: ProductToAdd['standard'],
) {
  allRead(rest);
  return { id: newCareId(), on: on ?? today, quantity, unit: unit ?? standard?.unit };
}

/** 読めない記録を書くと、どの端末でも開けなくなる。渡さなかった項目も、ここでなくなる */
function readable(product: Product): Product {
  const parsed = parseProduct(JSON.stringify(product));
  if (parsed.status !== 'editable') throw new Error('invalid product');
  return parsed.product;
}
