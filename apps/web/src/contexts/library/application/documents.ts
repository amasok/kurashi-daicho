import { type Bytes, chunkCount } from '@torisetsu/crypto';
import {
  accepts,
  addDocument,
  addLink,
  checkLink,
  documentsInUse,
  type DocumentType,
  dropDocument,
  filesInUse,
  type FoundManual,
  hasManual,
  kindOf,
  type LinkInput,
  linksOf,
  type ManualFailure,
  manualToFetch,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_LINKS,
  MAX_TEXT_LENGTH,
  pictureOf,
  type Product,
  type ProductFile,
  type ProductLink,
  removeDocument,
  removeLink,
  replaceFiles,
  replaceLink,
  restoreDocument,
  type SitePictureFailure,
  sitePictureToFetch,
  type WaitingSitePicture,
  warrantyOf,
  withFailedManual,
  withFailedSitePicture,
  withSitePictureTried,
  withManualRetried,
} from '@torisetsu/domain/library';
import { encodeBase64Url } from './base64-url.ts';
import {
  DEVICE_FILES_LIMIT,
  encryptedBytes,
  encryptedChunkBytes,
  type FileShelf,
  isViewable,
  toUnsent,
  unseal,
} from './files.ts';
import { heldMark } from './held.ts';
import { enqueue, isUnsentDocument, refuse, saveProblem, tidied } from './outbox.ts';
import type { CheckedPdf } from './pdf.ts';
import { type LibraryApi, LibraryError, type LibraryStore } from './ports.ts';
import {
  type Change,
  editable,
  latestOf,
  type Shelf,
  type Shelved,
  type Shown,
  hasUnread,
} from './shelf.ts';
import type { TakenPicture } from './site-pictures.ts';
import type { WriteProblem } from './state.ts';
import { isThumbnail } from './thumbnail.ts';

/** 製品に足す書類。写真は、もう画素から作り直してある */
export interface NewDocument {
  readonly type: DocumentType;
  readonly name: string;
  /** 1 枚ずつの JPEG */
  readonly pages: readonly Bytes[];
  readonly pdf?: CheckedPdf;
  /** 製品の写真にするときの、一覧に出す小さな JPEG */
  readonly thumbnail?: Bytes;
  /** 結び付ける保証の ID */
  readonly warrantyId?: string | undefined;
}

/** 取ってきた説明書の名前 */
const FETCHED_NAME = '説明書';
/** 製品の写真の、書類としての名前 */
export const PICTURE_NAME = '製品の写真';

export type OpenedFile =
  | { readonly status: 'opened'; readonly bytes: Bytes }
  | { readonly status: 'failed'; readonly problem: WriteProblem };

/** 戻したことをまだ送っていないので、サーバーが渡さない */
class NotSentYet extends Error {}

/** 開けなかったファイルを、次に取りに行くまでの間隔。続くほど長くする */
const REST_DELAYS = [5_000, 15_000, 60_000, 5 * 60_000] as const;

/** 見せていたリンクが、そのまま残っているか */
const isSeen = (product: Product, seen: ProductLink): boolean =>
  linksOf(product).some(
    ({ id, type, name, url }) =>
      id === seen.id && type === seen.type && name === seen.name && url === seen.url,
  );

/** 結び付ける保証。入れている間に消えていれば、結び付けずに足す */
const linkedTo = (
  product: Product,
  warrantyId: string | undefined,
): { readonly warrantyId?: string } => {
  const id = warrantyOf(product, { warrantyId })?.id;
  return id === undefined ? {} : { warrantyId: id };
};

/** まだ、その URL の説明書を待っているか */
const isWaitingFor = (product: Product, { url, documentId }: FoundManual): boolean => {
  const waiting = manualToFetch(product);
  return !hasManual(product) && waiting?.url === url && waiting.documentId === documentId;
};

/** まだ、その公式サイトの画像を待っているか。人が写真を付けていれば、待っていない */
const isWaitingForPicture = (
  product: Product,
  { url, documentId }: WaitingSitePicture,
): boolean => {
  const waiting = sitePictureToFetch(product);
  return waiting?.url === url && waiting.documentId === documentId;
};

/** 書類を足す・消す・戻す・見る。暗号化するのも開くのも、この端末の中だけで行う */
export function createDocuments(host: {
  readonly api: Pick<LibraryApi, 'chunk' | 'registerFile' | 'removeFile'>;
  readonly store: Pick<LibraryStore, 'makeRoom' | 'trimFiles'>;
  readonly now: () => number;
  /** 製品を変えて、送り始める */
  readonly change: (
    id: string,
    decide: (shown: Shown, shelved: Shelved, shelf: Shelf) => Promise<Change | WriteProblem>,
  ) => Promise<WriteProblem | null>;
  /** 製品のある棚。待つ間に閉じたら null */
  readonly shelfOf: (id: string) => { readonly shelf: Shelf; readonly files: FileShelf } | null;
  readonly failed: (error: unknown) => WriteProblem;
  /** 送信待ちを送り、終わるまで待つ */
  readonly send: () => Promise<void>;
  readonly sync: () => Promise<unknown>;
}) {
  const { api, store, now } = host;
  const opening = new Map<string, Promise<OpenedFile>>();
  const resting = new Map<
    string,
    { readonly until: number; readonly count: number; readonly problem: WriteProblem }
  >();

  const productOf = (id: string): Product | null => {
    const shown = host.shelfOf(id)?.shelf.products().get(id);
    return shown ? editable(latestOf(shown)) : null;
  };

  /**
   * 書類を消した印に付ける日時。端末の時計が遅れていたら、サーバーの時計に合わせる。
   * 前の版の画面が、この日時から 30 日で、書類を並びからなくすため
   */
  const deletionTime = (id: string): number => {
    const shelf = host.shelfOf(id)?.shelf;
    const copy = shelf?.products().get(id)?.copy;
    // まだ 1 度も受け取っていなくても、控えの版が書かれた日時より前ではない
    const changedAt = copy && !copy.written ? copy.state.changedAt : 0;
    return Math.max(now(), shelf?.checkedAt() ?? 0, changedAt);
  };

  /** いま端末にある記録を、まとめ直さずに変える */
  const changeProduct = (
    id: string,
    decide: (product: Product, shown: Shown) => Product | WriteProblem,
    added: readonly ProductFile[] = [],
  ) =>
    host.change(id, async (shown, _shelved, { vault, checkedAt }) => {
      const latest = editable(latestOf(shown));
      if (!latest || hasUnread(shown)) return 'locked';
      // 見ている間に、ほかで消していた
      if (latest.deletedAt !== undefined) return 'changed';
      const decided = decide(latest, shown);
      if (typeof decided === 'string') return decided;
      // 変えるものがなければ、書かない
      if (decided === latest) return {};
      const product = tidied(shown, decided, checkedAt());
      const queued = await enqueue(vault, shown, product, added.map(toUnsent));
      return saveProblem(queued, product, latest) ?? { put: [queued] };
    });

  /** 送りかけのファイルを、サーバーからも消す。伝わらなくても、1 日で消える */
  function forget(fileIds: readonly string[]): void {
    for (const id of fileIds) void api.removeFile(id).catch(() => undefined);
  }

  async function add(productId: string, document: NewDocument): Promise<WriteProblem | null> {
    const { type, thumbnail, pdf, warrantyId } = document;
    const contents = [
      ...document.pages.map((bytes) => ({ type: 'jpeg' as const, bytes, pages: 1 })),
      ...(pdf ? [{ type: 'pdf' as const, ...pdf }] : []),
    ];
    const name = document.name.trim();
    const place = host.shelfOf(productId);
    const product = productOf(productId);
    if (!place || !product) return 'changed';
    if (!accepts(kindOf(product), 'documents')) return 'invalid';
    if (name === '' || name.length > MAX_TEXT_LENGTH || !name.isWellFormed()) return 'invalid';
    const isAccepted = contents.every(
      ({ type: fileType, bytes }) => bytes.length <= MAX_FILE_BYTES && isViewable(fileType, bytes),
    );
    if (contents.length === 0 || !isAccepted) return 'invalid';
    if (thumbnail && !isThumbnail(thumbnail)) return 'invalid';
    // 製品の写真は、前の写真と入れ替わる
    const replaced =
      thumbnail && documentsInUse(product).find(({ id }) => id === pictureOf(product)?.documentId);
    const left = filesInUse(product).length - (replaced?.files.length ?? 0);
    if (left + contents.length > MAX_FILES) return 'too-many-files';
    const { shelf, files } = place;
    const total = contents.reduce((sum, { bytes }) => sum + encryptedBytes(bytes.length), 0);
    if (shelf.kept() && !(await store.makeRoom(total).catch(() => true))) return 'not-kept';
    const sealed: ProductFile[] = [];
    let cancelled: readonly string[] = [];
    let problem: WriteProblem | null = 'not-kept';
    try {
      for (const content of contents) {
        const file = await files.seal(content.bytes, content);
        if (!file) return 'not-kept';
        sealed.push(file);
      }
      const plain = { id: crypto.randomUUID(), type, name, files: sealed };
      const drawn = thumbnail && encodeBase64Url(thumbnail);
      // 断片をすべて置けてから、記録と一緒に送信待ちにする
      problem = await changeProduct(
        productId,
        (latest, shown) => {
          cancelled = [];
          const added = { ...plain, ...linkedTo(latest, warrantyId) };
          const before = drawn === undefined ? undefined : pictureOf(latest)?.documentId;
          const found = documentsInUse(latest).find(({ id }) => id === before);
          // 1 度も送っていない前の写真を「消したもの」に残すと、ファイルがなく、戻しても開けない
          if (!found || !isUnsentDocument(shown, found.id)) {
            return addDocument(latest, added, deletionTime(productId), drawn);
          }
          cancelled = found.files.map(({ id }) => id);
          return addDocument(dropDocument(latest, found.id, now()), added, now(), drawn);
        },
        sealed,
      );
      if (!problem) forget(cancelled);
      return problem;
    } finally {
      if (problem) await files.drop(sealed.map(({ id }) => id));
    }
  }

  /**
   * エージェントが渡した URL から取ってきたものを、書類にする。
   * 人が直したのではないので、直した日時は変えない
   * @param complete 書類を足した製品。もう待っていなければ `changed`
   */
  async function keepFetched(
    productId: string,
    { bytes, ...form }: { type: ProductFile['type']; bytes: Bytes; pages: number },
    complete: (product: Product, file: ProductFile) => Product | 'changed',
  ): Promise<WriteProblem | null> {
    const place = host.shelfOf(productId);
    if (!place) return 'changed';
    const { shelf, files } = place;
    if (shelf.kept() && !(await store.makeRoom(encryptedBytes(bytes.length)).catch(() => true))) {
      return 'not-kept';
    }
    const file = await files.seal(bytes, form);
    if (!file) return 'not-kept';
    let problem: WriteProblem | null = 'trouble';
    try {
      // 容量が足りなければ、書類にせずに待つ
      await api.registerFile(shelf.vault.id, toUnsent(file));
      problem = await changeProduct(
        productId,
        (product) => {
          const added = complete(product, file);
          return added === 'changed' ? added : { ...added, editedAt: product.editedAt };
        },
        [file],
      );
      return problem;
    } finally {
      if (problem) {
        await files.drop([file.id]);
        forget([file.id]);
      }
    }
  }

  const keepManual = (productId: string, found: FoundManual, pdf: CheckedPdf) =>
    keepFetched(productId, { type: 'pdf', ...pdf }, (product, file) => {
      if (!isWaitingFor(product, found)) return 'changed';
      const { documentId: id, url: sourceUrl } = found;
      const document = {
        id,
        type: 'manual' as const,
        name: FETCHED_NAME,
        files: [file],
        sourceUrl,
        ...linkedTo(product, manualToFetch(product)?.warrantyId),
      };
      return addDocument(product, document, now());
    });

  /** 公式サイトの画像から作った写真を、製品の写真にする */
  const keepSitePicture = (
    productId: string,
    found: WaitingSitePicture,
    { jpeg, thumbnail }: TakenPicture,
  ) =>
    keepFetched(productId, { type: 'jpeg', bytes: jpeg, pages: 1 }, (product, file) => {
      if (!isWaitingForPicture(product, found)) return 'changed';
      const { documentId: id, url: sourceUrl } = found;
      const document = { id, type: 'other' as const, name: PICTURE_NAME, files: [file], sourceUrl };
      return addDocument(product, document, now(), encodeBase64Url(thumbnail));
    });

  /** 端末にあるものを開く。なければ取りに行き、覚えた端末には暗号文のまま置く */
  async function fetchFile(productId: string, file: ProductFile): Promise<OpenedFile> {
    const fail = (problem: WriteProblem): OpenedFile => ({ status: 'failed', problem });
    const place = host.shelfOf(productId);
    if (!place) return fail('trouble');
    const { files, shelf } = place;
    const pendingOf = () => shelf.products().get(productId)?.pending;
    const isUnsent = () => pendingOf()?.files.some(({ id }) => id === file.id) ?? false;
    const isInProduct = () =>
      productOf(productId)?.documents.some(({ files: all }) =>
        all.some(({ id }) => id === file.id),
      ) ?? false;
    const wasInProduct = isInProduct();
    const get = async (index: number): Promise<Bytes> => {
      try {
        return await api.chunk(file.id, index, encryptedChunkBytes(file.size, index));
      } catch (error) {
        // 戻したことをまだ送っていないと、サーバーは「ない」と答える
        const isMissing = error instanceof LibraryError && error.code === 'file-missing';
        throw isMissing && pendingOf() ? new NotSentYet() : error;
      }
    };
    for (const useHeld of [true, false]) {
      const chunks: Bytes[] = [];
      let held = 0;
      for (let index = 0; index < chunkCount(file.size); index += 1) {
        // 端末を読めなくても、サーバーから取れば開ける
        const found = useHeld ? await files.chunk(file.id, index).catch(() => null) : null;
        if (found) held += 1;
        const chunk = found ?? (await get(index));
        // 待つ間に閉じたら、端末に何も残さない
        if (host.shelfOf(productId)?.shelf !== shelf) return fail('trouble');
        // 待つ間に、書類が完全に消えた
        if (wasInProduct && !isInProduct()) return fail('changed');
        if (!found) await files.keep(file.id, index, chunk, { unsent: false });
        chunks.push(chunk);
      }
      const bytes = await unseal(file, chunks);
      if (bytes) {
        if (!isUnsent()) await files.touch(file.id);
        if (held < chunks.length) await store.trimFiles(DEVICE_FILES_LIMIT).catch(() => undefined);
        return isViewable(file.type, bytes) ? { status: 'opened', bytes } : fail('broken-file');
      }
      if (isUnsent()) return fail('broken-file');
      await files.drop([file.id]);
      // 端末の控えが壊れていただけなら、取り直せば開ける
      if (held === 0) return fail('broken-file');
    }
    return fail('broken-file');
  }

  return {
    /** 書類のほかの項目を変えるときも、同じ道を通す */
    amend: (productId: string, decide: (product: Product) => Product | WriteProblem) =>
      changeProduct(productId, decide),
    add,
    keepManual,
    keepSitePicture,

    /** 説明書を取ってこられなかった。人に足してもらう */
    failManual: (
      productId: string,
      found: FoundManual,
      reason: ManualFailure,
    ): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) =>
        isWaitingFor(product, found) ? withFailedManual(product, reason) : 'changed',
      ),

    /** 公式サイトにつながらなかった回数を残す。開き直すたびに、はじめから試さないため */
    noteSitePictureTries: (
      productId: string,
      found: WaitingSitePicture,
      count: number,
    ): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) =>
        isWaitingForPicture(product, found) ? withSitePictureTried(product, count) : 'changed',
      ),

    /** 公式サイトの画像を取ってこられなかった。同じサイトには、もう勝手に行かない */
    failSitePicture: (
      productId: string,
      found: WaitingSitePicture,
      reason: SitePictureFailure,
    ): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) =>
        isWaitingForPicture(product, found) ? withFailedSitePicture(product, reason) : 'changed',
      ),

    /** もう一度、取りに行く */
    retryManual: (productId: string): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) => {
        const waiting = withManualRetried(product, now());
        return waiting === product ? 'changed' : waiting;
      }),

    /** 消した印を付ける。まだ 1 度も送っていない書類は、送るのをやめて、すぐに消す */
    remove: async (productId: string, documentId: string): Promise<WriteProblem | null> => {
      let cancelled: readonly string[] = [];
      const problem = await changeProduct(productId, (product, shown) => {
        cancelled = [];
        const found = documentsInUse(product).find(({ id }) => id === documentId);
        if (!found) return 'changed';
        if (!isUnsentDocument(shown, documentId))
          return removeDocument(product, documentId, deletionTime(productId));
        cancelled = found.files.map(({ id }) => id);
        return dropDocument(product, documentId, now());
      });
      if (!problem) forget(cancelled);
      return problem;
    },

    restore: (productId: string, documentId: string): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) =>
        product.documents.some(({ id }) => id === documentId)
          ? restoreDocument(product, documentId, now())
          : 'changed',
      ),

    /** よそに置いてある書類の、リンクだけを足す。先のものは取りに行かない */
    addLink: async (
      productId: string,
      input: LinkInput,
      warrantyId?: string,
    ): Promise<WriteProblem | null> => {
      const link = checkLink(input);
      if (!link) return 'invalid';
      const added = { id: crypto.randomUUID(), ...link };
      return changeProduct(productId, (product) => {
        if (!accepts(kindOf(product), 'links')) return 'invalid';
        return linksOf(product).length >= MAX_LINKS
          ? 'too-many-links'
          : addLink(product, { ...added, ...linkedTo(product, warrantyId) }, now());
      });
    },

    /** @param seen 直す前に見せていたもの。ほかで変わっていたら、上書きしない */
    editLink: async (
      productId: string,
      seen: ProductLink,
      input: LinkInput,
    ): Promise<WriteProblem | null> => {
      const link = checkLink(input);
      if (!link) return 'invalid';
      return changeProduct(productId, (product) => {
        if (!accepts(kindOf(product), 'links')) return 'invalid';
        return isSeen(product, seen)
          ? replaceLink(product, { id: seen.id, ...link }, now())
          : 'changed';
      });
    },

    removeLink: (productId: string, seen: ProductLink): Promise<WriteProblem | null> =>
      changeProduct(productId, (product) =>
        isSeen(product, seen) ? removeLink(product, seen.id, now()) : 'changed',
      ),

    /** 消した書類を、すぐに完全に消す。ほかの端末が戻していたら、サーバーが断る */
    purge: async (productId: string, documentId: string): Promise<WriteProblem | null> => {
      const isWaiting = () =>
        (host.shelfOf(productId)?.shelf.products().get(productId)?.pending ?? null) !== null;
      // 消した印がサーバーに届くまでは、ファイルが製品に付いている
      if (isWaiting()) await host.send();
      if (isWaiting()) return 'unsent';
      const found = productOf(productId)?.documents.find(({ id }) => id === documentId);
      if (found?.deletedAt === undefined) return 'changed';
      for (const { id } of found.files) {
        try {
          await api.removeFile(id);
        } catch (error) {
          const code = error instanceof LibraryError ? error.code : 'trouble';
          // 前に途中まで消していた
          if (code === 'file-missing') continue;
          if (code !== 'file-in-use') return host.failed(error);
          await host.sync();
          return 'changed';
        }
      }
      return changeProduct(productId, (product) => {
        const latest = product.documents.find(({ id }) => id === documentId);
        return latest?.deletedAt === undefined
          ? 'changed'
          : dropDocument(product, documentId, now());
      });
    },

    /**
     * 送れない書類を外して、製品だけを送る。本人が決めたときだけ使う。
     * 端末から消えたのが理由なら、残っている写真は外さない
     */
    sendWithout: async (productId: string, seen: string): Promise<WriteProblem | null> => {
      let removed: readonly string[] = [];
      const problem = await host.change(productId, async (shown, _shelved, { vault }) => {
        const product = editable(latestOf(shown));
        const { pending } = shown;
        if (heldMark(shown) !== seen || !pending || pending.started) return 'changed';
        if (!product) return 'locked';
        const files = host.shelfOf(productId)?.files;
        const lost: string[] = [];
        for (const file of pending.files) {
          try {
            const isLost = pending.refused !== 'file-lost' || !(await files?.holds(file));
            if (isLost) lost.push(file.id);
          } catch {
            return 'trouble';
          }
        }
        removed = lost;
        const without = replaceFiles(product, new Map(removed.map((id) => [id, null])));
        const queued = await enqueue(vault, refuse(shown, null), { ...without, editedAt: now() });
        return saveProblem(queued, without, product) ?? { put: [queued] };
      });
      if (!problem) forget(removed);
      return problem;
    },

    forget,

    /**
     * 書類の 1 つのファイルを開く。形を確かめた JPEG か PDF だけを返す。
     * 同じものを続けて頼んでも、取りに行くのは 1 度だけ。失敗したら、しばらく取りに行かない
     */
    open(productId: string, file: ProductFile): Promise<OpenedFile> {
      // 開き直している間は、まだ棚がない。何も試していないので、休ませない
      if (!host.shelfOf(productId)) {
        return Promise.resolve({ status: 'failed', problem: 'trouble' });
      }
      const rest = resting.get(file.id);
      if (rest && now() < rest.until) {
        return Promise.resolve({ status: 'failed', problem: rest.problem });
      }
      const running = opening.get(file.id);
      if (running) return running;
      const next = fetchFile(productId, file)
        .catch((error: unknown): OpenedFile => ({
          status: 'failed',
          problem: error instanceof NotSentYet ? 'unsent' : host.failed(error),
        }))
        .then((opened) => {
          // 待つ間に開き直した。前の棚での失敗を、開き直した後に持ち込まない
          if (opening.get(file.id) !== next) return opened;
          opening.delete(file.id);
          if (opened.status === 'opened') resting.delete(file.id);
          // 電波がないだけなら、サーバーには届いていない。送るのを待つだけなら、送れば開ける
          else if (opened.problem !== 'unreachable' && opened.problem !== 'unsent') {
            const count = rest?.count ?? 0;
            const delay = REST_DELAYS[Math.min(count, REST_DELAYS.length - 1)] ?? 0;
            resting.set(file.id, {
              until: now() + delay,
              count: count + 1,
              problem: opened.problem,
            });
          }
          return opened;
        });
      opening.set(file.id, next);
      return next;
    },

    /** この端末にあるものだけで開く。取りに行かない。ないか、使えなければ null */
    async openHeld(productId: string, file: ProductFile): Promise<Bytes | null> {
      const bytes = await host
        .shelfOf(productId)
        ?.files.open(file)
        .catch(() => null);
      return bytes && isViewable(file.type, bytes) ? bytes : null;
    },

    /** アカウントが閉じた。取りに行っている途中のものは、使わない */
    clear(): void {
      opening.clear();
      resting.clear();
    },
  };
}
