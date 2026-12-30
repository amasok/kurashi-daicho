import type { AgentToken } from '@torisetsu/crypto';
import {
  accepts,
  addCareRecord,
  addCareTask,
  type CalendarDate,
  careLogOf,
  type CareTask,
  isSameName,
  kindOf,
  odometerMismatch,
  type OdometerReading,
  type Product,
  similarTo,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import {
  CARE_PROBLEMS,
  type CareIntervalToAdd,
  type CareProblem,
  holdsCare,
  newCareId,
  shownCareRecord,
  shownTask,
  tasksOf,
} from './care.ts';
import { withRecentFuel } from './fuel.ts';
import { duplicatesSince, type RecordPlan, recordToNamed } from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import { summaryOf } from './products.ts';

/** 形と長さは、もう確かめてある。`id` か `name` と、`taskId` か `task` の、それぞれ片方だけがある */
export interface CareToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly taskId?: string | undefined;
  readonly task?: string | undefined;
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly price?: number | undefined;
  readonly shop?: string | undefined;
  readonly odometer?: number | undefined;
  readonly note?: string | undefined;
  /** 同じ名前も似た名前もなければ、この間隔で、やることも一緒に作る */
  readonly createTask?: CareIntervalToAdd | undefined;
  /** 前の記録とつじつまの合わない走行距離でも、正しいと分かっている */
  readonly odometerChecked?: boolean | undefined;
  /** 同じ日でも、別の 1 回だと分かっている記録の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
  readonly cursor?: string | undefined;
}

/**
 * 車か家の、やった記録を 1 つ足す (docs/care.md の「エージェント」)。
 * どれに足すかが 1 つに決まらないか、もう記録してあるか、走行距離がおかしければ、書かずに返す
 */
export function recordCare(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  input: CareToRecord,
) {
  const { every, unit, distance, ...rest } = input.createTask ?? {};
  allRead(rest);
  return recordToNamed(dependencies, session, token, input, {
    asked: [
      ...['record_care', input.name, input.taskId, input.task, input.on, input.price, input.shop],
      ...[input.odometer, input.note, input.createTask && [every, unit, distance]],
      ...[input.odometerChecked, [...(input.notDuplicateOf ?? [])].sort()],
    ],
    holds: holdsCare,
    otherwise: 'not-cared',
    plan: (product, sealed, at, today) => planOf(product, sealed, input, at, today),
  });
}

type CareAnswer = { readonly product: ReturnType<typeof summaryOf> } & (
  | {
      readonly status: 'ambiguous-task' | 'missing-task';
      readonly tasks: readonly ReturnType<typeof shownTask>[];
    }
  | {
      readonly status: 'duplicate';
      readonly duplicates: readonly ReturnType<typeof shownCareRecord>[];
    }
  | {
      readonly status: 'odometer';
      /** いちばん日付の近い、つじつまの合わない記録 */
      readonly odometerMismatch: OdometerReading;
    }
);
type CarePlan = RecordPlan<
  CareProblem | 'unsupported-item',
  CareAnswer,
  ReturnType<typeof recordedOf>
>;

function planOf(
  product: Product,
  sealed: SealedProduct,
  input: Omit<CareToRecord, 'id' | 'name' | 'cursor'>,
  at: number,
  today: CalendarDate,
): CarePlan {
  const {
    taskId,
    task: taskName,
    on: givenOn,
    createTask,
    price,
    shop,
    odometer,
    ...others
  } = input;
  const { note, odometerChecked, notDuplicateOf, ...rest } = others;
  allRead(rest);
  // 家には、走行距離がない
  if (
    (odometer !== undefined || createTask?.distance !== undefined) &&
    !accepts(kindOf(product), 'vehicle')
  ) {
    return { refusal: 'unsupported-item' };
  }
  const shown = { product: summaryOf(sealed, product, today) };
  const { editedAt } = product;
  const chosen = chooseTask(product.care ?? [], { taskId, task: taskName });
  let task: CareTask;
  let base = product;
  if ('task' in chosen) {
    task = chosen.task;
  } else if (chosen.tasks.length > 0) {
    const tasks = chosen.tasks.map(shownTask);
    return { answer: { status: 'ambiguous-task', tasks, ...shown } };
  } else if (!createTask || taskName === undefined) {
    const tasks = (product.care ?? []).map(shownTask);
    return { answer: { status: 'missing-task', tasks, ...shown } };
  } else {
    task = { id: newCareId(), name: taskName, ...createTask } as CareTask;
    const added = addCareTask(product, task, editedAt);
    if (typeof added === 'string') return { refusal: CARE_PROBLEMS[added] };
    base = added;
  }

  const on = (givenOn ?? today) as CalendarDate;
  const [since, known] = [duplicatesSince(givenOn, at), new Set(notDuplicateOf)];
  const duplicates = careLogOf(product, task.id).filter(
    (each) => each.on >= since && each.on <= on,
  );
  if (duplicates.some((each) => !known.has(each.id))) {
    return {
      answer: { status: 'duplicate', duplicates: duplicates.map(shownCareRecord), ...shown },
    };
  }
  // 直近の範囲より古い給油は、エージェントに見せない (docs/care.md の「エージェント」)
  const mismatch =
    odometer === undefined || odometerChecked
      ? undefined
      : odometerMismatch(withRecentFuel(product), { on, odometer });
  if (mismatch) {
    const odometerMismatch = { on: mismatch.on, odometer: mismatch.odometer };
    return { answer: { status: 'odometer', odometerMismatch, ...shown } };
  }

  const recordId = newCareId();
  const entry = { id: recordId, taskId: task.id, on, price, shop, odometer, note };
  const after = addCareRecord(base, entry, editedAt);
  if (typeof after === 'string') return { refusal: CARE_PROBLEMS[after] };
  const ids = { recordId, taskId: task.id, taskCreated: base !== product };
  return { after, done: (written) => recordedOf(written, ids, today) };
}

function recordedOf(
  written: Pick<SealedProduct, 'id' | 'version'> & { readonly product: Product },
  ids: { readonly recordId: string; readonly taskId: string; readonly taskCreated: boolean },
  today: CalendarDate,
) {
  const { product } = written;
  const record = product.careLog?.find(({ id }) => id === ids.recordId);
  return {
    status: 'recorded',
    taskCreated: ids.taskCreated,
    record: record && shownCareRecord(record),
    task: tasksOf(product, today)?.find(({ id }) => id === ids.taskId),
    product: summaryOf(written, product, today),
  } as const;
}

/** @returns 1 つに決まれば `task`。決まらなければ、同じ名前か似た名前の `tasks`。なければ空 */
function chooseTask(
  care: readonly CareTask[],
  { taskId, task: name = '' }: Pick<CareToRecord, 'taskId' | 'task'>,
): { readonly task: CareTask } | { readonly tasks: readonly CareTask[] } {
  const same = care.filter((each) =>
    taskId === undefined ? isSameName(name, each.name) : each.id === taskId,
  );
  const [task] = same;
  if (task && same.length === 1) return { task };
  if (same.length > 1 || taskId !== undefined) return { tasks: same };
  const isLike = similarTo({ name });
  return { tasks: care.filter((each) => isLike({ name: each.name })) };
}
