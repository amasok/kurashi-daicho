import { sql } from 'drizzle-orm';
import {
  type Asked,
  reusable,
  send,
  type Shape,
  type ValuesOf,
} from '../../../shared/statements.ts';
import type { AgentEdit, Refusal, SignalRefusal } from '../application/ports.ts';
import type { AgentAccess, AgentWriter, WriteRequest } from './product-adder.ts';
import {
  type RecordSignals,
  type SignalValues,
  writeResult,
  writeStatements,
  type WriteValues,
  writeValues,
} from './product-store.ts';

/**
 * エージェントが、いまある製品を直すか、「消したもの」に移す。書く文は画面と同じ。
 * 文を使い回すので、読み込んだときに 1 度だけ呼び、要求ごとのものは後から渡す
 */
export function productEditor<Agent extends ValuesOf<Agent>, Form extends Shape>(
  access: AgentAccess<Agent, Form>,
  signals: RecordSignals,
) {
  const put = reusable<
    { write: WriteValues; agent: Agent; signal: SignalValues },
    { readonly agent: Form; readonly deleted: boolean; readonly signal: boolean }
  >()((db, { write, agent, signal }, shape) => {
    const { withinLimit, ...conditions } = access(db, agent, shape.agent);
    const live = sql`EXISTS (SELECT 1 FROM products WHERE vault_id = ${write.vaultId} AND id = ${write.productId} AND deleted_at IS NULL)`;
    return writeStatements<'version-conflict' | 'account-daily-limit'>(
      ...([db, write, shape.deleted, signals, shape.signal ? signal : undefined] as const),
      {
        ...conditions,
        checks: [
          // 「消したもの」は、直せず、もう一度消すこともできない
          ['version-conflict', live],
          ['account-daily-limit', withinLimit],
        ],
      },
    );
  });

  /** @param askedFor すること (許可) ごとの、だれが書けるか */
  return <Writer extends AgentWriter>(
    { d1, writesPerDay, signalValues }: WriteRequest,
    askedFor: (action: AgentEdit['action']) => Asked<Writer, Agent, Form>,
  ) => ({
    async write(
      writer: Writer,
      { action, signal, ...edit }: AgentEdit,
      now: number,
    ): Promise<'done' | Refusal | SignalRefusal | 'account-daily-limit' | 'files-refused'> {
      const { accountId, vaultId, keyVersion } = writer;
      // 版 0 は「新しく足す」になる。足す道の、似たものの確かめを通らないので、ここでは受けない
      if (edit.baseVersion < 1) return 'version-conflict';
      const agent = askedFor(action)(writer, now);
      const deleted = action === 'delete';
      const written = { ...edit, vaultId, keyVersion, deleted };
      const [decided, blocked] = await send(
        d1,
        put(
          // 消すときは、決まりが付いていても使わない
          { agent: agent.shape, deleted, signal: !deleted && signal !== undefined },
          {
            write: writeValues(accountId, written, writesPerDay, now),
            agent: agent.values,
            signal: signalValues(signal, now),
          },
        ),
      );
      const result = writeResult(decided, blocked);
      return typeof result === 'object' ? 'files-refused' : result;
    },
  });
}
