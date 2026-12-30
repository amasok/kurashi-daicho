import { late } from './late-screen.tsx';

// どれも、同じ 1 つの塊にある。はじめに出る期限と一覧のほかは、ここから読む
const read = () => import('./record-screens.tsx');

export const LATE_DETAIL = late(async () => (await read()).DetailScreen);
export const LATE_PAGE = late(async () => (await read()).PageScreen);
export const LATE_MONEY = late(async () => (await read()).MoneyPane);
