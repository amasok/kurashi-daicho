/** 利回り。求められなければ「まだ」にする。0 % とは違う */
export const yieldText = (rate: number | undefined): string =>
  rate === undefined
    ? 'まだ'
    : `${(rate * 100).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
