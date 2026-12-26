import { idSchema } from '@torisetsu/contract/encoding';
import {
  listProductsQuerySchema,
  type ListProductsResponse,
  type ProductState,
  purgeProductRequestSchema,
  putProductRequestSchema,
  type PutProductResponse,
  type UsageResponse,
} from '@torisetsu/contract/library';
import type { ErrorResponse } from '@torisetsu/contract/system';
import { type Context, Hono } from 'hono';
import type { z } from 'zod';
import { hasState, type Session } from '../../identity/index.ts';
import { MAX_RECORD_BYTES_TOTAL } from '../application/limits.ts';
import type { LibraryDependencies, OpenSession, StoredProduct } from '../application/ports.ts';
import { purgeProduct, putProduct } from '../application/products.ts';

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
  'generation-changed': [409, 'generation_changed'],
  'version-conflict': [409, 'version_conflict'],
  'vault-key-changed': [409, 'vault_key_changed'],
  'write-id-reused': [400, 'invalid_request'],
  'too-many-products': [409, 'product_limit_reached'],
  'storage-full': [409, 'record_storage_full'],
  'daily-limit': [429, 'daily_limit_reached'],
} as const satisfies Record<
  Exclude<Awaited<ReturnType<typeof putProduct>>, 'done'>,
  readonly [number, ErrorResponse['error']]
>;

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

  routes.get('/vaults/:vault/products', async (c) => {
    const { library, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const query = listProductsQuerySchema.safeParse(c.req.query()).data;
    if (!query) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const page = await library.products.list(opened, vaultId, query.after, library.now());
    if (!page) return refuse(c, 'not-found');
    return c.json<ListProductsResponse>({
      generation: library.generation,
      products: page.products.map(toState),
      more: page.more,
    });
  });

  routes.put('/vaults/:vault/products/:product', async (c) => {
    const { library, opened } = c.var;
    const key = readKey(c.req.param());
    if (!key) return refuse(c, 'not-found');
    const body = await readJson(c, putProductRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const { generation, writeId, baseVersion, keyVersion, record, deleted } = body;
    const outcome = await putProduct(library, opened, {
      ...key,
      generation,
      writeId,
      baseVersion,
      keyVersion,
      record,
      deleted,
    });
    if (outcome !== 'done') return refuse(c, outcome);
    return c.json<PutProductResponse>({ version: baseVersion + 1 });
  });

  routes.post('/vaults/:vault/products/:product/purge', async (c) => {
    const { library, opened } = c.var;
    const key = readKey(c.req.param());
    if (!key) return refuse(c, 'not-found');
    const body = await readJson(c, purgeProductRequestSchema);
    if (!body) return c.json<ErrorResponse>({ error: 'invalid_request' }, 400);
    const outcome = await purgeProduct(library, opened, { ...key, ...body });
    return outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);
  });

  routes.get('/usage', async (c) => {
    const { library, opened } = c.var;
    return c.json<UsageResponse>({
      records: {
        usedBytes: await library.products.recordBytes(opened.accountId),
        limitBytes: MAX_RECORD_BYTES_TOTAL.perAccount,
      },
    });
  });

  return routes;
}

/** ID の形でなければ、ないものと同じに扱う */
function readKey({ vault, product }: { vault: string; product: string }) {
  const [vaultId, productId] = [idSchema.safeParse(vault).data, idSchema.safeParse(product).data];
  return vaultId === undefined || productId === undefined ? undefined : { vaultId, productId };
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
  const { id, version, change, changedAt, keyVersion, record, deletedAt } = product;
  const state = { id, version, change, changedAt };
  return record === null ? { ...state, record } : { ...state, keyVersion, record, deletedAt };
}
