import type { DividendRecord } from './product.ts';
import { shortHash } from './short-hash.ts';

type Paid = Pick<DividendRecord, 'on' | 'amount'>;

/** 「資産の更新」で入れる、入った配当の ID。日付と額で決める */
export const paidDividendId = ({ on, amount }: Paid): string =>
  shortHash(`paid ${on} ${String(amount)}`);

/**
 * 「資産の更新」で入れたままで、だれも直していないか。人が日付か額を直すか、手取りを足せば、ID と合わなくなる。
 * 印を付けないので、人が入れたものとはこれで見分ける (docs/assets.md の「確かめてもらうもの」)
 */
export const isRoutinePaid = ({
  id,
  received,
  ...paid
}: Paid & Pick<DividendRecord, 'id' | 'received'>): boolean =>
  received === undefined && id === paidDividendId(paid);
