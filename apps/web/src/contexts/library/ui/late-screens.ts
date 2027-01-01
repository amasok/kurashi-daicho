import { late } from './late-screen.tsx';

// はじめに出る期限と一覧のほかは、ここの 2 つの塊から読む。両方で使うものは、bundler が 3 つ目に分ける
const readRecords = () => import('./record-screens.tsx');
const readMoney = () => import('./money-screens.tsx');

export const LATE_DETAIL = late(async () => (await readRecords()).DetailScreen);
export const LATE_PAGE = late(async () => (await readRecords()).PageScreen);
export const LATE_MONEY = late(async () => (await readMoney()).MoneyPane);
export const LATE_MONEY_DETAIL = late(async () => (await readMoney()).MoneyDetailScreen);
