import { late } from './late-screen.tsx';

// はじめに出る期限と一覧のほかは、ここの塊から読む。記録とお金の両方で使うものは、bundler が分ける
const readRecords = () => import('./record-screens.tsx');
const readMoney = () => import('./money-screens.tsx');

export const LATE_DETAIL = late(async () => (await readRecords()).DetailScreen);
export const LATE_PAGE = late(async () => (await readRecords()).PageScreen);
/** 期限の画面で、押したときに開く枠。最初の塊に余裕がないので、後から読む */
export const LATE_SHARE = late(async () => (await readRecords()).ShareSupplies);
/** 一覧で選んだものを、まとめて移す枠。一覧では選ぶまで使わないので、後から読む */
export const LATE_MOVE = late(async () => (await readRecords()).MoveChosen);
/** 写真と書類を足す画面。記録の塊の中で大きいので、分けて読む */
export const LATE_PHOTO = late(async () => (await import('./photo-form.tsx')).PhotoForm);
export const LATE_MONEY = late(async () => (await readMoney()).MoneyPane);
export const LATE_MONEY_DETAIL = late(async () => (await readMoney()).MoneyDetailScreen);
