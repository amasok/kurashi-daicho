import { late } from '../contexts/library/ui/late-screen.tsx';

// どちらも、同じ 1 つの塊にある
const read = () => import('./settings-screens.tsx');

export const LATE_SETTINGS = late(async () => (await read()).SettingsScreens);
export const LATE_EXPORT = late(async () => (await read()).ExportPage);
