import {
  filesInUse,
  kindOf,
  type Product,
  type ProductFile,
  replaceFiles,
} from '@torisetsu/domain/library';
import { readSignalSchedule } from '@torisetsu/domain/reminder';
import { chunksOf, type FileShelf, toUnsent, UnreadableFile } from './files.ts';
import { written } from './held.ts';
import {
  advancePending,
  decide,
  enqueue,
  isPending,
  isReadable,
  refuse,
  reseal,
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
  type SignalPort,
  type UnsentFile,
} from './ports.ts';
import { editable, latestOf, type Shelf, type Shown } from './shelf.ts';

const DAY = 24 * 60 * 60_000;
/** サーバーが送信の ID を残す 90 日より、少し短くする。端末とサーバーの時計がずれていても、越えないため */
const WRITE_ID_LIFETIME = 89 * DAY;
/** 1 つの製品を、続けて送り直す回数。ほかの端末が書き続けていたら、次の機会にする */
const MAX_ATTEMPTS = 5;

/** 同じ保管庫のほかの製品も同じ理由で失敗するので、続きは次の機会にする */
const STOPS: readonly LibraryErrorCode[] = [
  'unreachable',
  'too-many-requests',
  'closed',
  'unauthenticated',
  'read-only',
  'vault-key-changed',
];
const REFUSALS: readonly LibraryErrorCode[] = [
  'too-many-products',
  'too-many-reminders',
  'storage-full',
  'file-storage-full',
  'rejected',
  'view-only',
];
/** 同じファイルのままでは送れない。新しい ID と鍵で暗号化し直す */
const RENEWALS: readonly LibraryErrorCode[] = ['file-missing', 'file-id-taken', 'files-missing'];

/** 送っているファイルの、進み具合 */
export interface Progress {
  /** 製品の ID */
  readonly id: string;
  /** この製品で、これから送るファイルの数 */
  readonly files: number;
  /** そのうち、送り終わった数 */
  readonly done: number;
}

/** もう手元にも残っていないので外した書類 */
export interface LostDocument {
  readonly product: string;
  readonly document: string;
}

export interface SenderPorts {
  readonly api: Pick<LibraryApi, 'put' | 'registerFile' | 'arrivedChunks' | 'putChunk'>;
  readonly signals: SignalPort;
  readonly files: FileShelf;
  /** 前に写真を送れなかったので、間を空けている。写真を待つ製品は送らない */
  readonly holdsFiles: boolean;
  /** 写真を送れなかった製品の ID。古く失敗した順。同じ製品で止まり続けないように、後に回す */
  readonly failedFiles: readonly string[];
  readonly progress: (progress: Progress | null) => void;
  readonly lost: (documents: readonly LostDocument[]) => void;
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
  /** 写真を送れなかった理由。失敗も R2 の回数に数えるので、続けて試さない */
  readonly filesProblem: LibraryErrorCode | null;
  /** 写真を送れなかった製品の ID */
  readonly failedAt: string | null;
  /** 写真を待っていて、送らなかった製品がある */
  readonly skipped: boolean;
}

/** 送れるものを、製品ごとに 1 つずつ送る。1 つが止まっても次へ進む */
export async function sendPending(shelf: Shelf, ports: SenderPorts): Promise<Sent> {
  const result = { wrote: false };
  let problem: LibraryErrorCode | null = null;
  /** 1 日の上限に達した。消すことだけは、まだできる */
  let limited = false;
  /** 合図を付けたものだけが、1 日の上限に達したかもしれない。ほかの記録は、まだ送れる */
  let signalsLimited = false;
  let filesProblem: LibraryErrorCode | null = null;
  let failedAt: string | null = null;
  let skipped = false;
  if (!shelf.position()) {
    // はじめて開いてから、まだ 1 度も受け取れていない
    try {
      await ports.receive();
    } catch (error) {
      return { ...result, problem: codeOf(error), filesProblem, failedAt, skipped };
    }
  }
  const waiting = [...shelf.products().values()]
    .filter(isPending)
    .map(({ id }) => id)
    .sort((a, b) => ports.failedFiles.indexOf(a) - ports.failedFiles.indexOf(b));
  for (const id of waiting) {
    const shown = shelf.products().get(id);
    if ((limited || (signalsLimited && isTodo(shown))) && !isRemoval(shown)) continue;
    if ((ports.holdsFiles || filesProblem) && hasFiles(shown)) {
      skipped = true;
      continue;
    }
    try {
      await sendProduct(shelf, id, ports, result);
    } catch (error) {
      const code = codeOf(error);
      const stops = STOPS.includes(code);
      // 端末を読めないだけなら、R2 は呼んでいない。ほかの製品の写真は送る
      const isUpload =
        !(error instanceof UnreadableFile) &&
        (error instanceof UploadStopped ||
          (code === 'trouble' && hasFiles(shelf.products().get(id))));
      if (isUpload) {
        filesProblem = code;
        failedAt = id;
      } else {
        if (code === 'daily-limit') {
          if (isTodo(shelf.products().get(id))) signalsLimited = true;
          else limited = true;
        }
        problem = (limited || signalsLimited) && !stops ? 'daily-limit' : code;
      }
      if (stops) break;
    }
    if (!ports.current()) break;
  }
  return { ...result, problem, filesProblem, failedAt, skipped };
}

/** 製品ではなく、ファイルを送れなかった */
class UploadStopped extends LibraryError {}

const hasFiles = (shown: Shown | undefined): boolean => (shown?.pending?.files.length ?? 0) > 0;

const isRemoval = (shown: Shown | undefined): boolean =>
  shown !== undefined && latestOf(shown)?.product.deletedAt !== undefined;

const isTodo = (shown: Shown | undefined): boolean => {
  const product = shown && latestOf(shown)?.product;
  return product !== undefined && kindOf(product) === 'todo';
};

const codeOf = (error: unknown): LibraryErrorCode =>
  error instanceof LibraryError ? error.code : 'trouble';

/** @param result 書けたら `wrote` を true にする。その後で失敗しても、書けたことは伝わる */
async function sendProduct(
  shelf: Shelf,
  id: string,
  ports: SenderPorts,
  result: { wrote: boolean },
): Promise<void> {
  const { api, now, receive, current, signals } = ports;
  /** 合図を断られた。外して送る */
  let isRefused = false;
  /** 届いたことを確かめたファイル */
  const arrived = new Set<string>();
  let attempt = 0;
  while (attempt < MAX_ATTEMPTS && current()) {
    // 送り始めた印を付ける前に聞く。聞けなければ、まだ何も送っていないままにする。
    // 消したものを、送っている間に戻すことがあるので、毎回決める
    const before = shelf.products().get(id);
    const withSignal =
      !isRefused && isTodo(before) && !isRemoval(before) && (await signals.accepts());
    const started = await startSending(shelf, id, now, arrived);
    if (!started || !current()) return;
    if ('files' in started) {
      const sent = await sendFiles(shelf, id, started.files, ports);
      // やめたか、送れない理由があって形を変えた。数えておき、いつまでも繰り返さない
      if (sent) for (const file of started.files) arrived.add(file.id);
      else attempt += 1;
      continue;
    }
    attempt += 1;
    const { isFirst } = started;
    const { signal, ...unsigned } = started.write;
    const write: ProductWrite = withSignal && signal ? { ...unsigned, signal } : unsigned;
    try {
      await api.put(shelf.vault.id, write);
    } catch (error) {
      const code = codeOf(error);
      if (write.signal && (code === 'signal-unavailable' || code === 'rejected')) {
        // 切か、1 つ前の Worker。記録は脇に置かず、合図を外して、同じ送信の ID で送り直す
        isRefused = true;
        if (code === 'signal-unavailable') signals.unavailable();
      } else if (code === 'version-conflict') {
        // 同じ送信の ID では書けていないと分かった
        await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        await receive();
      } else if (code === 'generation-changed') {
        // はじめて送ったものなら、書けていないことがはっきりしている
        if (isFirst) await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        await receive();
      } else if (code === 'vault-key-changed') {
        // サーバーは先に送信の ID を見るので、前に送った分も書けていない
        await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        // 新しい鍵をまだ持っていない。脇には置かず、受け取るのを待つ
        if (shelf.vault.keyVersion <= write.keyVersion) throw error;
      } else if (code === 'files-missing' || code === 'files-incomplete') {
        const { fileIds } = error as LibraryError;
        // 直しようがないものを、同じ形で送り続けない
        if (!fileIds.some((fileId) => write.fileIds.includes(fileId))) throw error;
        await changeSent(shelf, write, (shown) => unstart(shelf.vault, shown));
        const unsent = shelf.products().get(id)?.pending?.files ?? [];
        const resendable = (fileId: string) =>
          code === 'files-incomplete' && unsent.some((file) => file.id === fileId);
        for (const fileId of fileIds) arrived.delete(fileId);
        await renewFiles(
          shelf,
          id,
          fileIds.filter((fileId) => !resendable(fileId)),
          ports,
        );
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
    if (write.signal ?? write.deleted) {
      signals.written(shelf.vault.id, id, write.signal ?? null);
    }
  }
  // ほかの端末が書き続けている。間を空けて、また送る
  if (current()) throw new LibraryError('trouble');
}

/**
 * 記録より先に、ファイルを送る。前に途中で切れていれば、残りの断片だけを送る
 * @returns すべて届いたら true。やめたか、送れない形だったので変えたなら false
 */
async function sendFiles(
  shelf: Shelf,
  id: string,
  files: readonly UnsentFile[],
  ports: SenderPorts,
): Promise<boolean> {
  const { api, current, progress } = ports;
  const isWanted = (file: UnsentFile) =>
    current() &&
    (shelf
      .products()
      .get(id)
      ?.pending?.files.some((found) => found.id === file.id) ??
      false);
  try {
    for (const [done, file] of files.entries()) {
      progress({ id, files: files.length, done });
      try {
        if (!isWanted(file)) return false;
        await api.registerFile(shelf.vault.id, file);
        const arrived = await api.arrivedChunks(file.id);
        for (let index = 0; index < chunksOf(file); index += 1) {
          if (arrived.includes(index)) continue;
          if (!isWanted(file)) return false;
          const chunk = await ports.files.chunk(file.id, index);
          if (!chunk) {
            await refuseFiles(shelf, id, file, 'file-lost');
            return false;
          }
          await api.putChunk(file.id, index, chunk);
        }
      } catch (error) {
        const code = codeOf(error);
        if (RENEWALS.includes(code)) {
          // やめた後に、サーバーからも消えていた
          if (isWanted(file)) await renewFiles(shelf, id, [file.id], ports);
          return false;
        }
        if (REFUSALS.includes(code)) {
          await refuseFiles(shelf, id, file, code as RefusedCode);
          return false;
        }
        throw error;
      }
    }
    return true;
  } catch (error) {
    throw error instanceof UnreadableFile ? error : new UploadStopped(codeOf(error));
  } finally {
    progress(null);
  }
}

/** ファイルを送れない理由があるので、製品ごと脇に置いて、人に見せる */
async function refuseFiles(
  shelf: Shelf,
  id: string,
  file: UnsentFile,
  code: RefusedCode,
): Promise<void> {
  const outcome = await shelf.change([id], ({ products }) => {
    const shown = products.get(id);
    const isWaiting = shown?.pending?.files.some((found) => found.id === file.id) ?? false;
    const put = shown && isWaiting && !shown.pending?.started ? [refuse(shown, code)] : [];
    return Promise.resolve({ put });
  });
  if (outcome === 'failed') throw new LibraryError('trouble');
}

/**
 * サーバーにないファイルを、端末にある断片から、新しい ID と鍵で暗号化し直す。
 * 端末にもなければ、そのファイルを書類から外して、残りを送れるようにする
 */
async function renewFiles(
  shelf: Shelf,
  id: string,
  fileIds: readonly string[],
  { files, lost }: Pick<SenderPorts, 'files' | 'lost'>,
): Promise<void> {
  if (fileIds.length === 0) return;
  const latest = (shown: Shown | undefined) => (shown ? editable(latestOf(shown)) : null);
  const found = latest(shelf.products().get(id))?.documents.flatMap((document) => document.files);
  const replaced = new Map<string, ProductFile | null>();
  for (const file of found ?? []) {
    if (!fileIds.includes(file.id) || replaced.has(file.id)) continue;
    const plain = await files.open(file);
    const fresh = plain && (await files.seal(plain, file));
    // 開けたのに置けないのは、空きがないため。書類を外さずに、次の機会を待つ
    if (plain && !fresh) throw new LibraryError('trouble');
    replaced.set(file.id, fresh);
  }
  const added = [...replaced.values()].flatMap((file) => file ?? []);
  const before: { product: Product | null; isRefused: boolean } = {
    product: null,
    isRefused: false,
  };
  const outcome = await shelf.change(
    [id],
    async ({ products }) => {
      const shown = products.get(id);
      before.product = latest(shown);
      if (!shown?.pending || shown.pending.started || !before.product) return null;
      const product = replaceFiles(before.product, replaced);
      before.isRefused = !isReadable(product);
      if (before.isRefused) return { put: [refuse(shown, 'unreadable')] };
      return { put: [await enqueue(shelf.vault, shown, product, added.map(toUnsent))] };
    },
    { mustKeep: true },
  );
  if (outcome !== 'done') {
    await files.drop(added.map((file) => file.id));
    throw new LibraryError('trouble');
  }
  if (before.isRefused) {
    // 元の書類のまま残したので、作り直したファイルは要らない
    await files.drop(added.map((file) => file.id));
    return;
  }
  const missing = [...replaced].flatMap(([fileId, file]) => (file ? [] : [fileId]));
  if (before.product && missing.length > 0) lost(documentsWith(before.product, missing));
}

export const documentsWith = (
  { nickname, name, documents }: Product,
  fileIds: readonly string[],
): LostDocument[] =>
  documents
    .filter(({ files }) => files.some((file) => fileIds.includes(file.id)))
    .map((document) => ({ product: nickname ?? name, document: document.name }));

/**
 * 送る形を決めて、送り始めた印を端末に書く。書けなければ送らない
 * @param arrived 届いたことを確かめたファイル
 * @returns 送るものがないか、人が選ぶのを待っていれば null。`isFirst` は、前に 1 度も送っていない。
 *   `files` は、記録より先に送るファイル
 */
async function startSending(
  shelf: Shelf,
  id: string,
  now: () => number,
  arrived: ReadonlySet<string>,
): Promise<Start | null> {
  let found: Start | null = null;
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
        const merged = await rewrite(shelf.vault, shown, decision.product);
        // 読めない形のものを置くと、次に開いたときに、自分の変更も開けなくなる。まとめる前のまま残す
        if (merged.pending?.refused === 'unreadable') return { put: [refuse(shown, 'unreadable')] };
        shown = merged;
      }
      // 送り始めた分は、書けたかどうかを確かめるため、前の鍵のまま同じものを送る
      if (decision.step === 'send') shown = await reseal(shelf.vault, shown);
      const { pending } = shown;
      const product = editable(shown.contents.mine);
      const ready = decision.step === 'send' || decision.step === 'rewrite';
      if (!ready || !product || !pending || pending.refused)
        return shown === before ? null : { put: [shown] };
      // どの道で置いたものも、はじめて送る前に、ここを通る
      if (!pending.started && !isReadable(product)) return { put: [refuse(shown, 'unreadable')] };
      // 開けなかった控えなどが残っていて、前の世代のまま。受け取り直すまで送らない
      if (pending.started && pending.started.generation !== generation) return null;
      const { base, mine } = pending;
      const fileIds = filesInUse(product).map((file) => file.id);
      // 前に送ったものの結果は、ファイルがどうであっても、同じものを送れば分かる
      const files = pending.files.filter(
        (file) => fileIds.includes(file.id) && !arrived.has(file.id),
      );
      if (!pending.started && files.length > 0) {
        found = { files };
        return shown === before ? null : { put: [shown] };
      }
      const write = {
        productId: id,
        generation,
        writeId: mine.writeId,
        baseVersion: base?.version ?? 0,
        keyVersion: mine.keyVersion,
        record: mine.record,
        fileIds,
        deleted: product.deletedAt !== undefined,
        ...signalOf(product),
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

/** 記録から、サーバーに渡す合図の決まりを作る。送信待ちには置かない */
function signalOf(product: Product): Pick<ProductWrite, 'signal'> {
  if (kindOf(product) !== 'todo' || product.deletedAt !== undefined) return {};
  const signal = product.schedule && readSignalSchedule(product.schedule);
  return signal ? { signal } : {};
}

type Start =
  | { readonly write: ProductWrite; readonly isFirst: boolean }
  | { readonly files: readonly UnsentFile[] };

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
