import { warrantyGroups } from '@torisetsu/domain/library';
import type { ProductEntry } from '../application/state.ts';
import { SelectField } from './fields.tsx';
import { warrantyTitle } from './messages.ts';

/** どの保証の書類かを選ぶ欄。保証を分けて見せていない製品には出さない */
export function WarrantyChoice({
  product,
  label = 'どの保証の書類ですか',
  chosen,
  onChoose,
}: {
  product: ProductEntry['product'];
  label?: string;
  /** 保証の ID。結び付けなければ undefined */
  chosen: string | undefined;
  onChoose: (warrantyId: string | undefined) => void;
}) {
  const groups = warrantyGroups(product);
  if (groups.length === 0) return null;
  const titles = groups.map(({ warranty }) => warrantyTitle(warranty));
  return (
    <SelectField
      label={label}
      name={label}
      value={chosen ?? ''}
      options={[
        ['', '決めない'],
        ...groups.map(({ warranty: { id } }, index) => {
          const title = titles[index] ?? '';
          // 名前がなくて見分けられないものは、並んでいる順番で見分ける
          const isSame = titles.filter((other) => other === title).length > 1;
          return [id, isSame ? `${title}（${String(index + 1)} つ目）` : title] as const;
        }),
      ]}
      onChange={(value) => {
        onChoose(value === '' ? undefined : value);
      }}
    />
  );
}
