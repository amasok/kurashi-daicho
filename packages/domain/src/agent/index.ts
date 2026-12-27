/** エージェントのトークンが使える長さ (ミリ秒)。延ばせない */
export const AGENT_TOKEN_LIFETIME = 90 * 24 * 60 * 60_000;

/** 1 人が同時に使えるトークンの数。断るのはサーバー */
export const MAX_AGENT_TOKENS = 5;

/** エージェントに付ける名前の長さの上限 */
export const MAX_AGENT_NAME_LENGTH = 40;

/** 選べる許可。閲覧は必ず付くので、ここには入れない */
export interface AgentPermissions {
  /** 製品を足す。人が入れた項目も書き換えられる */
  readonly canAdd: boolean;
  readonly canDelete: boolean;
}
