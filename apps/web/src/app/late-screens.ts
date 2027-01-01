import { late } from '../contexts/library/ui/late-screen.tsx';

// 設定から先と書き出しは、同じ 1 つの塊にある
const read = () => import('./settings-screens.tsx');

export const LATE_SETTINGS = late(async () => (await read()).SettingsScreens);
/** オーナーが替わることの画面 */
export const LATE_OWNER = late(
  async () => (await import('../contexts/household/ui/owner-screens.tsx')).OwnerScreens,
);
export const LATE_EXPORT = late(async () => (await read()).ExportPage);
