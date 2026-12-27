import type {
  EraseRefusal,
  FileRefusal,
  LibraryDependencies,
  OpenSession,
  ProductKey,
  ProductWrite,
  Refusal,
} from './ports.ts';

/** D1 を前の時点に戻すと、同じ版の番号が別の中身に付き直されるので、版より先に世代を比べる */
type Outcome = 'done' | 'generation-changed' | Refusal;

export async function putProduct(
  { products, generation, now }: LibraryDependencies,
  session: OpenSession,
  { generation: known, ...write }: ProductWrite & { readonly generation: number },
): Promise<Outcome | FileRefusal> {
  if (known !== generation) return 'generation-changed';
  return products.put(session, write, now());
}

export async function purgeProduct(
  { products, generation, now }: LibraryDependencies,
  session: OpenSession,
  {
    generation: known,
    version,
    ...product
  }: ProductKey & { readonly generation: number; readonly version: number },
): Promise<Outcome | EraseRefusal> {
  if (known !== generation) return 'generation-changed';
  return products.purge(session, product, version, now());
}
