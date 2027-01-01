// 前の内容に戻すと、書き換える前の数と額に戻る。合わなくなるなら戻さない (docs/assets.md の「前の内容に戻す」)
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { itemsToCheck } from './agent-before.ts';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { keysOfGroups, undoGroups, undone, undoPlan } from './agent-undo.ts';
import { heldLot } from './holding.ts';
import { changedItems, isRoutineKey, itemValue } from './items.ts';
import { jsonBytes } from './json-bytes.ts';
import { operable, operated, operation } from './operations-property-support.ts';
import { MAX_LIVE_RECORD_BYTES, parseProduct, type Product } from './product.ts';
import { craftedRecord, SAMPLES } from './record-property-support.ts';

const NAME = '架空の係';
const NOW = Date.parse('2026-12-30T04:00:00Z');
const write = (before: Product, after: Product, at: number) =>
  editedByAgent(before, after, NAME, at);
const operations = (maxLength: number) => fc.array(operation, { minLength: 1, maxLength });
const figures = (product: Product) =>
  (product.lots ?? []).map((lot) => {
    const { quantity, average } = heldLot(product, lot);
    return [lot.id, quantity, average];
  });
const byId = (rows: readonly unknown[][]) =>
  rows.toSorted((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
const reread = (product: Product) => parseProduct(JSON.stringify(product));

/** 持ち分・売買・分割が、1 つでも変わったか */
const isHolding = (key: string) => /^(lot|trade|stockSplit):/.test(key);

/** その売買か持ち分の、持ち分の ID */
const lotOf = (key: string, ...products: readonly Product[]): string[] => {
  if (key.startsWith('lot:')) return [key.slice('lot:'.length)];
  return products.flatMap((product) => {
    const { lotId } = (itemValue(product, key).value ?? {}) as { lotId?: string };
    return lotId === undefined ? [] : [lotId];
  });
};

describe('前の内容に戻す', () => {
  it('まとめて戻すと、書き換える前の数と額と中身に戻り、読み直しても同じ', async () => {
    let all = 0;
    let whole = 0;
    await fc.assert(
      fc.property(operable, operations(6), operations(3), (sample, first, second) => {
        const before = operated(sample, first, NOW);
        const edited = write(before, operated(before, second, NOW + 100), NOW + 200);
        const groups = undoGroups(edited);
        if (groups.length === 0) return;
        const plan = undoPlan(edited, groups, NOW + 300);
        if (plan.groups.length === 0) return;
        const back = undone(edited, edited, keysOfGroups(plan.groups), NOW + 300);
        if (typeof back === 'string') throw new Error(back);
        expect(reread(back)).toEqual({ status: 'editable', product: back });
        for (const key of keysOfGroups(plan.groups))
          expect(uncheckedItems(back)).not.toContain(key);
        // 戻したもののほかは、変えない
        const left = keysOfGroups(plan.left);
        expect(itemsToCheck(back).filter((key) => !left.includes(key))).toEqual([]);
        all += 1;
        if (left.length > 0) return;
        whole += 1;
        // ふだんの値段と残高の更新は、確かめてもらわないので、戻すものにも入らない
        expect(changedItems(before, back).filter((key) => !isRoutineKey(key))).toEqual([]);
        expect(byId(figures(back))).toEqual(byId(figures(before)));
      }),
      { numRuns: 1500 },
    );
    // 断ってばかりでは、確かめたことにならない
    expect(all).toBeGreaterThan(300);
    expect(whole / all).toBeGreaterThan(0.6);
  });

  it('1 つずつ、どの順番で戻しても、ほかの項目を変えない', async () => {
    await fc.assert(
      fc.property(
        operable,
        operations(4),
        operations(4),
        fc.array(fc.nat({ max: 9 }), { maxLength: 6 }),
        (sample, first, second, picks) => {
          const before = operated(sample, first, NOW);
          let record = write(before, operated(before, second, NOW + 100), NOW + 200);
          for (const pick of picks) {
            const groups = undoGroups(record).filter(({ problem }) => !problem);
            const group = groups[pick % Math.max(1, groups.length)];
            if (!group) return;
            const keys = keysOfGroups([group]);
            const back = undone(record, record, keys, NOW + 300);
            if (typeof back === 'string') continue;
            expect(reread(back).status).toBe('editable');
            const splitDividends = group.changes.some(({ key }) => key.startsWith('stockSplit:'));
            expect(
              changedItems(record, back).filter(
                (key) => !keys.includes(key) && !(splitDividends && key.startsWith('dividend:')),
              ),
            ).toEqual([]);
            expect(changedItems(before, back).filter((key) => keys.includes(key))).toEqual([]);
            record = back;
          }
        },
      ),
      { numRuns: 1500 },
    );
  });

  it('エージェントの後に人が持ち分か売買を直していたら、同じ持ち分の数は戻さない', async () => {
    let found = 0;
    await fc.assert(
      fc.property(
        operable,
        operations(3),
        operations(3),
        operations(2),
        (sample, first, second, third) => {
          const before = operated(sample, first, NOW);
          const edited = write(before, operated(before, second, NOW + 100), NOW + 200);
          const fixed = operated(edited, third, NOW + 300);
          // 人が変えたものには印が残らないので、戻すものに入らない
          const changed = changedItems(edited, fixed).filter(isHolding);
          expect(uncheckedItems(fixed).filter((key) => changed.includes(key))).toEqual([]);
          // 人が前と同じに直したなら、確かめてあるものは変わっていない
          const moved = changedItems(before, fixed);
          const touched = changed.filter((key) => moved.includes(key));
          const lotIds = new Set(touched.flatMap((key) => lotOf(key, before, fixed)));
          for (const { changes, problem } of undoGroups(fixed)) {
            const isGold = fixed.asset?.type === 'gold';
            const isMoved = changes.some(
              ({ key, status }) =>
                status !== 'same' &&
                isHolding(key) &&
                (key.startsWith('stockSplit:')
                  ? touched.length > 0
                  : touched.some((each) => each.startsWith('stockSplit:')) ||
                    (isGold && touched.length > 0) ||
                    lotOf(key, before, fixed).some((id) => lotIds.has(id))),
            );
            if (!isMoved) continue;
            found += 1;
            // 単位も変わっていれば、前の値は読めない
            expect(['moved', 'lost']).toContain(problem);
          }
          const keys = undoPlan(fixed, undoGroups(fixed), NOW + 400).groups;
          if (keys.length === 0) return;
          const back = undone(fixed, fixed, keysOfGroups(keys), NOW + 400);
          if (typeof back === 'string') throw new Error(back);
          // 人が直した項目は、印がもうないので、そのまま残る
          const own = changedItems(edited, fixed).filter(
            (key) => !uncheckedItems(fixed).includes(key),
          );
          expect(
            changedItems(fixed, back).filter(
              (key) => own.includes(key) && !key.startsWith('dividend:'),
            ),
          ).toEqual([]);
        },
      ),
      { numRuns: 1500 },
    );
    expect(found).toBeGreaterThan(5);
  });

  it('ほかの人が前の内容を細工しても、落ちず、読める記録にしかならない', async () => {
    const before = fc
      .tuple(craftedRecord(), fc.constantFrom(...SAMPLES), craftedRecord(3))
      .map(([record, sample, other]) => {
        const edited = write(record, { ...sample, ...{ kind: record.kind ?? 'product' } }, 2000);
        const keys = uncheckedItems(edited);
        const made = write(other, record, 2000).agent?.before as { items?: object[] } | undefined;
        const items = (made?.items ?? []).map((item, index) =>
          index % 3 === 0 ? { ...item, key: keys[index] ?? 'note' } : item,
        );
        const own = (edited.agent?.before as { items?: object[] } | undefined)?.items ?? [];
        return {
          ...edited,
          agent: { ...edited.agent, before: { at: 2000, items: [...items, ...own] } },
        } as unknown as Product;
      });
    await fc.assert(
      fc.property(before, (record) => {
        if (reread(record).status !== 'editable') return;
        const groups = undoGroups(record);
        const plan = undoPlan(record, groups, NOW);
        for (const each of [...plan.groups, ...groups.slice(0, 3)]) {
          const back = undone(record, record, keysOfGroups([each]), NOW);
          if (typeof back === 'string') continue;
          expect(reread(back).status).toBe('editable');
          expect(jsonBytes(back)).toBeLessThanOrEqual(
            Math.max(MAX_LIVE_RECORD_BYTES, jsonBytes(record)),
          );
        }
      }),
      { numRuns: 1500 },
    );
  });
});
