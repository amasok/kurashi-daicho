import { describe, expect, it } from 'vitest';
import { type Conflict, mergeProducts, type ProductVersions, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { document, file, id, product, warranty } from './test-support.ts';

type Fields = Record<string, unknown>;
interface Item extends Fields {
  id: string;
  deletedAt?: number;
}
interface Loose extends Fields {
  warranties: Item[];
  documents: Item[];
  deletedAt?: number;
}

/** 種を固定した乱数 (mulberry32)。落ちたときは、同じ種で再現できる */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}
type Random = ReturnType<typeof random>;

const newWarranty = (next: Random, number: number): Item => ({
  ...warranty,
  id: id(number),
  months: 1 + next(3),
});
const newDocument = (next: Random, number: number): Item => ({
  ...document,
  id: id(number),
  name: `書類${String(next(3))}`,
  files: [{ ...file, id: id(number + 100) }],
});

function baseProduct(next: Random): Loose {
  const base = {
    ...product,
    warranties: [11, 12, 13].filter(() => next(3) > 0).map((n) => newWarranty(next, n)),
    documents: [21, 22, 23].filter(() => next(3) > 0).map((n) => newDocument(next, n)),
  } as unknown as Loose;
  if (next(8) === 0) base.deletedAt = 100;
  return base;
}

/** 片方の端末での直し方。消した日時は、端末ごとに違う値にする */
function edit(next: Random, base: Loose, time: number): Loose {
  // JSON の写しは、__proto__ という名前の項目も自分の項目として残す
  const copy = JSON.parse(JSON.stringify(base)) as Loose;
  copy.editedAt = time;
  for (let count = next(4); count > 0; count -= 1) {
    const documents = copy.documents;
    const warranties = copy.warranties;
    const target = documents[next(documents.length || 1)];
    const other = warranties[next(warranties.length || 1)];
    switch (next(14)) {
      case 0:
        copy.name = `名前${String(next(3))}`;
        break;
      case 1:
        if (next(2)) delete copy.maker;
        else copy.maker = `会社${String(next(3))}`;
        break;
      case 2:
        if (next(2)) delete copy.deletedAt;
        else copy.deletedAt = time;
        break;
      case 3:
        copy[next(2) ? 'future' : '__proto__x'] = next(3);
        break;
      case 4:
        Object.defineProperty(copy, '__proto__', {
          value: next(3),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        break;
      case 5:
        if (other) other.months = 1 + next(3);
        break;
      case 6:
        if (other) other.note = next(3);
        break;
      case 7:
        copy.warranties = warranties.filter((item) => item !== other);
        break;
      case 8: {
        const number = 14 + next(2);
        if (!warranties.some((item) => item.id === id(number)))
          warranties.push(newWarranty(next, number));
        break;
      }
      case 9:
        if (target) target.name = `書類${String(next(3))}`;
        break;
      case 10:
        if (target && next(2)) target.deletedAt = time;
        else if (target) delete target.deletedAt;
        break;
      case 11:
        copy.documents = documents.filter((item) => item !== target);
        break;
      case 12: {
        const number = 24 + next(2);
        if (!documents.some((item) => item.id === id(number)))
          documents.push(newDocument(next, number));
        break;
      }
      case 13:
        if (target) target.note = next(3);
        break;
    }
  }
  return copy;
}

const run = (versions: Record<'base' | Side, Loose>, choices?: Record<string, Side>) =>
  mergeProducts(versions as unknown as ProductVersions, choices);
const other = (side: Side): Side => (side === 'mine' ? 'theirs' : 'mine');
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => Object.hasOwn(b, name) && same((a as Fields)[name], (b as Fields)[name]))
  );
};
/** 並びの順を除いて比べる形 */
const unordered = (value: Product) => {
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return {
    ...value,
    warranties: [...value.warranties].sort(byId),
    documents: [...value.documents].sort(byId),
  };
};

/** 片方だけが変えた項目が、結果に残っているか */
function lost(versions: Record<'base' | Side, Loose>, result: Loose): string[] {
  const missing: string[] = [];
  for (const side of ['mine', 'theirs'] as const) {
    const { base } = versions;
    const changed = versions[side];
    const untouched = versions[other(side)];
    const only = (pick: (value: Loose) => unknown, name: string) => {
      const [from, to] = [pick(base), pick(changed)];
      if (!same(from, to) && same(from, pick(untouched)) && !same(pick(result), to))
        missing.push(`${side} ${name}`);
    };
    const names = new Set([base, changed].flatMap((value) => Object.keys(value)));
    for (const name of names) {
      if (['warranties', 'documents', 'editedAt', 'deletedAt'].includes(name)) continue;
      only((value) => (Object.hasOwn(value, name) ? value[name] : undefined), name);
    }
    for (const list of ['warranties', 'documents'] as const) {
      const ids = new Set([base, changed].flatMap((value) => value[list].map((item) => item.id)));
      for (const key of ids) {
        only((value) => value[list].find((item) => item.id === key), `${list} ${key}`);
      }
    }
  }
  return missing;
}

const SEEDS = 20_000;

describe('乱数で作った 3 つの記録をまとめる', () => {
  // CI では 5 秒ほどかかる
  it(
    '片方だけの変更が残り、読める形になり、入れ替えても同じ結論になる',
    { timeout: 60_000 },
    () => {
      const seen = { merged: 0, conflicted: 0, 'update-required': 0 };
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const next = random(seed);
        const base = baseProduct(next);
        const versions = { base, mine: edit(next, base, 2000), theirs: edit(next, base, 3000) };
        const swapped = { base, mine: versions.theirs, theirs: versions.mine };
        const first = run(versions);
        const reverse = run(swapped);
        seen[first.status] += 1;
        expect(reverse.status, `seed ${String(seed)}`).toBe(first.status);

        const conflicts: readonly Conflict[] = first.status === 'conflicted' ? first.conflicts : [];
        if (reverse.status === 'conflicted') {
          expect(reverse.conflicts.map((c) => c.key).sort(), `seed ${String(seed)}`).toEqual(
            conflicts.map((c) => c.key).sort(),
          );
        }
        const choices: Record<string, Side> = {};
        for (const { key } of conflicts) choices[key] = next(2) ? 'mine' : 'theirs';
        const done = run(versions, choices);
        const doneReverse = run(
          swapped,
          Object.fromEntries(Object.entries(choices).map(([key, side]) => [key, other(side)])),
        );
        if (first.status === 'update-required') continue;
        if (done.status !== 'merged' || doneReverse.status !== 'merged') {
          expect.fail(`seed ${String(seed)}: ${done.status} / ${doneReverse.status}`);
        }
        expect(parseProduct(JSON.stringify(done.product)), `seed ${String(seed)}`).toEqual({
          status: 'editable',
          product: done.product,
        });
        expect(unordered(doneReverse.product), `seed ${String(seed)}`).toEqual(
          unordered(done.product),
        );
        // 消す側を選んだときも、選ばなくてよい項目の変更は残る
        expect(lost(versions, done.product as unknown as Loose), `seed ${String(seed)}`).toEqual(
          [],
        );
      }
      // どの分かれ道も通っていること
      for (const count of Object.values(seen)) expect(count).toBeGreaterThan(SEEDS / 100);
    },
  );
});
