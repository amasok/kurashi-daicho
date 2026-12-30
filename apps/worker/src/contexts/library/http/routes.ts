import { idSchema } from '@torisetsu/contract/encoding';
import {
  fetchManualRequestSchema,
  fetchSiteImageRequestSchema,
  type FileRefusalResponse,
  type FileStatusResponse,
  findSiteImagesRequestSchema,
  type ImageRefusalResponse,
  listProductsQuerySchema,
  type ManualRefusalResponse,
  type MoveProductResponse,
  moveProductRequestSchema,
  type ListProductsResponse,
  type ProductState,
  purgeProductRequestSchema,
  putProductRequestSchema,
  type PutProductResponse,
  registerFileRequestSchema,
  type SiteImagesResponse,
  type UsageResponse,
} from '@torisetsu/contract/library';
import { LIBRARY_ROUTES } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import { type Context, Hono } from 'hono';
import type { z } from 'zod';
import { hasState, type Session } from '../../identity/index.ts';
import { MAX_FILES_PER_ACCOUNT, MAX_RECORD_BYTES_TOTAL } from '../application/limits.ts';
import { fetchManual } from '../application/manuals.ts';
import type {
  EraseRefusal,
  FileRefusal,
  FileRefusalReason,
  LibraryDependencies,
  MoveRefusal,
  OpenSession,
  Refusal,
  SignalRefusal,
  SiteRefusal,
  StoredProduct,
} from '../application/ports.ts';
import { moveProduct, purgeProduct, putProduct } from '../application/products.ts';
import { fetchSiteImage, findSiteImages } from '../application/site-images.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface LibraryVariables {
  library: LibraryDependencies;
  session: Session | undefined;
}

interface LibraryEnv {
  Variables: LibraryVariables & { opened: OpenSession };
}

const REFUSALS = {
  unauthenticated: [401, 'unauthenticated'],
  'read-only': [403, 'forbidden'],
  'not-found': [404, 'not_found'],
  'view-only': [403, 'view_only'],
  'not-creator': [403, 'not_creator'],
  'others-files': [403, 'others_files'],
  'destination-unavailable': [403, 'destination_unavailable'],
  'invalid-move': [400, 'invalid_request'],
  'generation-changed': [409, 'generation_changed'],
  'version-conflict': [409, 'version_conflict'],
  'vault-key-changed': [409, 'vault_key_changed'],
  'write-id-reused': [400, 'invalid_request'],
  'too-many-products': [409, 'product_limit_reached'],
  'storage-full': [409, 'record_storage_full'],
  'daily-limit': [429, 'daily_limit_reached'],
  'file-id-taken': [409, 'file_id_taken'],
  'file-storage-full': [409, 'file_storage_full'],
  'uploads-paused': [503, 'uploads_paused'],
  'wrong-length': [400, 'invalid_request'],
  'upload-failed': [503, 'upload_failed'],
  'file-in-use': [409, 'file_in_use'],
  'too-many-reminders': [409, 'too_many_reminders'],
  'signal-unavailable': [503, 'signal_unavailable'],
} as const satisfies Record<
  | 'generation-changed'
  | 'signal-unavailable'
  | Refusal
  | SignalRefusal
  | EraseRefusal
  | MoveRefusal
  | FileRefusalReason,
  readonly [number, ErrorResponse['error']]
>;

const FILE_REFUSALS = {
  'files-missing': 'files_missing',
  'files-incomplete': 'files_incomplete',
} as const satisfies Record<FileRefusal['refusal'], FileRefusalResponse['error']>;

function refuse(c: Context<LibraryEnv>, refusal: keyof typeof REFUSALS) {
  const [status, error] = REFUSALS[refusal];
  return c.json<ErrorResponse>({ error }, status);
}

/** `/api/library` の下に置く。どれも、開いたセッションが要る */
export function libraryRoutes() {
  const routes = new Hono<LibraryEnv>();

  routes.use(async (c, next) => {
    const { session } = c.var;
    if (!session) return refuse(c, 'unauthenticated');
    if (!hasState(session, 'open')) return refuse(c, 'read-only');
    c.set('opened', session);
    return next();
  });

  routes.get(LIBRARY_ROUTES.products.path, async (c) => {
    const { library, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const query = listProductsQuerySchema.safeParse(c.req.query()).data;
    if (!query) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const page = await library.products.list(
      opened,
      vaultId,
      query.after,
      query.moves === '1',
      library.now(),
    );
    if (!page) return refuse(c, 'not-found');
    return c.json<ListProductsResponse>({
      generation: library.generation,
      products: page.products.map(toState),
      more: page.more,
    });
  });

  routes.put(LIBRARY_ROUTES.putProduct.path, async (c) => {
    const { library, opened } = c.var;
    const key = readKey(c.req.param());
    if (!key) return refuse(c, 'not-found');
    const body = await readJson(c, putProductRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const { generation, writeId, baseVersion, keyVersion, record, fileIds, deleted, signal } = body;
    const outcome = await putProduct(library, opened, {
      ...key,
      generation,
      writeId,
      baseVersion,
      keyVersion,
      record,
      fileIds,
      deleted,
      signal,
    });
    if (typeof outcome === 'object') {
      const { refusal, fileIds } = outcome;
      return c.json<FileRefusalResponse>({ error: FILE_REFUSALS[refusal], fileIds }, 409);
    }
    if (outcome !== 'done') return refuse(c, outcome);
    return c.json<PutProductResponse>({ version: baseVersion + 1 });
  });

  routes.post(LIBRARY_ROUTES.purgeProduct.path, async (c) => {
    const { library, opened } = c.var;
    const key = readKey(c.req.param());
    if (!key) return refuse(c, 'not-found');
    const body = await readJson(c, purgeProductRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const outcome = await purgeProduct(library, opened, { ...key, ...body });
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  routes.post(LIBRARY_ROUTES.moveProduct.path, async (c) => {
    const { library, opened } = c.var;
    const from = readKey(c.req.param());
    if (!from) return refuse(c, 'not-found');
    const body = await readJson(c, moveProductRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const outcome = await moveProduct(library, opened, { from, ...body });
    if (outcome === 'already-moved') {
      return c.json<MoveProductResponse>({ alreadyMoved: true });
    }
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  routes.post(LIBRARY_ROUTES.registerFile.path, async (c) => {
    const { library, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, registerFileRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const file = { vaultId, fileId: body.id, bytes: body.bytes };
    const outcome = await library.files.register(opened, file, library.now());
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  routes.get(LIBRARY_ROUTES.fileStatus.path, async (c) => {
    const { library, opened } = c.var;
    const fileId = idSchema.safeParse(c.req.param('file')).data;
    if (fileId === undefined) return refuse(c, 'not-found');
    const status = await library.files.status(opened, fileId, library.now());
    return status ? c.json<FileStatusResponse>(status) : refuse(c, 'not-found');
  });

  routes.delete(LIBRARY_ROUTES.removeFile.path, async (c) => {
    const { library, opened } = c.var;
    const fileId = idSchema.safeParse(c.req.param('file')).data;
    if (fileId === undefined) return refuse(c, 'not-found');
    const outcome = await library.files.remove(opened, fileId, library.now());
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  // 本文は 1 バイトも JavaScript で触らず、R2 へ流す
  routes.put(LIBRARY_ROUTES.putChunk.path, async (c) => {
    const { library, opened } = c.var;
    const chunk = readChunkKey(c.req.param());
    if (!chunk) return refuse(c, 'not-found');
    const { body } = c.req.raw;
    if (!body) return refuse(c, 'wrong-length');
    // 形は app/ のミドルウェアが確かめてある。ここでは登録した大きさと比べる
    const bytes = Number(c.req.header('Content-Length'));
    const outcome = await library.files.putChunk(opened, chunk, bytes, body, library.now());
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  routes.get(LIBRARY_ROUTES.chunk.path, async (c) => {
    const { library, opened } = c.var;
    const chunk = readChunkKey(c.req.param());
    if (!chunk) return refuse(c, 'not-found');
    const found = await library.files.readChunk(opened, chunk, library.now());
    if (typeof found === 'string') return refuse(c, found);
    return sendBytes(c, found);
  });

  // 中身は保存せず、1 バイトも JavaScript で触らずに流す。先頭だけは、PDF かを確かめる
  routes.post(LIBRARY_ROUTES.fetchManual.path, async (c) => {
    const { library, opened } = c.var;
    const body = await readJson(c, fetchManualRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const found = await fetchManual(library, opened, body.url);
    if (typeof found === 'string') return refuse(c, found);
    if ('reason' in found) {
      const { reason, retryable } = found;
      return c.json<ManualRefusalResponse>({ error: 'manual_refused', reason, retryable }, 422);
    }
    return sendBytes(c, found);
  });

  // ページの中身は端末に渡さない。返すのは、取りに行ってよいと確かめた画像の URL だけ
  routes.post(LIBRARY_ROUTES.findSiteImages.path, async (c) => {
    const { library, opened } = c.var;
    const body = await readJson(c, findSiteImagesRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const found = await findSiteImages(library, opened, body.url);
    if (typeof found === 'string') return refuse(c, found);
    if ('reason' in found) return refuseImage(c, found);
    return c.json<SiteImagesResponse>({ images: [...found] });
  });

  // 画像は保存せず、先頭だけを確かめて流す。画素数は、端末が広げる前に確かめる
  routes.post(LIBRARY_ROUTES.fetchSiteImage.path, async (c) => {
    const { library, opened } = c.var;
    const body = await readJson(c, fetchSiteImageRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const found = await fetchSiteImage(library, opened, body.url);
    if (typeof found === 'string') return refuse(c, found);
    return 'reason' in found ? refuseImage(c, found) : sendBytes(c, found);
  });

  routes.get(LIBRARY_ROUTES.usage.path, async (c) => {
    const { library, opened } = c.var;
    const { recordBytes, fileBytes, files } = await library.products.usage(opened.accountId);
    return c.json<UsageResponse>({
      records: { usedBytes: recordBytes, limitBytes: MAX_RECORD_BYTES_TOTAL.perAccount },
      files: {
        usedBytes: fileBytes,
        limitBytes: MAX_FILES_PER_ACCOUNT.bytes,
        count: files,
        limitCount: MAX_FILES_PER_ACCOUNT.files,
      },
    });
  });

  return routes;
}

const refuseImage = (c: Context, { reason, retryable }: SiteRefusal) =>
  c.json<ImageRefusalResponse>({ error: 'image_refused', reason, retryable }, 422);

/** URL を直接開かれても、画面として動かないようにする (docs/file-security.md) */
const sendBytes = (c: Context, { body, bytes }: { body: ReadableStream; bytes: number }) =>
  c.body(body, 200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment',
    'Content-Length': String(bytes),
  });

/** ID の形でなければ、ないものと同じに扱う */
function readKey({ vault, product }: { vault: string; product: string }) {
  const [vaultId, productId] = [idSchema.safeParse(vault).data, idSchema.safeParse(product).data];
  return vaultId === undefined || productId === undefined ? undefined : { vaultId, productId };
}

function readChunkKey({ file, number }: { file: string; number: string }) {
  const fileId = idSchema.safeParse(file).data;
  if (fileId === undefined || !/^(?:0|[1-9][0-9]?)$/.test(number)) return undefined;
  return { fileId, number: Number(number) };
}

async function readJson<Schema extends z.ZodType>(
  c: Context<LibraryEnv>,
  schema: Schema,
): Promise<z.output<Schema> | undefined> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return undefined;
  }
  return schema.safeParse(body).data;
}

function toState(product: StoredProduct): ProductState {
  const { id, version, change, changedAt, keyVersion, record, deletedAt, createdBy, movedTo } =
    product;
  const state = { id, version, change, changedAt };
  if (record === null) return { ...state, record, ...(movedTo && { movedTo }) };
  return { ...state, keyVersion, record, deletedAt, ...(createdBy !== undefined && { createdBy }) };
}
