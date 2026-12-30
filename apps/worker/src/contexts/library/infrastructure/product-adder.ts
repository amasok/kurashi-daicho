import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import {
  type Asked,
  reusable,
  send,
  type Shape,
  type Slots,
  type ValuesOf,
} from '../../../shared/statements.ts';
import type { AddRefusal, AgentWrite, SignalRefusal } from '../application/ports.ts';
import { latestChange } from './conditions.ts';
import {
  type RecordSignals,
  type SignalValues,
  type SignalValuesOf,
  type WriteConditions,
  writeResult,
  writeStatements,
  type WriteValues,
  writeValues,
} from './product-store.ts';

export interface AgentWriter {
  readonly accountId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
}

/** だれが書けるかの条件と、その人の 1 日の回数。agent と vault の表を使うので、app/ が渡す */
export type AgentAccess<Agent, Form> = (
  db: DrizzleD1Database,
  agent: Slots<Agent>,
  shape: Form,
) => Pick<WriteConditions, 'open' | 'writable' | 'vaultOpenable' | 'vaultWritable'> & {
  readonly withinLimit: SQL;
  readonly count: (when: SQL) => readonly BatchItem<'sqlite'>[];
};

/** 要求ごとに変わるもの */
export interface WriteRequest {
  readonly d1: D1Database;
  /** アプリ全体で、1 日に製品を書ける回数。画面からの分と合わせて数える */
  readonly writesPerDay: number;
  readonly signalValues: SignalValuesOf;
}

/**
 * エージェントが製品を足す。書く文は画面と同じで、だれが書けるかの条件だけを、セッションの代わりに
 * `access` が決める。文を使い回すので、読み込んだときに 1 度だけ呼び、要求ごとのものは後から渡す
 */
export function productAdder<Agent extends ValuesOf<Agent>, Form extends Shape>(
  access: AgentAccess<Agent, Form>,
  signals: RecordSignals,
) {
  const put = reusable<
    {
      write: WriteValues & { readonly compared: number };
      agent: Agent;
      signal: SignalValues;
    },
    { readonly agent: Form; readonly signal: boolean }
  >()((db, { write, agent, signal }, shape) => {
    const { withinLimit, ...conditions } = access(db, agent, shape.agent);
    return writeStatements<'vault-changed' | 'account-daily-limit'>(
      ...([db, write, false, signals, shape.signal ? signal : undefined] as const),
      {
        ...conditions,
        checks: [
          ['account-daily-limit', withinLimit],
          // 似たものがないと確かめた後に、何か足されていないか
          ['vault-changed', sql`${latestChange(write.vaultId)} = ${write.compared}`],
        ],
      },
    );
  });

  return <Writer extends AgentWriter>(
    { d1, writesPerDay, signalValues }: WriteRequest,
    asked: Asked<Writer, Agent, Form>,
  ) => ({
    async add(
      writer: Writer,
      { compared, signal, ...write }: AgentWrite,
      now: number,
    ): Promise<'done' | AddRefusal | SignalRefusal> {
      const { accountId, vaultId, keyVersion } = writer;
      const added = { ...write, vaultId, keyVersion, baseVersion: 0, deleted: false, fileIds: [] };
      const agent = asked(writer, now);
      const [decided, blocked] = await send(
        d1,
        put(
          { agent: agent.shape, signal: signal !== undefined },
          {
            write: { ...writeValues(accountId, added, writesPerDay, now), compared },
            agent: agent.values,
            signal: signalValues(signal, now),
          },
        ),
      );
      const result = writeResult(decided, blocked);
      // ファイルを渡していないので、そのせいで断られることはない
      if (typeof result === 'object') throw new Error('unexpected refusal');
      return result;
    },
  });
}
