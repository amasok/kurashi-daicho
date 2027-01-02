// 人を見せていないエージェントに、並行した書き込みや許可の取り消しを重ねても、人の対象が漏れず、消えないか
// (docs/contract-targets.md の「人を見せていないエージェント」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addShared, allowVault, openShared, setUpShared } from './support/agent-shared.ts';
import { seal } from './support/household.ts';
import { Library } from './support/library.ts';
import { beforeWrite, newProduct } from './support/mcp.ts';

interface Detail {
  readonly id: string;
  readonly version: number;
  readonly targetIds?: readonly string[];
}

const CONTRACT = { kind: 'contract', name: '架空の保険' };
const CAR = { kind: 'car', name: 'ファミリーカー' };
const people = (...ids: string[]) => ids.map((id) => ({ id, kind: 'person' }));
const plain = (...ids: string[]) => ids.map((id) => ({ id }));

async function setUp() {
  const { owner, vault, agent } = await setUpShared();
  const add = (fields: object) => addShared(owner, fields);
  const person = await add({ kind: 'person', name: '架空の花子' });
  const car = await add(CAR);
  const call = (tool: string, input: object) => agent.result(tool, { vault, ...input });
  const read = <Found>(tool: string, input: object) => agent.read<Found>(tool, { vault, ...input });
  const targetsIn = async (id: string) => (await openShared(owner, id)).targets;
  /** 端末と同じに、記録を書き直す */
  const rewrite = async (id: string, version: number, fields: object) => {
    const { id: vaultId, keyVersion } = await owner.shared();
    const json = JSON.stringify(newProduct(fields));
    const key = await owner.vaultKey();
    const record = await seal(key, vaultId, 'product', id, json, version + 1, keyVersion);
    await new Library(owner.browser, vaultId).write(id, version, { keyVersion, record });
  };
  return { owner, vault, agent, add, person, car, call, read, targetsIn, rewrite };
}

const noPerson = (text: string, ...ids: string[]) => {
  expect(text).not.toMatch(/花子|person/);
  for (const id of ids) expect(text).not.toContain(id);
};

describe('並行した書き込み', () => {
  it('読んでから書くまでに人が付いても、答えに出ず、上書きしない', async () => {
    const { add, person, car, call, agent, targetsIn, rewrite } = await setUp();
    const id = await add(CONTRACT);
    beforeWrite({ server: agent.server }, async (attempt) => {
      if (attempt === 1) await rewrite(id, 1, { ...CONTRACT, targets: people(person) });
    });
    const { text, isError } = await call('update_product', { id, version: 1, targetIds: [car] });
    expect(isError).toBe(false);
    noPerson(text, person);
    // 古い版で書こうとしたので、読み直した中身を返すだけ
    expect(await targetsIn(id)).toEqual(people(person));
    const again = await call('update_product', { id, version: 2, targetIds: [car] });
    noPerson(again.text, person);
    expect(await targetsIn(id)).toEqual([...people(person), ...plain(car)]);
  });

  it('送り直しは「変わりなし」で、2 重に足さず、人の対象も増減しない', async () => {
    const { add, person, car, call, targetsIn } = await setUp();
    const id = await add({ ...CONTRACT, targets: people(person) });
    const input = { id, version: 1, targetIds: [car] };
    await call('update_product', input);
    const again = await call('update_product', input);
    expect(again.isError).toBe(false);
    noPerson(again.text, person);
    expect(await targetsIn(id)).toEqual([...people(person), ...plain(car)]);
    const removal = { id, version: 2, removeTargetIds: [car] };
    await call('update_product', removal);
    noPerson((await call('update_product', removal)).text, person);
    expect(await targetsIn(id)).toEqual(people(person));
  });

  it('add_product を送り直しても 1 つだけで、似たものの答えに人は出ない', async () => {
    const { add, person, car, call, read } = await setUp();
    const other = await add({ ...CONTRACT, name: '架空の回線', targets: people(person) });
    const input = { ...CONTRACT, targetIds: [car] };
    const first = await call('add_product', input);
    const again = await call('add_product', input);
    noPerson(first.text + again.text, person);
    const { products } = await read<{ products: Detail[] }>('find_products', { targetId: car });
    expect(products).toHaveLength(1);
    expect(products.map((each) => each.id)).not.toContain(other);
  });
});

describe('許可を途中で止める', () => {
  it('エージェントが付けた人も、止めた後は出ず、直しても残る。確かめていない印も外れない', async () => {
    const { owner, add, person, car, call, read, targetsIn } = await setUp();
    await allowVault(owner, true, 'people');
    const id = await add({ ...CONTRACT, targets: plain(car) });
    await read('update_product', { id, version: 1, targetIds: [person] });
    await allowVault(owner, false, 'people');

    const texts: string[] = [];
    for (const [tool, input] of [
      ['get_product', { id }],
      ['find_products', { query: '保険' }],
      ['find_products', { targetId: person }],
      ['find_products', { targetId: car }],
      ['get_product', { id: car }],
      ['update_product', { id, version: 1, note: '古い版' }],
      ['update_product', { id, version: 2, note: 'メモ' }],
      ['update_product', { id, version: 2, note: 'メモ' }],
    ] as const) {
      const { text } = await call(tool, input);
      texts.push(text);
    }
    noPerson(texts.join('\n'), person);
    const unknown = crypto.randomUUID();
    for (const name of ['targetIds', 'removeTargetIds']) {
      expect(await call('update_product', { id, version: 3, [name]: [person] })).toEqual(
        await call('update_product', { id, version: 3, [name]: [unknown] }),
      );
    }
    expect(await targetsIn(id)).toEqual([...plain(car), ...people(person)]);
    const record = await openShared(owner, id);
    expect((record.agent as { unchecked: string[] }).unchecked).toContain(`target:${person}`);
    const deleted = await call('delete_product', { id, version: 3, name: CONTRACT.name });
    noPerson(deleted.text, person);
    expect(await targetsIn(id)).toEqual([...plain(car), ...people(person)]);
  });
});
