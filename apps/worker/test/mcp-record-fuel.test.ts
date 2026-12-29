// 給油を足す・読む・直す道具 (docs/care.md の「エージェント」)。中身は架空のもの
import type { Fill } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { addShared, noticesOf, openShared, setUpShared } from './support/agent-shared.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';

interface ShownFill extends Omit<Fill, 'partial'> {
  readonly full: boolean;
  readonly yenPerLiter?: number;
  readonly kmPerLiter?: number;
}
interface Summary {
  readonly kmPerLiter?: number;
  readonly yenPerKm?: number;
  readonly priceRise?: object;
  readonly spending?: object;
}
interface Recorded {
  readonly recorded: boolean;
  readonly fill: ShownFill;
  readonly fuelSummary: Summary;
  readonly product: { readonly id: string; readonly version: number };
  readonly candidates: { readonly id: string }[];
  readonly duplicates: ShownFill[];
  readonly odometerMismatch: object;
  readonly message: string;
  readonly cursor?: string;
}
interface Detail {
  readonly version: number;
  readonly fuel?: ShownFill[];
  readonly fuelSummary?: Summary;
}

/** `day` は 2026 年の何日目か (1 から)。3 日ごとに、300 km 走って 20 L 入れる */
const fillAt = (number: number, day: number, fields: object = {}): Fill =>
  ({
    id: String(number).padStart(12, '0'),
    on: new Date(Date.UTC(2026, 0, day)).toISOString().slice(0, 10),
    ...{ price: 3000 + number, quantity: 20, odometer: 1000 + number * 300 },
    ...fields,
  }) as Fill;
/** 2026-09-28 から 3 日ごと。30 回目が 2026-12-24 */
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => fillAt(index, 358 - 3 * (count - 1 - index)));

async function start(fuel?: readonly Fill[], fields: object = {}) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (name: string, more: object = {}) =>
    addProduct(library, account, { kind: 'car', name, ...more });
  const id = await add('架空の車', { fuel, ...fields });
  const record = (input: object) => agent.read<Recorded>('record_fuel', { id, ...input });
  const byName = (input: object) => agent.read<Recorded>('record_fuel', input);
  const refusalOf = async (name: string, input: object, by = deleter) => {
    const { text, isError } = await by.result(name, input);
    expect(isError).toBe(true);
    return text;
  };
  const detail = () => agent.read<Detail>('get_product', { id });
  const saved = () => openRecord(account, id);
  return { ...made, deleter, add, id, record, byName, refusalOf, detail, saved };
}
const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('record_fuel で記録する', () => {
  it('車を名前で指すと、今日の日付で記録し、燃費と 1 L の値段を返して、印を付ける', async () => {
    const { id, byName, saved } = await start([fillAt(0, 340)]);
    const input = { name: '架空の 車', price: 3400, quantity: 20, odometer: 1300, full: true };
    const { recorded, fill, fuelSummary, product } = await byName(input);
    expect([recorded, product]).toEqual([true, expect.objectContaining({ id, version: 2 })]);
    expect(fill).toEqual({
      ...{ id: fill.id, on: TODAY, price: 3400, quantity: 20, odometer: 1300, full: true },
      ...{ yenPerLiter: 170, kmPerLiter: 15 },
    });
    expect(fuelSummary).toEqual({
      ...{ kmPerLiter: 15, yenPerKm: 11.33 },
      spending: { monthly: 6400, months: 1 },
    });
    const { fuel, agent } = await saved();
    expect(fuel?.at(-1)).toEqual({
      ...{ id: fill.id, on: TODAY, price: 3400, quantity: 20, odometer: 1300 },
    });
    expect(agent).toMatchObject({ action: 'edited', unchecked: [`fuel:${fill.id}`] });
  });

  it('満タンかが分からなければ、満タンでないとして入れて伝え、後で直しても、燃費が狂わない', async () => {
    const { id, record, saved, agent, detail } = await start([fillAt(0, 340)]);
    const asked = await record({ on: '2026-12-20', quantity: 10, odometer: 1150 });
    expect(asked.message).toContain('満タンでないものとして');
    expect([asked.fill.full, asked.fuelSummary.kmPerLiter]).toEqual([false, undefined]);
    expect((await saved()).fuel?.at(-1)?.partial).toBe(true);
    const told = await record({ quantity: 10, odometer: 1300, full: true });
    expect(told.message).not.toContain('満タンでないものとして');
    // 300 km を、10 + 10 L で
    expect(told.fill.kmPerLiter).toBe(15);
    const fuel = [{ id: asked.fill.id, full: true }];
    await agent.read('update_product', { id, version: 3, fuel });
    expect((await detail()).fuel?.map((each) => each.kmPerLiter)).toEqual([15, 15, undefined]);
    expect((await record({ on: '2026-12-25', quantity: 1, full: false })).message).not.toContain(
      '満タンでないものとして',
    );
  });

  it('車でないもの、先の日付、閲覧だけのトークン、違う引数は断る', async () => {
    const { server, browser, account, id, add, refusalOf } = await start();
    const home = await add('架空の家', { kind: 'home' });
    expect(await refusalOf('record_fuel', { id: home, price: 1 })).toContain('車ではない');
    expect(await refusalOf('record_fuel', { id, price: 1, on: '2026-12-27' })).toContain(
      '先の日付',
    );
    const reader = new Agent(server, (await connect(browser, account, { canAdd: false })).text);
    expect(await (await reader.call('record_fuel', { id, price: 1 })).text()).toContain('error');
    for (const input of [
      { id },
      { price: 1 },
      { id, name: 'a', price: 1 },
      { id, odometer: 1 },
      { id, quantity: 0 },
      { id, quantity: 1000 },
      { id, price: 1, full: 'true' },
      { id, price: 1, cursor: 'a' },
      { id, price: 1, partial: true },
    ]) {
      expect(await refusalOf('record_fuel', input)).toContain('引数が違います');
    }
  });
});

describe('書かずに返す', () => {
  it('車が決まらなければ候補を、なければ「ない」を返す。車でないものは候補にしない', async () => {
    const { id, add, byName } = await start();
    const other = await add('別の車', { nickname: '架空の車' });
    await add('架空の車', { kind: 'product' });
    const before = await dump();
    const both = await byName({ name: '架空の車', price: 1 });
    expect([both.recorded, both.candidates.map((each) => each.id)]).toEqual([false, [id, other]]);
    expect((await byName({ name: '架空の', price: 1 })).candidates).toHaveLength(2);
    const missing = await byName({ name: '知らない乗り物', price: 1 });
    expect([missing.recorded, missing.message]).toEqual([
      false,
      expect.stringContaining('add_product'),
    ]);
    expect(await dump()).toBe(before);
  });

  it('同じ日の、金額が同じか分からないものを確かめる。違う金額は止めない。送り直しも止まる', async () => {
    const { server, record, saved } = await start();
    server.time = Date.UTC(2026, 11, 26, 14, 50, 0);
    const first = await record({ price: 3000, quantity: 20 });
    // 日付が変わってすぐの送り直し
    server.time += 20 * 60_000;
    const again = await record({ price: 3000, quantity: 20 });
    expect([again.recorded, again.duplicates]).toEqual([false, [first.fill]]);
    expect((await record({ on: TODAY, quantity: 5 })).duplicates).toEqual([first.fill]);
    expect((await record({ on: TODAY, price: 500 })).recorded).toBe(true);
    const other = { on: TODAY, price: 3000, notDuplicateOf: [first.fill.id] };
    expect((await record(other)).recorded).toBe(true);
    expect((await record(other)).duplicates).toHaveLength(2);
    expect((await saved()).fuel).toHaveLength(3);
  });

  it('前より小さい走行距離と、急に増えた走行距離は、確かめるまで書かない', async () => {
    const last = fillAt(0, 350, { odometer: 30_000 });
    const { record, saved } = await start([last]);
    for (const odometer of [3000, 300_000]) {
      const found = await record({ price: 1, odometer });
      expect(found).toMatchObject({
        recorded: false,
        odometerMismatch: { on: last.on, odometer: 30_000 },
      });
      expect(found.message).toContain('odometerChecked');
    }
    expect((await saved()).fuel).toEqual([last]);
    expect((await record({ price: 1, odometer: 3000, odometerChecked: true })).recorded).toBe(true);
  });
});

describe('直近の 10 回の範囲だけを扱う', () => {
  it('並びがいっぱいでも、新しい給油は足せて、古いものは合計に入る', async () => {
    const fuel = many(30);
    const { record, saved } = await start(fuel);
    const { recorded, fill } = await record({ price: 3500 });
    expect([recorded, fill.on]).toEqual([true, TODAY]);
    const after = await saved();
    expect(after.fuel).toEqual([...fuel.slice(1), expect.objectContaining({ id: fill.id })]);
    expect(after.fuelYears).toMatchObject([{ year: 2026, count: 1 }]);
    expect(after.agent?.unchecked).toEqual([`fuel:${fill.id}`]);
  });

  it.each([
    ['30 回', many(30), undefined],
    ['10 回まで、まとめてある', many(10), [{ year: 2026, count: 20, price: 1, quantity: 1 }]],
  ])(
    '%s のとき、範囲より古い給油は、足さずに同じ文で断り、合計も変えない',
    async (_, fuel, years) => {
      const { id, refusalOf, saved } = await start(fuel, { fuelYears: years });
      const before = await saved();
      const boundary = fuel.at(-10)?.on;
      for (const on of ['2020-01-01', boundary]) {
        expect(await refusalOf('record_fuel', { id, price: 1, on })).toContain('古い順に');
      }
      expect(await saved()).toEqual(before);
    },
  );

  it('足したものが、範囲のいちばん古いものになっても、送り直しは二重として返す', async () => {
    const fuel = many(10);
    const { record, saved } = await start(fuel);
    const input = { on: '2026-11-28', price: 1234 };
    const first = await record(input);
    expect([fuel[0]?.on, first.recorded]).toEqual(['2026-11-27', true]);
    const again = await record(input);
    expect([again.recorded, again.duplicates]).toEqual([false, [first.fill]]);
    expect((await saved()).fuel).toHaveLength(11);
  });

  it('消して 10 回より少なくなっても、まとめた時期のものは足せない', async () => {
    const fuelYears = [{ year: 2026, count: 20, price: 1, quantity: 1 }];
    const { id, deleter, refusalOf, saved } = await start(many(10), { fuelYears });
    const removeFuelIds = many(10)
      .slice(0, 2)
      .map((fill) => fill.id);
    await deleter.read('update_product', { id, version: 1, removeFuelIds });
    expect(await refusalOf('record_fuel', { id, price: 1, on: '2026-06-01' })).toContain(
      '古い順に',
    );
    expect((await saved()).fuel).toHaveLength(8);
  });

  it('10 回に満たなければ、古い日のものも足せる', async () => {
    const { record, saved } = await start(many(9));
    expect((await record({ price: 1, on: '2020-01-01' })).recorded).toBe(true);
    expect((await saved()).fuel).toHaveLength(10);
  });

  it('見えるものが同じなら、残っている数が違っても、読む答えも、断る答えも同じ', async () => {
    const answers: string[] = [];
    const { add, deleter } = await start();
    // メンテの目安には残り方が出るので、ここでは給油だけを見る
    for (const kept of [10, 17, 30]) {
      const id = await add('架空の車', {
        fuel: many(30).slice(-kept),
        fuelYears: [{ year: 2026, count: 30 - kept, price: 1, quantity: 1 }],
        fuelFolded: many(30)
          .slice(0, -kept)
          .map((fill) => ({ id: fill.id })),
      });
      const { fuel, fuelSummary } = await deleter.read<Detail>('get_product', { id });
      const [old] = many(30);
      const results = [JSON.stringify([fuel, fuelSummary])];
      for (const change of [
        { fuel: [{ id: old?.id, price: 1 }] },
        { removeFuelIds: [old?.id] },
        { fuel: [{ id: many(30).at(-1)?.id, on: old?.on }] },
      ]) {
        const input = { id, version: 1, ...change };
        results.push((await deleter.result('update_product', input)).text);
      }
      const added = { id, on: old?.on, price: old?.price };
      results.push((await deleter.result('record_fuel', added)).text);
      answers.push(results.join('\n'));
    }
    expect(new Set(answers).size).toBe(1);
  });
});

describe('get_product', () => {
  it('新しいものから 10 回と、燃費・1 km あたり・値上がり・月の平均を返す。知らない項目と合計は返さない', async () => {
    const fuel = many(30).map((fill) => ({ ...fill, later: 'QQ', edited: true }));
    const last = { ...fuel.at(-1), price: 4000 };
    const { detail, agent, id } = await start([...fuel.slice(0, -1), last] as Fill[], {
      fuelYears: [{ year: 2025, count: 9, price: 8765, quantity: 1 }],
    });
    const found = await detail();
    expect(found.fuel?.map((fill) => fill.id)).toEqual(
      fuel
        .slice(-10)
        .map((fill) => fill.id)
        .reverse(),
    );
    expect(found.fuel?.[0]).toEqual({
      ...{ id: last.id, on: '2026-12-24', price: 4000, quantity: 20, odometer: 9700, full: true },
      ...{ yenPerLiter: 200, kmPerLiter: 15 },
    });
    expect(found.fuelSummary).toMatchObject({
      ...{ kmPerLiter: 15, priceRise: { latest: 200, percent: 32 } },
    });
    expect((await agent.result('get_product', { id })).text).not.toMatch(
      /QQ|8765|edited|fuelYears|fuelFolded/,
    );
  });

  it('月の平均は、10 回が届く月数で出し、少なく見せない', async () => {
    const weekly = Array.from({ length: 30 }, (_, index) =>
      fillAt(index, 360 - 7 * (29 - index), { price: 7000 }),
    );
    const { detail } = await start(weekly);
    // 10-25 から 9 週。11-26 と 10-26 より後は 5 回と 9 回で、2 か月分だけが届く
    expect((await detail()).fuelSummary?.spending).toEqual({ monthly: 31_500, months: 2 });
  });

  it('10 回が 1 か月に届かなければ、少なく見せず、月の平均を返さない', async () => {
    const daily = Array.from({ length: 30 }, (_, index) => fillAt(index, 331 + index));
    const { detail } = await start(daily);
    expect((await detail()).fuelSummary).not.toHaveProperty('spending');
  });

  it('給油のない車と、車でないものには付かない', async () => {
    const { detail, add, agent } = await start();
    expect(await detail()).not.toHaveProperty('fuelSummary');
    const home = await add('架空の家', { kind: 'home', fuel: many(3) });
    expect((await agent.result('get_product', { id: home })).text).not.toMatch(/fuel|3001/);
  });

  it('上限を超えて入った記録でも、数を絞って返す', async () => {
    const fuel = Array.from({ length: 300 }, (_, index) => fillAt(index, index + 1));
    const { detail } = await start(fuel);
    expect((await detail()).fuel).toHaveLength(10);
  });
});

describe('update_product', () => {
  it('渡した所だけを直し、変えた給油に印を付ける。送り直しは「変わりなし」', async () => {
    const [first, second] = [fillAt(0, 340, { later: 1 }), fillAt(1, 350, { shop: '架空の店' })];
    const { agent, id, saved } = await start([first, second]);
    const fuel = [{ id: second.id, price: 3300, full: false, on: '2026-12-15' }];
    const input = { id, version: 1, fuel };
    expect((await agent.read<{ updated: boolean }>('update_product', input)).updated).toBe(true);
    const after = await saved();
    expect(after.fuel).toEqual([
      first,
      { ...second, price: 3300, partial: true, on: '2026-12-15', edited: true },
    ]);
    expect(after.agent?.unchecked).toEqual([`fuel:${second.id}`]);
    expect((await agent.result('update_product', input)).text).toContain('変わりなし');
  });

  it('消すことと空にすることには「削除」が要る', async () => {
    const [first, second] = [fillAt(0, 340), fillAt(1, 350, { shop: '架空の店' })];
    const { agent, deleter, id, refusalOf, saved } = await start([first, second]);
    for (const change of [
      { removeFuelIds: [first.id] },
      { fuel: [{ id: second.id, shop: null }] },
      { fuel: [{ id: second.id, quantity: null }] },
    ]) {
      const input = { id, version: 1, ...change };
      expect(await refusalOf('update_product', input, agent)).toContain(
        '「削除」の許可がありません',
      );
    }
    await deleter.read('update_product', {
      ...{ id, version: 1, removeFuelIds: [first.id] },
      fuel: [{ id: second.id, shop: null, quantity: null }],
    });
    expect((await saved()).fuel).toEqual([
      { id: second.id, on: second.on, price: 3001, odometer: 1300, edited: true },
    ]);
  });

  it('先の日付、ない ID、範囲より古い日と給油、メンテとの混ぜ書きは断る', async () => {
    const fuel = many(12);
    const { id, add, refusalOf } = await start(fuel);
    const last = fuel.at(-1)?.id;
    const wrong: readonly (readonly [object, string])[] = [
      [{ fuel: [{ id: last, on: '2026-12-27' }] }, '先の日付'],
      [{ fuel: [{ id: 'ffffffffffff', price: 1 }] }, 'この製品にない id'],
      [{ fuel: [{ id: fuel[1]?.id, price: 1 }] }, 'get_product に出る新しいものだけ'],
      [{ removeFuelIds: [fuel[1]?.id] }, 'get_product に出る新しいものだけ'],
      [{ fuel: [{ id: last, on: fuel[2]?.on }] }, '古い順に'],
      [{ fuel: [{ id: last, price: 1 }], care: [{ name: '洗車' }] }, '分けて呼んで'],
      [{ fuel: [{ id: last }], removeFuelIds: [last] }, '1 回だけ'],
      [{ fuel: many(6).map((fill) => ({ id: fill.id })) }, '5 個まで'],
    ];
    for (const [change, problem] of wrong) {
      expect(await refusalOf('update_product', { id, version: 1, ...change })).toContain(problem);
    }
    const home = await add('架空の家', { kind: 'home' });
    expect(
      await refusalOf('update_product', { id: home, version: 1, fuel: [{ id: last, price: 1 }] }),
    ).toContain('fuel は car');
  });
});

describe('重なりと大きい保管庫', () => {
  it('読んだ後にほかで記録されたら、読み直して二重を止める', async () => {
    const { server, account, library, id, byName, saved } = await start();
    const theirs = fillAt(0, 360, { price: 3000 });
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const changed = newProduct({ kind: 'car', name: '架空の車', fuel: [theirs] });
      await library.write(id, 1, { record: await sealProduct(account, id, changed, 2) });
    });
    const found = await byName({ name: '架空の車', price: 3000 });
    expect([found.recorded, found.duplicates.map((each) => each.id)]).toEqual([false, [theirs.id]]);
    expect((await saved()).fuel).toEqual([theirs]);
  });

  it('1 回で読めなければ続きを返し、最後まで見てから書く。引数を変えた cursor は断る', async () => {
    const { add, byName, refusalOf, agent, saved } = await start();
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add(`別のもの ${String(index)}`, { kind: undefined });
    }
    const input = { name: '架空の車', price: 3000 };
    const { recorded, cursor } = await byName(input);
    expect(recorded).toBe(false);
    const changes = [{ price: 1 }, { quantity: 1 }, { odometer: 1 }, { full: true }, { note: 'a' }];
    for (const change of changes) {
      expect(await refusalOf('record_fuel', { ...input, ...change, cursor }, agent)).toContain(
        'はじめから',
      );
    }
    expect((await byName({ ...input, cursor })).recorded).toBe(true);
    expect((await saved()).fuel).toHaveLength(1);
  });
});

it('共有の保管庫に書くと、全員に知らせる', async () => {
  const { agent, owner, vault } = await setUpShared();
  const id = await addShared(owner, { kind: 'car', name: '架空の車' });
  const before = (await noticesOf(owner)).length;
  const { fill } = await agent.read<Recorded>('record_fuel', { vault, id, price: 3000 });
  expect((await openShared(owner, id)).fuel).toEqual([
    { id: fill.id, on: TODAY, price: 3000, partial: true },
  ]);
  expect(await noticesOf(owner)).toHaveLength(before + 1);
});

it('書く行は、直すのと同じ。書かずに返すときは、道具を呼んだ 2 行だけ', async () => {
  const { server, agent, id, record } = await start();
  const metered = meteredD1(server.env.DB);
  (server.env as { DB: D1Database }).DB = metered.DB;
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = metered.written();
    await action();
    return metered.written() - before;
  };
  // その日の 1 行目を書く分をそろえる
  await record({ price: 1 });
  const updating = await rowsOf(() => agent.read('update_product', { id, version: 2, note: 'a' }));
  expect(await rowsOf(() => record({ price: 2 }))).toBe(updating);
  expect(await rowsOf(() => record({ price: 2 }))).toBe(2);
  expect(await rowsOf(() => agent.result('record_fuel', { id }))).toBe(0);
});
