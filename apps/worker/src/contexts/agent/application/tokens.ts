import { changeKeys, type Notice, type OpenSession } from '../../identity/index.ts';
import type { AgentDependencies, CreateRefusal, NewAgentToken } from './ports.ts';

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
