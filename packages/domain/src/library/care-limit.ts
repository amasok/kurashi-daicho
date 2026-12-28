import { type CareRecord, type CareTask, MAX_CARE_RECORDS, type Product } from './product.ts';

// メンテをやった記録は、数の上限を超えたら外す。古い順だけで外すと、毎週の洗車が、数年に 1 度の
// バッテリー交換を押し出し、次の目安が出なくなる。いちばん多いやることの中から、古いものを外す

type WithLog = Pick<Product, 'careLog'>;

/** 古いか。同じ日なら、ID が小さいほう。並びの順では決めない。端末ごとに違うことがあるため */
const isOlder = (a: CareRecord, b: CareRecord): boolean =>
  a.on < b.on || (a.on === b.on && a.id < b.id);

/** 次に外すもの。どのやることも 1 回ずつなら、目安に使うので外さない */
function nextToDrop(records: readonly CareRecord[]): CareRecord | undefined {
  const tasks = new Map<string, { readonly oldest: CareRecord; readonly count: number }>();
  for (const record of records) {
    const task = tasks.get(record.taskId);
    const oldest = task && isOlder(task.oldest, record) ? task.oldest : record;
    tasks.set(record.taskId, { oldest, count: (task?.count ?? 0) + 1 });
  }
  let found: { readonly oldest: CareRecord; readonly count: number } | undefined;
  for (const task of tasks.values()) {
    const isNext =
      !found ||
      task.count > found.count ||
      (task.count === found.count && isOlder(task.oldest, found.oldest));
    if (isNext) found = task;
  }
  return found && found.count > 1 ? found.oldest : undefined;
}

/**
 * 上限に収める。新しい画面が上限を上げていて、どれかの記録がもう超えていれば、その数までは残す。
 * 入っているものだけで決まるので、どの端末でも同じものが外れる
 */
export function careWithin(
  records: readonly CareRecord[],
  ...versions: readonly WithLog[]
): readonly CareRecord[] {
  const limit = Math.max(MAX_CARE_RECORDS, ...versions.map(({ careLog = [] }) => careLog.length));
  let kept = records;
  while (kept.length > limit) {
    const dropped = nextToDrop(kept);
    if (!dropped) break;
    kept = kept.filter((record) => record !== dropped);
  }
  return kept;
}

/** 上限のために外れたもの。戻しても収まるか、ほかのものが外れるなら、人かエージェントが消したもの */
export function droppedCareRecords(before: WithLog, after: WithLog): CareRecord[] {
  const { careLog: left = [] } = after;
  const ids = new Set(left.map(({ id }) => id));
  return (before.careLog ?? []).filter(
    (record) => !ids.has(record.id) && !careWithin([...left, record], before).includes(record),
  );
}

interface CareVersions {
  readonly base: Pick<Product, 'care' | 'careLog'> | null;
  readonly mine: Pick<Product, 'care' | 'careLog'>;
  readonly theirs: Pick<Product, 'care' | 'careLog'>;
}

/**
 * 片方がやることを消し、もう片方がそれを直すか「やった」なら、やることも、一緒に消えた記録も戻す。
 * 戻さないと、新しい記録が何の記録か分からなくなり、何も消していない人の記録がなくなる。
 * もう一度消せば、どちらも消える。1 つずつ消した記録は戻さない
 * @param tasks まとめた、やること
 * @param records まとめた、やった記録。上限で外す前のもの
 */
export function withRemovedCare(
  tasks: readonly CareTask[],
  records: readonly CareRecord[],
  { base, mine, theirs }: CareVersions,
): { readonly care: readonly CareTask[]; readonly careLog: readonly CareRecord[] } {
  const listed = idsOf(tasks);
  const needed = new Set(records.map(({ taskId }) => taskId));
  const others = new Map(
    [base, mine, theirs].flatMap((version) => (version?.care ?? []).map((task) => [task.id, task])),
  );
  const care = [
    ...tasks,
    ...[...others.values()].filter(({ id }) => needed.has(id) && !listed.has(id)),
  ];
  const [before, kept, known] = [idsOf(base?.care), idsOf(care), idsOf(records)];
  const removedWith = (removing: CareVersions['mine'], other: CareVersions['mine']) => {
    const left = idsOf(removing.care);
    return (other.careLog ?? []).filter(
      ({ id, taskId }) =>
        before.has(taskId) && !left.has(taskId) && kept.has(taskId) && !known.has(id),
    );
  };
  return {
    care,
    careLog: [...records, ...removedWith(mine, theirs), ...removedWith(theirs, mine)],
  };
}

const idsOf = (list: readonly { readonly id: string }[] = []): ReadonlySet<string> =>
  new Set(list.map(({ id }) => id));
