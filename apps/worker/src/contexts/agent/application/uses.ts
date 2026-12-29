import type { AgentUseCounts, McpDependencies } from './ports.ts';

interface Tally {
  /** 1 日の回数に数えた。引数の間違いや、上限の後では数えない */
  isCounted: boolean;
  writes: number;
  deletes: number;
}

/**
 * 道具の 1 回の呼び出しで、何件を書いて何件を消したかを数える。何を書いたかは見ない
 * @returns 道具に渡すものと、数えた結果。数えない呼び出しなら null
 */
export function watchUse<Server extends McpDependencies>(
  server: Server,
): { readonly watched: Server; readonly counts: () => AgentUseCounts | null } {
  const tally: Tally = { isCounted: false, writes: 0, deletes: 0 };
  const { sessions, adder, editor, reminders } = server;
  const watched: Server = {
    ...server,
    sessions: {
      ...sessions,
      countCall: async (...given) => {
        const outcome = await sessions.countCall(...given);
        if (outcome === 'counted') tally.isCounted = true;
        return outcome;
      },
    },
    adder: {
      add: async (...given) => {
        const outcome = await adder.add(...given);
        if (outcome === 'done') tally.writes += 1;
        return outcome;
      },
    },
    editor: {
      write: async (writer, edit, now) => {
        const outcome = await editor.write(writer, edit, now);
        if (outcome === 'done') tally[edit.action === 'delete' ? 'deletes' : 'writes'] += 1;
        return outcome;
      },
    },
    reminders: reminders && {
      ...reminders,
      complete: async (...given) => {
        const outcome = await reminders.complete(...given);
        if (outcome === 'done') tally.writes += 1;
        return outcome;
      },
    },
  };
  return {
    watched,
    counts: () => {
      const { isCounted, writes, deletes } = tally;
      // 書かなかった呼び出しは、読んだ 1 回と数える
      return isCounted ? { reads: writes + deletes === 0 ? 1 : 0, writes, deletes } : null;
    },
  };
}
