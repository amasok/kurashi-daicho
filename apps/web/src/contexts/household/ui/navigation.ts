const VAULTS_PATH = '/settings/vaults';
export const NEW_PATH = `${VAULTS_PATH}/new`;
export const JOIN_PATH = `${VAULTS_PATH}/join`;
/** 届いた名前の招待。同じ保管庫からは 1 つまで */
export const receivedPath = (id: string): string => `${VAULTS_PATH}/received/${id}`;
export const vaultPath = (id: string): string => `${VAULTS_PATH}/${id}`;
export const invitePath = (id: string): string => `${vaultPath(id)}/invite`;
/** 人を外すか確かめ直して、鍵を入れ替える */
export const rotatePath = (id: string): string => `${vaultPath(id)}/key`;
export const namesPath = (id: string): string => `${vaultPath(id)}/names`;
export const memberPath = (id: string, accountId: string): string =>
  `${vaultPath(id)}/people/${accountId}`;
/** オーナーを譲る。`accountId` は、譲り受ける人 */
export const handoverPath = (id: string, accountId: string): string =>
  `${vaultPath(id)}/handover/${accountId}`;

/** オーナーが、あとを頼む人を選ぶ */
export const successorPath = (id: string): string => `${vaultPath(id)}/successor`;
/** あとを頼まれた人が、オーナーを引き継ぐ */
export const takeoverPath = (id: string): string => `${vaultPath(id)}/takeover`;

type InsideScreen = 'invite' | 'key' | 'names' | 'successor' | 'takeover';

export type VaultRoute =
  | { readonly screen: 'new' | 'join' }
  /** 1 つの保管庫と、その先の画面 */
  | { readonly screen: 'vault' | InsideScreen; readonly id: string }
  | { readonly screen: 'received'; readonly household: string }
  | { readonly screen: 'person' | 'handover'; readonly id: string; readonly accountId: string };

/** 保管庫の画面でなければ null */
export function vaultRouteOf(path: string): VaultRoute | null {
  if (path === NEW_PATH) return { screen: 'new' };
  if (path === JOIN_PATH) return { screen: 'join' };
  const [, household] = /^\/settings\/vaults\/received\/([^/]+)$/.exec(path) ?? [];
  if (household !== undefined) return { screen: 'received', household };
  const [, id, screen, people, accountId] =
    /^\/settings\/vaults\/([^/]+)(?:\/(?:(invite|key|names|successor|takeover)|(people|handover)\/([^/]+)))?$/.exec(
      path,
    ) ?? [];
  if (id === undefined) return null;
  if (accountId !== undefined) {
    return { screen: people === 'handover' ? 'handover' : 'person', id, accountId };
  }
  return { screen: (screen as InsideScreen | undefined) ?? 'vault', id };
}

export const isVaultPath = (path: string): boolean => vaultRouteOf(path) !== null;
