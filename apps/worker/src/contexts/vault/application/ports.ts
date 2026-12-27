export interface VaultKeyWrap {
  readonly id: string;
  readonly kind: 'personal';
  readonly keyVersion: number;
  readonly keyWrap: string;
}

/** 登録のときに作る自分だけの保管庫か、家族を作るときの保管庫 */
export interface NewVault {
  readonly id: string;
  /** 本人の AK から導いた鍵で包んだ VK */
  readonly keyWrap: string;
  readonly ownerId: string;
  readonly createdAt: number;
}

/** エージェントのトークンから導いた鍵で包んだ VK */
export interface AgentKeyWrap {
  readonly tokenId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
  readonly createdAt: number;
}

export interface VaultStore {
  /** アカウントの、自分だけの保管庫と、いまの版の鍵の包み。家族の保管庫は返さない */
  listKeyWraps(accountId: string): Promise<VaultKeyWrap[]>;
}
