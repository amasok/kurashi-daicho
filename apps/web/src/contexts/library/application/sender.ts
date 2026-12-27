import { filesInUse } from '@torisetsu/domain/library';
import { written } from './held.ts';
import {
  advancePending,
  decide,
  isPending,
  refuse,
  rewrite,
  unstart,
  withoutPending,
} from './outbox.ts';
import {
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  type ProductState,
  type ProductWrite,
  type RefusedCode,
} from './ports.ts';
import { editable, latestOf, type Shelf, type Shown } from './shelf.ts';

const DAY = 24 * 60 * 60_000;
/** サーバーが送信の ID を残す 90 日より、少し短くする。端末とサーバーの時計がずれていても、越えないため */
const WRITE_ID_LIFETIME = 89 * DAY;
/** 1 つの製品を、続けて送り直す回数。ほかの端末が書き続けていたら、次の機会にする */
const MAX_ATTEMPTS = 5;

/** ほかの製品も同じ理由で失敗するので、続きは次の機会にする */
const STOPS: readonly LibraryErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'closed',
  'unauthenticated',
  'read-only',
];
const REFUSALS: readonly LibraryErrorCode[] = ['too-many-products', 'storage-full', 'rejected'];

export interface SenderPorts {
  readonly api: Pick<LibraryApi, 'put'>;
  readonly now: () => number;
  /** サーバーの、いまの記録を受け取る。失敗は LibraryError */
  readonly receive: () => Promise<void>;
  /** 待っている間に閉じたら false になる */
  readonly current: () => boolean;
}

export interface Sent {
  readonly wrote: boolean;
  /** 送れなかった理由。待てば送れるかもしれないものだけ */
  readonly problem: LibraryErrorCode | null;
}

/** 送れるものを、製品ごとに 1 つずつ送る。1 つが止まっても次へ進む */
export async function sendPending(shelf: Shelf, ports: SenderPorts): Promise<Sent> {
  const result = { wrote: false };
  let problem: LibraryErrorCode | null = null;
  /** 1 日の上限に達した。消すことだけは、まだできる */
  let limited = false;
  if (!shelf.position()) {
    // はじめて開いてから、まだ 1 度も受け取れていない
    try {
      await ports.receive();
    } catch (error) {
      return { ...result, problem: codeOf(error) };
    }
  }
  const waiting = [...shelf.products().values()].filter(isPending).map(({ id }) => id);
  for (const id of waiting) {
    if (limited && !isRemoval(shelf.products().get(id))) continue;
    try {
      await sendProduct(shelf, id, ports, result);
    } catch (error) {
      const code = codeOf(error);
      limited ||= code === 'daily-limit';
      const stops = STOPS.includes(code);
      problem = limited && !stops ? 'daily-limit' : code;
      if (stops) break;
    }
    if (!ports.current()) break;
  }
  return { ...result, problem };
}

const isRemoval = (shown: Shown | undefined): boolean =>
  shown !== undefined && latestOf(shown)?.product.deletedAt !== undefined;

const codeOf = (error: unknown): LibraryErrorCode =>
  error instanceof LibraryError ? error.code : 'trouble';

/** @param result 書けたら `wrote` を true にする。その後で失敗しても、書けたことは伝わる */
async function sendProduct(
  shelf: Shelf,
  id: string,
  { api, now, receive, current }: SenderPorts,
  result: { wrote: boolean },
): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS && current(); attempt += 1) {
    const started = await startSending(shelf, id, now);
    if (!started || !current()) return;
    const { write, isFirst } = started;
    try {
      await api.put(shelf.vault.id, write);
    } catch (error) {
      const code = codeOf(error);
      if (code === 'version-conflict') {
        // 同じ送信の ID では書けていないと分かった
        await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        await receive();
      } else if (code === 'generation-changed') {
        // はじめて送ったものなら、書けていないことがはっきりしている
        if (isFirst) await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        await receive();
      } else if (REFUSALS.includes(code)) {
        await setAside(shelf, write, code as RefusedCode);
      } else if (code === 'daily-limit' && isRemoval(shelf.products().get(id)) && !write.deleted) {
        // 書けていないと分かった。後から消したので、消すことだけを送る
        await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
      } else {
        throw error;
      }
      continue;
    }
    // 端末から消せなければ、同じものを送り続けないように、間を空ける
    if (!(await finish(shelf, write, now()))) throw new LibraryError('trouble');
    result.wrote = true;
  }
  // ほかの端末が書き続けている。間を空けて、また送る
  if (current()) throw new LibraryError('trouble');
}

/**
 * 送る形を決めて、送り始めた印を端末に書く。書けなければ送らない
 * @returns 送るものがないか、人が選ぶのを待っていれば null。`isFirst` は、前に 1 度も送っていない
 */
async function startSending(
  shelf: Shelf,
  id: string,
  now: () => number,
): Promise<{ write: ProductWrite; isFirst: boolean } | null> {
  let found: { write: ProductWrite; isFirst: boolean } | null = null;
  const outcome = await shelf.change(
    [id],
    async ({ position, products }) => {
      found = null;
      const before = products.get(id);
      if (!before?.pending || before.pending.refused || !position) return null;
      const { generation } = position;
      const { started } = before.pending;
      let shown = before;
      // 時計が戻っていたときも、たった長さは分からない
      if (started && Math.abs(now() - started.at) >= WRITE_ID_LIFETIME) {
        shown = await unstart(shelf.vault, before, { review: true });
      }
      const decision = decide(shown, position.complete);
      if (decision.step === 'settled') shown = withoutPending(shown);
      if (decision.step === 'rewrite') {
        shown = await rewrite(shelf.vault, shown, decision.product);
      }
      const { pending } = shown;
      const product = editable(shown.contents.mine);
      const ready = decision.step === 'send' || decision.step === 'rewrite';
      if (!ready || !product || !pending || pending.refused)
        return shown === before ? null : { put: [shown] };
      // 開けなかった控えなどが残っていて、前の世代のまま。受け取り直すまで送らない
      if (pending.started && pending.started.generation !== generation) return null;
      const { base, mine } = pending;
      const write = {
        productId: id,
        generation,
        writeId: mine.writeId,
        baseVersion: base?.version ?? 0,
        keyVersion: mine.keyVersion,
        record: mine.record,
        fileIds: filesInUse(product).map((file) => file.id),
        deleted: product.deletedAt !== undefined,
      };
      found = { write, isFirst: !pending.started };
      if (pending.started) return null;
      const revision = crypto.randomUUID();
      return {
        put: [{ ...shown, pending: { ...pending, revision, started: { at: now(), generation } } }],
      };
    },
    { mustKeep: true },
  );
  return outcome === 'done' ? found : null;
}

/**
 * 書けた。消すのは、その送信の ID の分だけ
 * @returns 端末に書けなければ false
 */
async function finish(shelf: Shelf, write: ProductWrite, now: number): Promise<boolean> {
  const { productId: id, generation, baseVersion, keyVersion, record, deleted } = write;
  const state: ProductState = {
    ...{ id, version: baseVersion + 1, change: 0, changedAt: now },
    ...{ keyVersion, record, deletedAt: deleted ? now : null },
  };
  const finished = await changeSent(
    shelf,
    write,
    (shown) => {
      const held = written(shown, generation, state);
      const { contents } = shown;
      const copy = held === shown ? contents.copy : contents.mine;
      return advancePending({ ...held, contents: { ...contents, copy } }, generation);
    },
    { mustKeep: true },
  );
  if (finished) return true;
  // 空きがなくて控えを置けなくても、送り終えたものは消せる。控えは、次に受け取る
  let isLast = false;
  const removed = await changeSent(
    shelf,
    write,
    (shown) => {
      isLast = !shown.pending?.next;
      return isLast ? withoutPending(shown) : shown;
    },
    { mustKeep: true },
  );
  return removed && isLast;
}

/** 送り直しても変わらない。「次」があれば、そちらを試す */
async function setAside(shelf: Shelf, write: ProductWrite, code: RefusedCode): Promise<void> {
  await changeSent(shelf, write, async (shown) => {
    const next = await unstart(shelf.vault, shown);
    return shown.pending?.next ? next : refuse(next, code);
  });
}

/**
 * 送ったものが、まだそのまま残っているときだけ変える
 * @returns 端末に書けなければ false
 */
async function changeSent(
  shelf: Shelf,
  { productId, writeId, generation }: ProductWrite,
  change: (shown: Shown) => Shown | Promise<Shown>,
  options?: { mustKeep?: boolean },
): Promise<boolean> {
  const outcome = await shelf.change(
    [productId],
    async ({ position, products }) => {
      const shown = products.get(productId);
      if (!shown?.pending?.started || shown.pending.mine.writeId !== writeId) return null;
      if (position?.generation !== generation) return null;
      return { put: [await change(shown)] };
    },
    options,
  );
  return outcome !== 'failed';
}
