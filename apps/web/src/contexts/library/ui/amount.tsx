import { everyText, priceText } from './messages.ts';

/** 金額。画面に出すときは、必ずこれを使う。後で、隠すスイッチをここだけで効かせるため */
export function Amount({
  value,
  every,
}: {
  value: number;
  /** 何か月ごとに払うか。続く支払いのときだけ */
  every?: number | undefined;
}) {
  return (
    <>
      {every !== undefined && `${everyText(every)} `}
      {priceText(value)}
    </>
  );
}
