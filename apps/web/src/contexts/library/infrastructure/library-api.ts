import {
  type FetchManualRequest,
  type FetchSiteImageRequest,
  fileRefusalResponseSchema,
  fileStatusResponseSchema,
  type FindSiteImagesRequest,
  imageRefusalResponseSchema,
  listProductsResponseSchema,
  type MoveProductRequest,
  moveProductResponseSchema,
  manualRefusalResponseSchema,
  type ProductState as SentProductState,
  type PurgeProductRequest,
  type PutProductRequest,
  putProductResponseSchema,
  type RegisterFileRequest,
  siteImagesResponseSchema,
  usageResponseSchema,
} from '@torisetsu/contract/library';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Bytes } from '@torisetsu/crypto';
import { MAX_FILE_BYTES, MAX_SITE_IMAGE_BYTES } from '@torisetsu/domain/library';
import type { SignalSchedule } from '@torisetsu/domain/reminder';
import {
  ImageRefused,
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  ManualRefused,
  type ProductState,
} from '../application/ports.ts';

const CODES: Partial<
  Record<ErrorResponse['error'] | 'unreachable' | 'unexpected_response', LibraryErrorCode>
> = {
  unreachable: 'unreachable',
  too_many_requests: 'too-many-requests',
  daily_limit_reached: 'daily-limit',
  not_found: 'closed',
  unauthenticated: 'unauthenticated',
  forbidden: 'read-only',
  view_only: 'view-only',
  not_creator: 'not-creator',
  others_files: 'others-files',
  destination_unavailable: 'destination-unavailable',
  version_conflict: 'version-conflict',
  generation_changed: 'generation-changed',
  product_limit_reached: 'too-many-products',
  too_many_reminders: 'too-many-reminders',
  signal_unavailable: 'signal-unavailable',
  record_storage_full: 'storage-full',
  invalid_request: 'rejected',
  payload_too_large: 'rejected',
  unsupported_media_type: 'rejected',
  vault_key_changed: 'vault-key-changed',
  file_storage_full: 'file-storage-full',
  file_id_taken: 'file-id-taken',
  file_in_use: 'file-in-use',
  uploads_paused: 'uploads-paused',
};

const FILE_REFUSALS = {
  files_missing: 'files-missing',
  files_incomplete: 'files-incomplete',
} as const;

/** 失敗の理由を、LibraryError にする */
export function libraryError(failure: keyof typeof CODES, body?: unknown): LibraryError {
  const refused = manualRefusalResponseSchema.safeParse(body).data;
  if (refused) return new ManualRefused(refused.reason, refused.retryable);
  const image = imageRefusalResponseSchema.safeParse(body).data;
  if (image) return new ImageRefused(image.reason, image.retryable);
  const refusal = fileRefusalResponseSchema.safeParse(body).data;
  return refusal
    ? new LibraryError(FILE_REFUSALS[refusal.error], refusal.fileIds)
    : new LibraryError(CODES[failure] ?? 'trouble');
}

/** 製品と同じ応答でも、ファイルでは意味が違うもの */
const FILE_MEANINGS: Partial<Record<LibraryErrorCode, LibraryErrorCode>> = {
  closed: 'file-missing',
  'daily-limit': 'file-daily-limit',
};

async function aboutFile<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    const meaning = error instanceof LibraryError && FILE_MEANINGS[error.code];
    throw meaning ? new LibraryError(meaning) : error;
  }
}

interface Http {
  readonly get: (path: string) => Promise<unknown>;
  readonly getWithTime: (path: string) => Promise<{ body: unknown; answeredAt: number | null }>;
  readonly post: (path: string, body: object) => Promise<unknown>;
  readonly put: (path: string, body: object) => Promise<unknown>;
  readonly delete: (path: string) => Promise<unknown>;
  readonly getBytes: (path: string, bytes: number) => Promise<Bytes>;
  readonly postForBytes: (
    path: string,
    body: object,
    limit: number,
    signal: AbortSignal,
  ) => Promise<Bytes | null>;
  readonly putBytes: (path: string, body: Bytes) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

/** @param http 自分の API を呼ぶ。失敗は `libraryError` で作った例外になる */
export function libraryApi(http: Http, { encode, decode }: Encoding): LibraryApi {
  return {
    async list(vaultId, after) {
      const path = `${productsOf(vaultId)}?after=${String(after)}`;
      const { body, answeredAt } = await http
        .getWithTime(`${path}&moves=1`)
        .catch((error: unknown) => {
          // 1 つ前の Worker は、知らない引数を断る。移した先が分からないだけで、受け取りは止めない
          if (error instanceof LibraryError && error.code === 'rejected') {
            return http.getWithTime(path);
          }
          throw error;
        });
      const page = listProductsResponseSchema.safeParse(body).data;
      if (!page) throw libraryError('unexpected_response');
      return {
        ...page,
        answeredAt,
        products: page.products.map((product) => toState(product, decode)),
      };
    },

    async put(vaultId, { productId, record, fileIds, signal, ...write }) {
      const request: PutProductRequest = {
        ...write,
        record: encode(record),
        fileIds: [...fileIds],
        // 1 つ前の Worker は、知らない項目を断る
        ...(signal && { signal: signalOf(signal) }),
      };
      const body = await http.put(`${productsOf(vaultId)}/${productId}`, request);
      const written = putProductResponseSchema.safeParse(body).data;
      if (written?.version !== write.baseVersion + 1) throw libraryError('unexpected_response');
    },

    async purge(vaultId, { id, generation, version }) {
      const request: PurgeProductRequest = { generation, version };
      await http.post(`${productsOf(vaultId)}/${id}/purge`, request);
    },

    async move(vaultId, { productId, generation, version, to, event }) {
      const request: MoveProductRequest = {
        ...{ generation, version },
        to: { ...to, record: encode(to.record) },
        event: event && { ...event, content: encode(event.content) },
      };
      const body = await http.post(`${productsOf(vaultId)}/${productId}/move`, request);
      if (body === undefined) return 'moved';
      if (!moveProductResponseSchema.safeParse(body).success) {
        throw libraryError('unexpected_response');
      }
      return 'already-moved';
    },

    async registerFile(vaultId, { id, bytes }) {
      const request: RegisterFileRequest = { id, bytes };
      await http.post(`/api/library/vaults/${vaultId}/files`, request);
    },

    async arrivedChunks(fileId) {
      const body = await aboutFile(http.get(fileOf(fileId)));
      const status = fileStatusResponseSchema.safeParse(body).data;
      if (!status) throw libraryError('unexpected_response');
      return status.arrived;
    },

    async putChunk(fileId, index, chunk) {
      await aboutFile(http.putBytes(chunkOf(fileId, index), chunk));
    },

    chunk: (fileId, index, bytes) => aboutFile(http.getBytes(chunkOf(fileId, index), bytes)),

    async removeFile(fileId) {
      await aboutFile(http.delete(fileOf(fileId)));
    },

    async usage() {
      const usage = usageResponseSchema.safeParse(await http.get('/api/library/usage')).data;
      if (!usage) throw libraryError('unexpected_response');
      return { files: usage.files };
    },

    manual(url, signal) {
      const request: FetchManualRequest = { url };
      return http.postForBytes('/api/library/manuals', request, MAX_FILE_BYTES, signal);
    },

    async siteImages(url) {
      const request: FindSiteImagesRequest = { url };
      const body = await http.post('/api/library/site-images', request);
      const found = siteImagesResponseSchema.safeParse(body).data;
      if (!found) throw libraryError('unexpected_response');
      return found.images;
    },

    siteImage(url, signal) {
      const request: FetchSiteImageRequest = { url };
      return http.postForBytes(
        '/api/library/site-images/fetch',
        request,
        MAX_SITE_IMAGE_BYTES,
        signal,
      );
    },
  };
}

const fileOf = (fileId: string) => `/api/library/files/${fileId}`;
const chunkOf = (fileId: string, index: number) => `${fileOf(fileId)}/chunks/${String(index)}`;
const productsOf = (vaultId: string) => `/api/library/vaults/${vaultId}/products`;

function toState(product: SentProductState, decode: Encoding['decode']): ProductState {
  return product.record === null ? product : { ...product, record: decode(product.record) };
}

/** 並びを、JSON にする形に写す */
const signalOf = (signal: SignalSchedule): NonNullable<PutProductRequest['signal']> => ({
  ...signal,
  to: signal.to === 'all' ? signal.to : [...signal.to],
  ...('weekdays' in signal && { weekdays: [...signal.weekdays] }),
});
