import { changeKeys, hashOf, type Notice, type OpenSession } from '../../identity/index.ts';
import type { AgentRestChange, AgentVaultSetting } from '@torisetsu/domain/agent';
import type {
  AgentDependencies,
  CreateRefusal,
  NewAgentToken,
  RestRefusal,
  SettingRefusal,
} from './ports.ts';

/** 作れたら、本人に送る知らせを返す。送り直しで、もう作れていたときの知らせは null */
export async function createAgentToken(
  { tokens, now }: AgentDependencies,
  session: OpenSession,
  { authKey, ...token }: NewAgentToken & { readonly authKey: string },
): Promise<{ readonly notice: Notice | null } | { readonly refusal: CreateRefusal }> {
  let result: 'created' | 'resumed' | CreateRefusal = 'created';
  const notice = await changeKeys(
    { now },
    session,
    { authKey },
    'agent-connected',
    async (change) => {
      result = await tokens.create(token, change);
      return result === 'created';
    },
  );
  if (notice) return { notice };
  // 上の関数の中で入れ替わることを、型は追えない
  const refused = result as 'resumed' | CreateRefusal;
  return refused === 'resumed' ? { notice: null } : { refusal: refused };
}

/** 自分だけの保管庫の、エージェントの設定を変える。鍵の変更ではないので、知らせのメールは送らない */
export async function setAgentVault(
  { vault, now }: AgentDependencies,
  session: OpenSession,
  change: { readonly setting: AgentVaultSetting } & (
    { readonly allowed: false } | { readonly allowed: true; readonly authKey: string }
  ),
): Promise<'done' | SettingRefusal> {
  const { setting } = change;
  return vault.set(
    session,
    setting,
    change.allowed
      ? { allowed: true, authKeyHash: await hashOf(change.authKey) }
      : { allowed: false },
    now(),
  );
}

/** 一時停止・再開・止まるまでの日数・資産を見せる範囲・使える国の変更。鍵の変更ではないので、知らせのメールは送らない */
export async function changeRest(
  { rest, now }: AgentDependencies,
  session: OpenSession,
  id: string,
  change: AgentRestChange,
  authKey: string | undefined,
): Promise<'done' | RestRefusal> {
  const authKeyHash = authKey === undefined ? null : await hashOf(authKey);
  return rest.change(session, id, change, authKeyHash, now());
}
