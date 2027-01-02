import {
  canBeTargetOf,
  type ContractTarget,
  type Kind,
  MAX_TARGETS,
  targetOf,
} from '@torisetsu/domain/library';
import { shownKind } from './entries.ts';
import type { CountedSession, ToolDependencies } from './ports.ts';
import { type AnyProduct, HIDDEN, openProduct } from './records.ts';
import type { VaultKeys } from './session.ts';

// 契約と消耗品の対象を、ID をまとめて 1 つの文で読む (docs/contract-targets.md の「エージェント」)

/** 1 回に開く大きさ。`find_products` の 1 ページと同じ (docs/stage-4.md の「CPU」) */
const TARGET_BYTES = 100 * 1024;

/** 対象を付ける記録の種類と、対象の ID */
interface Links {
  readonly from: Kind;
  readonly ids: readonly string[];
}

/**
 * 渡した順の、対象の記録。ない・消した・開けない・対象になれない種類・見せない種類は、どれも `missing` にし、分けない。
 * `not-read` は、1 回に開ける大きさを超えた
 * @returns トークンか保管庫がもう使えなければ undefined
 */
async function openTargets(
  reader: ToolDependencies['products'],
  session: CountedSession,
  keys: VaultKeys,
  { from, ids }: Links,
  at: number,
): Promise<readonly (AnyProduct | 'missing' | 'not-read')[] | undefined> {
  const found = await reader.choose(session, [{ ids, recordBytes: TARGET_BYTES }], at);
  if (!found) return undefined;
  const rows = new Map(found.lists[0]?.map((row) => [row.id, row]));
  return Promise.all(
    ids.map(async (id) => {
      const row = rows.get(id);
      if (!row || row.deleted || row.record === null) return 'missing';
      if (row.record === 'too-much') return 'not-read';
      const product = await openProduct(
        session,
        keys,
        { ...row, record: row.record },
        // 資産は開かないので、株式分割の日は要らない
        undefined,
      );
      return product && product !== HIDDEN && canBeTargetOf(from, product) ? product : 'missing';
    }),
  );
}

/**
 * 新しく付ける対象を、記録に入れる形にする
 * @returns どれかが、使う保管庫の、消していない、対象になれる記録でなければ 'unknown-target'。読む大きさを超えたときも、
 * ほかの理由と分けない。トークンか保管庫がもう使えなければ undefined
 */
export async function readTargets(
  reader: ToolDependencies['products'],
  session: CountedSession,
  keys: VaultKeys,
  links: Links,
  at: number,
): Promise<readonly ContractTarget[] | 'unknown-target' | undefined> {
  if (links.ids.length === 0) return [];
  const opened = await openTargets(reader, session, keys, links, at);
  const targets = opened?.flatMap((each, index) =>
    typeof each === 'object' ? [targetOf(links.ids[index] ?? '', each)] : [],
  );
  return targets && targets.length < links.ids.length ? 'unknown-target' : targets;
}

/**
 * 付いている対象。開けないものも、外せるように ID を返す
 * @returns トークンか保管庫がもう使えなければ undefined
 */
export async function shownTargets(
  reader: ToolDependencies['products'],
  session: CountedSession,
  keys: VaultKeys,
  { from, ids }: Links,
  at: number,
) {
  const opened = await openTargets(
    reader,
    session,
    keys,
    { from, ids: ids.slice(0, MAX_TARGETS) },
    at,
  );
  return (
    opened &&
    ids.map((id, index) => {
      // 2 台の分をまとめて、上限を超えていることがある
      const product = opened[index] ?? 'not-read';
      if (product === 'missing') return { id, missing: true as const };
      if (product === 'not-read') return { id, notRead: true as const };
      const { name, nickname, disposedOn } = product;
      return { id, kind: shownKind(product), name, nickname, disposedOn };
    })
  );
}
