const VAULTS_PATH = '/settings/vaults';
export const NEW_PATH = `${VAULTS_PATH}/new`;
export const JOIN_PATH = `${VAULTS_PATH}/join`;
export const vaultPath = (id: string): string => `${VAULTS_PATH}/${id}`;
export const invitePath = (id: string): string => `${vaultPath(id)}/invite`;

export type VaultRoute =
  | { readonly screen: 'new' | 'join' }
  /** 1 つの保管庫と、そこに人を招く画面 */
  | { readonly screen: 'vault' | 'invite'; readonly id: string };

/** 保管庫の画面でなければ null */
export function vaultRouteOf(path: string): VaultRoute | null {
  if (path === NEW_PATH) return { screen: 'new' };
  if (path === JOIN_PATH) return { screen: 'join' };
  const [, id, rest] = /^\/settings\/vaults\/([^/]+)(\/invite)?$/.exec(path) ?? [];
  if (id === undefined) return null;
  return { screen: rest === undefined ? 'vault' : 'invite', id };
}

export const isVaultPath = (path: string): boolean => vaultRouteOf(path) !== null;
