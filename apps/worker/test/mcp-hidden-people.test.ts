// 人を見せていないエージェントに、契約の対象の人がいることを伝えない (docs/contract-targets.md の
// 「人を見せていないエージェント」)。人のいる契約といない契約で、答えが同じことを比べる。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addShared, allowVault, openShared, setUpShared } from './support/agent-shared.ts';

interface Detail {
  readonly id: string;
  readonly version: number;
  readonly targetIds?: readonly string[];
  readonly targets?: readonly { readonly id: string }[];
  readonly relatedContracts?: readonly { readonly id: string }[];
}
interface Written {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly product: Detail;
}

const CONTRACT = { kind: 'contract', name: '架空の保険' };
const CAR = { kind: 'car', name: 'ファミリーカー' };
const people = (...ids: string[]) => ids.map((id) => ({ id, kind: 'person' }));
const plain = (...ids: string[]) => ids.map((id) => ({ id }));

async function setUp() {
  const { owner, vault, agent } = await setUpShared();
  const add = (fields: object) => addShared(owner, fields);
  const person = await add({ kind: 'person', name: '架空の花子' });
  const call = (tool: string, input: object) => agent.result(tool, { vault, ...input });
  const read = <Found>(tool: string, input: object) => agent.read<Found>(tool, { vault, ...input });
  const targetsIn = async (id: string) => (await openShared(owner, id)).targets;
  const showPeople = () => allowVault(owner, true, 'people');
  return { owner, vault, agent, add, person, call, read, targetsIn, showPeople };
}

describe('見せていない', () => {
  it('人の対象があってもなくても、どの道具の答えも同じ', async () => {
    const { add, person, call } = await setUp();
    const [car, home] = [await add(CAR), await add({ kind: 'home', name: '自宅' })];
    const gone = crypto.randomUUID();
    const answersOf = async (hidden: object[], visible: object[]) => {
      const id = await add({
        ...CONTRACT,
        ...(hidden.length + visible.length > 0 && { targets: [...hidden, ...visible] }),
      });
      const at = { id, version: 1 };
      const calls = [
        ['get_product', { id }],
        ['find_products', { query: '保険' }],
        ['update_product', { ...at, name: '架空の保険' }],
        ['update_product', { ...at, targetIds: [person] }],
        ['update_product', { ...at, removeTargetIds: [person] }],
        ['update_product', { ...at, version: 9, note: 'メモ' }],
        ['update_product', { ...at, targetIds: [home], note: 'メモ' }],
        ['update_product', { id, version: 2, removeTargetIds: [home] }],
        ['get_product', { id: car }],
        ['find_products', { targetId: car }],
        ['find_products', { targetId: person }],
        ['delete_product', { id, version: 3, name: '架空の保険' }],
      ] as const;
      const answers: unknown[] = [];
      for (const [tool, input] of calls) {
        const { text, isError } = await call(tool, input);
        expect(text).not.toMatch(/花子|person/);
        if (!('targetIds' in input)) expect(text).not.toContain(person);
        answers.push([tool, isError, text.replaceAll(id, '<ID>')]);
      }
      return answers;
    };
    for (const visible of [[], plain(car)]) {
      const without = await answersOf([], visible);
      expect(await answersOf(people(person, gone), visible)).toEqual(without);
    }
  });

  it('付けようとしても外そうとしても、ない ID と同じに断る', async () => {
    const { add, person, call, targetsIn } = await setUp();
    const id = await add({ ...CONTRACT, targets: people(person) });
    const unknown = crypto.randomUUID();
    for (const name of ['targetIds', 'removeTargetIds']) {
      const [hidden, none] = [
        await call('update_product', { id, version: 1, [name]: [person] }),
        await call('update_product', { id, version: 1, [name]: [unknown] }),
      ];
      expect(hidden.isError).toBe(true);
      expect(hidden).toEqual(none);
    }
    expect(await call('add_product', { ...CONTRACT, name: '別', targetIds: [person] })).toEqual(
      await call('add_product', { ...CONTRACT, name: '別', targetIds: [unknown] }),
    );
    expect(await targetsIn(id)).toEqual(people(person));
  });

  it('直しても消しても、人の対象は元の所に残る', async () => {
    const { add, person, read, call, targetsIn, owner } = await setUp();
    const [car, home] = [await add(CAR), await add({ kind: 'home', name: '自宅' })];
    const id = await add({ ...CONTRACT, targets: [...plain(car), ...people(person)] });
    const first = await read<Written>('update_product', { id, version: 1, targetIds: [home] });
    expect(first.product.targetIds).toEqual([car, home]);
    expect(await targetsIn(id)).toEqual([...plain(car), ...people(person), ...plain(home)]);
    await read('update_product', { id, version: 2, removeTargetIds: [car, home] });
    expect(await targetsIn(id)).toEqual(people(person));
    const { text } = await call('delete_product', { id, version: 3, name: CONTRACT.name });
    expect(text).toContain('true');
    const erased = await openShared(owner, id);
    expect(erased.targets).toEqual(people(person));
    // 元に戻すための記録にも、人の対象を書かない
    expect(JSON.stringify(erased.agent)).not.toContain(person);
  });

  it('上限は、見えている分だけで数える。足せる数から、人の対象があることは分からない', async () => {
    const { owner, vault, agent, add, call, targetsIn, showPeople } = await setUp();
    const cars: string[] = [];
    for (let index = 0; index < 11; index += 1) cars.push(await add(CAR));
    const [last = '', ...rest] = cars;
    const hidden = people(...Array.from({ length: 10 }, () => crypto.randomUUID()));
    /** 9 個、1 個、もう 1 個と足したときの答えと、上限のままの入れ替え */
    const answersOf = async (targets: object[]) => {
      const id = await add({ ...CONTRACT, ...(targets.length > 0 && { targets }) });
      const steps = [
        { version: 1, targetIds: rest.slice(0, 9) },
        { version: 2, targetIds: rest.slice(9) },
        { version: 3, targetIds: [last] },
        { version: 3, targetIds: [last], removeTargetIds: rest.slice(0, 1) },
      ];
      const answers: (readonly [boolean, string])[] = [];
      for (const step of steps) {
        const { isError, text } = await call('update_product', { id, ...step });
        answers.push([isError, text.replaceAll(id, '<ID>')]);
      }
      return { id, answers };
    };
    const without = await answersOf([]);
    const among = await answersOf(hidden);
    expect(among.answers).toEqual(without.answers);
    expect(without.answers.map(([isError]) => isError)).toEqual([false, false, true, false]);
    expect(without.answers[2]?.[1]).toContain('10 個まで');
    expect(await targetsIn(among.id)).toEqual([...hidden, ...plain(...rest.slice(1), last)]);

    // 合わせて 20 個の記録も、人を見せているトークンで読めて、減らせる。足すのは断る
    await showPeople();
    const all = await agent.read<Detail>('get_product', { vault, id: among.id });
    expect(all.targets?.map(({ id }) => id)).toEqual(
      [...hidden, ...plain(...rest.slice(1), last)].map(({ id }) => id),
    );
    const at = { id: among.id, version: 4 };
    const more = await call('update_product', { ...at, targetIds: rest.slice(0, 1) });
    expect([more.isError, more.text]).toEqual([true, expect.stringContaining('10 個まで')]);
    const removeTargetIds = hidden.slice(0, 1).map(({ id }) => id);
    expect((await call('update_product', { ...at, removeTargetIds })).isError).toBe(false);
    expect((await openShared(owner, among.id)).targets).toHaveLength(19);
  });

  it('入る大きさを試しても、人の対象があることは分からない', async () => {
    const { add, call } = await setUp();
    const links = Array.from({ length: 20 }, (_, index) => ({
      ...{ id: crypto.randomUUID(), type: 'other', name: '書類' },
      url: `https://example.com/${'a'.repeat(index === 0 ? 1100 : 1350)}`,
    }));
    /** 入る、いちばん長いメモ */
    const longest = async (targets: object[]) => {
      let [low, high] = [0, 2000];
      while (low < high) {
        const length = Math.ceil((low + high) / 2);
        const id = await add({ ...CONTRACT, links, ...(targets.length > 0 && { targets }) });
        const input = { id, version: 1, note: 'a'.repeat(length) };
        if ((await call('update_product', input)).isError) high = length - 1;
        else low = length;
      }
      return low;
    };
    const ids = Array.from({ length: 11 }, () => crypto.randomUUID());
    for (const visible of [[], plain(await add(CAR))]) {
      const none = await longest(visible);
      expect(none).toBeGreaterThan(0);
      expect(none).toBeLessThan(2000);
      // 11 人は、2 台の分をまとめて上限を超えたもの
      for (const count of [1, 10, 11]) {
        const found = await longest([...people(...ids.slice(0, count)), ...visible]);
        expect([visible.length, count, found]).toEqual([visible.length, count, none]);
      }
    }
  });
});

describe('見せている', () => {
  it('契約の対象に人を付け、両側から見え、外せる', async () => {
    const { add, person, read, targetsIn, showPeople } = await setUp();
    await showPeople();
    const car = await add(CAR);
    const { added, product } = await read<Written>('add_product', {
      ...CONTRACT,
      targetIds: [person, car],
    });
    expect(added).toBe(true);
    const { id } = product;
    expect(await targetsIn(id)).toEqual([...people(person), ...plain(car)]);
    expect((await read<Detail>('get_product', { id })).targets).toEqual([
      { id: person, kind: 'person', name: '架空の花子' },
      { id: car, ...CAR },
    ]);
    const shown = await read<Detail>('get_product', { id: person });
    expect(shown.relatedContracts?.map((each) => each.id)).toEqual([id]);
    expect(shown).not.toHaveProperty('relatedSupplies');
    const found = await read<{ products: Detail[] }>('find_products', { targetId: person });
    expect(found.products.map((each) => each.id)).toEqual([id]);
    await read('update_product', { id, version: 1, removeTargetIds: [person] });
    expect(await targetsIn(id)).toEqual(plain(car));
    // 直して足すときも、人だけ種類が入る
    await read('update_product', { id, version: 2, targetIds: [person] });
    expect(await targetsIn(id)).toEqual([...plain(car), ...people(person)]);
  });

  it('消耗品には、人を付けられない', async () => {
    const { add, person, call, showPeople } = await setUp();
    await showPeople();
    const id = await add({ kind: 'supply', name: '架空の洗剤' });
    const refused = await call('update_product', { id, version: 1, targetIds: [person] });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringContaining('対象にできない id'),
    ]);
  });
});
