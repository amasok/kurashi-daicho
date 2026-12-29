interface Item {
  readonly id: string;
}
/** 持ち主 (やること・持ち分) と、それに付くもの (やった記録・売買)。持ち主を消すと、付くものも一緒に消える */
interface Owned<Owner, Part> {
  readonly owners: readonly Owner[];
  readonly parts: readonly Part[];
}

/**
 * 片方が持ち主を消し、もう片方がそれを直すか、付くものを足していたら、持ち主も、一緒に消えたものも戻す。
 * 1 つずつ消したものは戻さない
 * @param merged まとめた並び。付くものは、上限で外す前のもの
 */
export function withRemoved<Owner extends Item, Part extends Item>(
  merged: Owned<Owner, Part>,
  {
    base,
    mine,
    theirs,
  }: {
    readonly base: Owned<Owner, Part> | null;
    readonly mine: Owned<Owner, Part>;
    readonly theirs: Owned<Owner, Part>;
  },
  ownerOf: (part: Part) => string,
): Owned<Owner, Part> {
  const listed = idsOf(merged.owners);
  const needed = new Set(merged.parts.map(ownerOf));
  const others = new Map(
    [base, mine, theirs].flatMap((version) =>
      (version?.owners ?? []).map((owner) => [owner.id, owner]),
    ),
  );
  const owners = [
    ...merged.owners,
    ...[...others.values()].filter(({ id }) => needed.has(id) && !listed.has(id)),
  ];
  const [before, kept, known] = [idsOf(base?.owners), idsOf(owners), idsOf(merged.parts)];
  const removedWith = (removing: Owned<Owner, Part>, other: Owned<Owner, Part>) => {
    const left = idsOf(removing.owners);
    return other.parts.filter((part) => {
      const owner = ownerOf(part);
      return before.has(owner) && !left.has(owner) && kept.has(owner) && !known.has(part.id);
    });
  };
  return {
    owners,
    parts: [...merged.parts, ...removedWith(mine, theirs), ...removedWith(theirs, mine)],
  };
}

const idsOf = (list: readonly Item[] = []): ReadonlySet<string> =>
  new Set(list.map(({ id }) => id));
