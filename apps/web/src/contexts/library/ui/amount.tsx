import { createContext, use } from 'react';
import { everyText, HIDDEN_AMOUNT, priceText, signedPriceText } from './messages.ts';

const Hidden = createContext(false);

/** この下の画面で、金額を隠すかどうか。app/ が、端末の設定から渡す */
export const HiddenAmountsProvider = Hidden.Provider;
export const useAmountsHidden = (): boolean => use(Hidden);

/** 金額。画面に出すときは、必ずこれを使う。隠すスイッチは、ここで効く */
export function Amount({
  value,
  every,
  isSigned = false,
}: {
  value: number;
  /** 何か月ごとに払うか。続く支払いのときだけ */
  every?: number | undefined;
  /** 差なので、増えたら「+」を付ける */
  isSigned?: boolean;
}) {
  const hidden = useAmountsHidden();
  return (
    <>
      {every !== undefined && `${everyText(every)} `}
      {hidden ? HIDDEN_AMOUNT : (isSigned ? signedPriceText : priceText)(value)}
    </>
  );
}
