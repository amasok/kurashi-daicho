import {
  listProductsResponseSchema,
  type ProductState as SentProductState,
  type PurgeProductRequest,
  type PutProductRequest,
  putProductResponseSchema,
} from '@torisetsu/contract/library';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Bytes } from '@torisetsu/crypto';
import {
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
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
  version_conflict: 'version-conflict',
  generation_changed: 'generation-changed',
  product_limit_reached: 'too-many-products',
  record_storage_full: 'storage-full',
  invalid_request: 'rejected',
  payload_too_large: 'rejected',
  unsupported_media_type: 'rejected',
  vault_key_changed: 'rejected',
};

/** 失敗の理由を、LibraryError にする */
export const libraryError = (failure: keyof typeof CODES): LibraryError =>
  new LibraryError(CODES[failure] ?? 'trouble');

interface Http {
  readonly get: (path: string) => Promise<unknown>;
  readonly post: (path: string, body: object) => Promise<unknown>;
  readonly put: (path: string, body: object) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

/** @param http 自分の API を呼ぶ。失敗は `libraryError` で作った例外になる */
export function libraryApi(http: Http, { encode, decode }: Encoding): LibraryApi {
  return {
    async list(vaultId, after) {
      const body = await http.get(`${productsOf(vaultId)}?after=${String(after)}`);
      const page = listProductsResponseSchema.safeParse(body).data;
      if (!page) throw libraryError('unexpected_response');
      return { ...page, products: page.products.map((product) => toState(product, decode)) };
    },

    async put(vaultId, { productId, record, fileIds, ...write }) {
      const request: PutProductRequest = {
        ...write,
        record: encode(record),
        fileIds: [...fileIds],
      };
      const body = await http.put(`${productsOf(vaultId)}/${productId}`, request);
      const written = putProductResponseSchema.safeParse(body).data;
      if (written?.version !== write.baseVersion + 1) throw libraryError('unexpected_response');
    },

    async purge(vaultId, { id, generation, version }) {
      const request: PurgeProductRequest = { generation, version };
      await http.post(`${productsOf(vaultId)}/${id}/purge`, request);
    },
  };
}

const productsOf = (vaultId: string) => `/api/library/vaults/${vaultId}/products`;

function toState(product: SentProductState, decode: Encoding['decode']): ProductState {
  return product.record === null ? product : { ...product, record: decode(product.record) };
}
