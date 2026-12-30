import { agentText, oneLine, type Product } from '@torisetsu/domain/library';

/**
 * エージェントが指した保証の ID。`id` か、付けた名前で指す。同じ名前が 2 つあれば、どちらか決められない
 * @returns 見つからなければ undefined
 */
export function warrantyIdOf(
  { warranties }: Pick<Product, 'warranties'>,
  given: string,
): string | undefined {
  const found =
    warranties.find(({ id }) => id === given) ??
    onlyOne(
      warranties.filter(
        ({ name }) => name !== undefined && agentText(oneLine(name)).trim() === given,
      ),
    );
  return found?.id;
}

const onlyOne = <Item>(items: readonly Item[]): Item | undefined =>
  items.length === 1 ? items[0] : undefined;

/** 渡された保証を、どれも 1 つに決められるか。null は外すこと */
export const hasWarranties = (
  product: Pick<Product, 'warranties'>,
  given: readonly (string | null | undefined)[],
): boolean => given.every((each) => each == null || warrantyIdOf(product, each) !== undefined);
