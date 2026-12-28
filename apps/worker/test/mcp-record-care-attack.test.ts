// 定期メンテの道具を、壊しにいくテスト (docs/care.md の「エージェント」)。中身は架空のもの
import type { CareRecord, CareTask } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import {
  addShared,
  allowMember,
  allowVault,
  openShared,
  setUpShared,
} from './support/agent-shared.ts';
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

// テストの「今日」は 2026-12-26 (日本の 12 時)
const [OIL, WASH] = ['00000000000a', '00000000000b'];
const care: CareTask[] = [
  { id: OIL, name: 'オイル交換', every: 6, unit: 'month' },
  { id: WASH, name: '洗車' },
];
const hex = (index: number) => `3000000000${String(index + 10)}`;

async function start(fields: object = {}) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (more: object = {}) =>
    addProduct(library, account, { kind: 'car', name: '架空の車', care, ...fields, ...more });
  const id = await add();
  const rewrite = async (version: number, more: object, deleted = false) =>
    library.write(id, version, {
      deleted,
      record: await sealProduct(
        account,
        id,
        newProduct({ kind: 'car', name: '架空の車', care, ...fields, ...more }),
        version + 1,
      ),
    });
  const open = () => openRecord(account, id);
  const record = (input: object) => answer(agent, 'record_care', input);
  const update = (input: object, by = deleter) =>
    answer(by, 'update_product', { id, version: 1, ...input });
  return { ...made, agent, deleter, add, id, rewrite, open, record, update, server };
}

interface Answer {
  readonly text: string;
  readonly isError: boolean;
  readonly recorded?: boolean;
  readonly updated?: boolean;
  readonly taskCreated?: boolean;
  readonly record?: CareRecord;
}

async function answer(agent: Agent, name: string, input: object): Promise<Answer> {
  const { text, isError } = await agent.result(name, input);
  const data = isError ? {} : (JSON.parse(text.slice(text.indexOf('\n') + 1)) as object);
  return { ...data, text, isError };
}

const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

/** 暗号文のバイト数 */
const sizeOf = async (id: string) => {
  const row = await env.DB.prepare('SELECT record FROM products WHERE id = ?')
    .bind(id)
    .first<{ record: string }>();
  return Uint8Array.fromBase64(row?.record ?? '', { alphabet: 'base64url' }).length;
};

afterEach(() => vi.restoreAllMocks());

describe('同時に呼ぶ', () => {
  it.each([
    ['ID で', (id: string) => ({ id, taskId: WASH })],
    ['名前で', () => ({ name: '架空の車', task: '洗車' })],
    ['createTask 付きで', () => ({ name: '架空の車', task: 'ワイパー', createTask: {} })],
  ])('%s 6 回呼んでも、記録は 1 つ、やることも増えすぎない', async (_, inputOf) => {
    const { agent, id, open } = await start();
    const input = inputOf(id);
    const all = await Promise.all(
      Array.from({ length: 6 }, () => answer(agent, 'record_care', input)),
    );
    expect(all.filter(({ recorded }) => recorded)).toHaveLength(1);
    const saved = await open();
    expect(saved.careLog).toHaveLength(1);
    expect(saved.care?.length).toBe('createTask' in input ? 3 : 2);
  });

  it('違う日を同時に足すと、記録できたと答えた分だけが残る', async () => {
    const { agent, id, open } = await start();
    const days = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'];
    const all = await Promise.all(
      days.map((on) => answer(agent, 'record_care', { id, taskId: WASH, on })),
    );
    const done = days.filter((_, index) => all[index]?.recorded);
    expect(((await open()).careLog ?? []).map(({ on }) => on).sort()).toEqual(done);
  });
});

describe('書く直前の割り込み', () => {
  const byName = { name: '架空の車', task: '洗車' };

  async function interrupted(more: object) {
    const made = await start();
    let before = '';
    beforeWrite({ server: made.server }, async (attempt) => {
      if (attempt > 1) return;
      await made.rewrite(1, more, 'deletedAt' in more);
      before = await dump();
    });
    return {
      ...made,
      unchanged: async () => {
        expect(await dump()).toBe(before);
      },
    };
  }

  it.each([
    ['名前が変わる', { name: '架空の別の車' }],
    ['消される', { deletedAt: 1 }],
    ['「人」になる', { kind: 'person', care: undefined }],
    ['車でも家でもなくなる', { kind: 'supply', care: undefined }],
    ['やることが消える', { care: [care[0]] }],
    ['読めない新しい形になる', { format: 2 }],
  ])('%sと、書かない', async (_, more) => {
    const { record, unchanged } = await interrupted(more);
    const found = await record(byName);
    expect(found.recorded).not.toBe(true);
    await unchanged();
  });

  it('家に変わると、走行距離は書かない', async () => {
    const { record, unchanged, id } = await interrupted({ kind: 'home' });
    expect((await record({ id, taskId: WASH, odometer: 100 })).isError).toBe(true);
    await unchanged();
  });

  it('つじつまの合わない距離の記録が挟まると、確かめ直す', async () => {
    const other = { id: hex(0), taskId: OIL, on: '2026-12-01', odometer: 50_000 };
    const { record, unchanged, id } = await interrupted({ careLog: [other] });
    const found = await record({ id, taskId: WASH, odometer: 100 });
    expect([found.recorded, found.text]).toEqual([false, expect.stringContaining('50000')]);
    await unchanged();
  });

  it.each([
    ['見るだけにする', ({ owner, guest }) => owner.setRole(guest, 'view')],
    ['保管庫で止める', ({ owner }) => allowVault(owner, false)],
    ['人を止める', ({ owner, guest }) => allowMember(owner, guest, false)],
    ['外す', ({ owner, guest }) => owner.remove(guest)],
  ] satisfies [string, (people: Awaited<ReturnType<typeof setUpShared>>) => Promise<unknown>][])(
    '共有の保管庫で「%s」と、書かない',
    async (_, change) => {
      const people = await setUpShared();
      const { owner, vault, agent } = people;
      const id = await addShared(owner, { kind: 'car', name: '架空の車', care });
      let before = '';
      beforeWrite(people, async () => {
        await change(people);
        before = await dump();
      });
      const found = await answer(agent, 'record_care', { vault, id, taskId: WASH });
      expect(found.recorded).not.toBe(true);
      expect(await dump()).toBe(before);
      expect((await openShared(owner, id)).careLog).toBeUndefined();
    },
  );
});

describe('悪意のある引数と、時計', () => {
  it('壊れた cursor と、ほかの道具の cursor は断る', async () => {
    const { agent, add, record } = await start();
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add({ kind: 'supply', name: `別のもの ${String(index)}`, care: undefined });
    }
    const input = { name: '架空の車', task: '洗車' };
    const first = await answer(agent, 'record_care', input);
    const { cursor } = JSON.parse(first.text.slice(first.text.indexOf('\n') + 1)) as {
      cursor: string;
    };
    const found = await agent.read<{ cursor: string }>('find_products', {});
    const before = await dump();
    const wrong = [found.cursor, 'x', `${cursor}A`, cursor.slice(1), '__proto__', 'x'.repeat(401)];
    for (const bad of wrong) expect((await record({ ...input, cursor: bad })).isError).toBe(true);
    for (const changes of [
      { note: 'a' },
      { shop: 'a' },
      { on: '2026-01-01' },
      { createTask: {} },
      { odometerChecked: false },
      { notDuplicateOf: [hex(0)] },
    ]) {
      expect((await record({ ...input, ...changes, cursor })).isError).toBe(true);
    }
    expect(await dump()).toBe(before);
  });

  it('日本の 0 時の前は次の日を断り、日付が変わってからの送り直しは増えない', async () => {
    const { server, id, record, open } = await start();
    server.time = Date.UTC(2026, 11, 31, 14, 59, 59);
    const input = { name: '架空の車', task: 'ワイパー', createTask: {} };
    expect((await record({ id, taskId: WASH, on: '2027-01-01' })).isError).toBe(true);
    expect((await record(input)).recorded).toBe(true);
    server.time += 1000;
    expect((await record(input)).recorded).toBe(false);
    const saved = await open();
    expect([saved.care?.length, saved.careLog?.length]).toEqual([3, 1]);
  });

  it('createTask 付きで距離がおかしければ、やることも作らない', async () => {
    const last = { id: hex(0), taskId: OIL, on: '2026-12-01', odometer: 30_000 };
    const { record } = await start({ careLog: [last] });
    const before = await dump();
    const found = await record({
      ...{ name: '架空の車', task: 'ワイパー', createTask: {}, odometer: 1 },
    });
    expect([found.recorded, found.isError]).toEqual([false, false]);
    expect(await dump()).toBe(before);
  });

  it('断る答えとログに、金額・店・メモを出さない', async () => {
    const { id, record, add } = await start();
    const big = await add({ future: 'y'.repeat(31_700) });
    const secrets = ['架空の秘密の店', '架空の秘密のメモ', '7654321'];
    const [shop = '', note = ''] = secrets;
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const rest = { price: 7_654_321, shop, note };
    const answers = [];
    for (const input of [
      { id: big, taskId: WASH },
      { id, taskId: hex(9) },
      { id: crypto.randomUUID(), taskId: WASH },
      { id, taskId: WASH, on: '2999-01-01' },
      { id, task: '洗車', [shop]: note },
      { name: '架空の車', task: '洗車', cursor: 'x' },
    ]) {
      answers.push((await record({ ...input, ...rest })).text);
    }
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    for (const secret of secrets) {
      expect(answers.join('\n')).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
  });
});

describe('上限', () => {
  it('30 回を超えて足し続けても、印は残っている記録の分だけ', async () => {
    const { id, record, open } = await start();
    for (let index = 0; index < 34; index += 1) {
      const on = `2026-${String(1 + Math.floor(index / 28)).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')}`;
      expect((await record({ id, taskId: WASH, on })).recorded).toBe(true);
    }
    const saved = await open();
    const kept = (saved.careLog ?? []).map((each) => `careLog:${each.id}`);
    expect(kept).toHaveLength(30);
    expect([...(saved.agent?.unchecked ?? [])].sort()).toEqual(kept.sort());
  });

  it('いっぱいのときの古すぎる日付は、createTask があっても書かない', async () => {
    const careLog = Array.from({ length: 30 }, (_, index) => ({
      ...{ id: hex(index), taskId: WASH, on: `2026-11-${String(index + 1).padStart(2, '0')}` },
    }));
    const { id, record } = await start({ careLog });
    const before = await dump();
    expect((await record({ id, taskId: WASH, on: '2000-01-01' })).text).toContain('古');
    expect(await dump()).toBe(before);
  });

  it('31 KiB の手前で、記録できた分は、印を足しても 31 KiB を超えない', async () => {
    const { add, record } = await start();
    let recorded = 0;
    for (let length = 30_700; length <= 31_600; length += 60) {
      const id = await add({ future: 'a'.repeat(length) });
      const found = await record({ id, taskId: WASH, note: 'メモ'.repeat(20) });
      if (!found.recorded) continue;
      recorded += 1;
      expect(await sizeOf(id)).toBeLessThanOrEqual(31 * 1024 - 300);
    }
    expect(recorded).toBeGreaterThan(0);
  });
});

describe('古い値と、知らない項目', () => {
  const odd = {
    care: [
      {
        ...{ id: OIL, name: '長'.repeat(60), every: 9999, unit: 'year', distance: 5_000_000 },
        ...{ notice: [30], later: 'T' },
      },
    ],
    careLog: [
      {
        ...{ id: hex(0), taskId: OIL, on: '2026-01-01', price: 2_000_000_000_000 },
        ...{ shop: '店'.repeat(90), odometer: 99_999_999, note: 'm\nn', later: 'R' },
      },
    ],
    vehicle: { fuel: 'hydrogen', tank: 5000, color: '色'.repeat(60), later: 'V' },
  };

  it('ほかの所を直しても、そのまま残る', async () => {
    const { open, update } = await start(odd);
    expect((await update({ vehicle: { oil: '0W-20' } })).updated).toBe(true);
    expect((await update({ version: 2, careLog: [{ id: hex(0), note: 'x' }] })).updated).toBe(true);
    expect((await update({ version: 3, care: [{ id: OIL, name: '点検' }] })).updated).toBe(true);
    const saved = await open();
    expect(saved.vehicle).toEqual({ ...odd.vehicle, oil: '0W-20' });
    expect(saved.careLog).toEqual([{ ...odd.careLog[0], note: 'x' }]);
    expect(saved.care).toEqual([{ ...odd.care[0], name: '点検' }]);
  });
});

describe('1 回の update_product で、消す・直す・足すを混ぜる', () => {
  const careLog = [
    { id: hex(0), taskId: OIL, on: '2026-01-01' },
    { id: hex(1), taskId: WASH, on: '2026-01-02' },
  ];

  it('消すやることの記録も直そうとすると、何も書かない', async () => {
    const { update } = await start({ careLog });
    const before = await dump();
    const found = await update({ removeCareIds: [OIL], careLog: [{ id: hex(0), price: 1 }] });
    expect(found.isError).toBe(true);
    expect(await dump()).toBe(before);
  });

  it('消して、同じ名前で足し直すと、新しい ID で、記録は消える', async () => {
    const { update, open } = await start({ careLog });
    const found = await update({ removeCareIds: [OIL], care: [{ name: 'オイル交換' }] });
    expect(found.updated).toBe(true);
    const saved = await open();
    expect(saved.care?.map(({ name }) => name)).toEqual(['洗車', 'オイル交換']);
    expect(saved.care?.at(-1)?.id).not.toBe(OIL);
    expect(saved.careLog).toEqual([careLog[1]]);
  });

  const long = careLog.map((each) => ({ ...each, note: 'あ'.repeat(100) }));
  it.each([
    [
      '期限を足して、メモを短くする',
      { deadlines: [{ name: '点検', action: 'end', dueOn: '2027-01-01' }] },
    ],
  ])('差し引きで小さくなるなら、%sことができる', async (_, added) => {
    const { update, add, account } = await start({ careLog: long });
    // 記録の全部を、画面の上限の 10 バイト下にする。足すだけなら超える
    const probe = await add({ future: 'a'.repeat(30_000) });
    const length = 30_000 + (31 * 1024 - 10 - (await sizeOf(probe)));
    const id = await add({ future: 'a'.repeat(length) });
    expect(await sizeOf(id)).toBe(31 * 1024 - 10);
    const shorten = long.map(({ id: recordId }) => ({ id: recordId, note: 'a' }));
    const found = await update({ id, ...added, careLog: shorten });
    expect([found.isError, found.updated]).toEqual([false, true]);
    expect((await openRecord(account, id)).careLog?.map(({ note }) => note)).toEqual(['a', 'a']);
  });
});

describe('見えない文字', () => {
  const HIDDEN_NAME = 'オイル\u200B交換';

  it('画面で入った見えない文字のあるやることは、見せた名前で指せて、2 つ作られない', async () => {
    const { record, open } = await start({ care: [{ id: OIL, name: HIDDEN_NAME }] });
    const found = await record({ name: '架空の車', task: 'オイル交換', createTask: {} });
    expect((await open()).care).toHaveLength(1);
    expect(found.taskCreated).not.toBe(true);
  });

  it('見せた名前と同じやることは、足せない', async () => {
    const { update, open } = await start({ care: [{ id: OIL, name: HIDDEN_NAME }] });
    await update({ care: [{ name: 'オイル交換' }] });
    expect((await open()).care).toHaveLength(1);
  });

  it.each([
    ['記録の店', { careLog: [{ id: hex(0), shop: '\u200B\u2060' }] }],
    ['記録のメモ', { careLog: [{ id: hex(0), note: '\u200B' }] }],
    ['車の色', { vehicle: { color: '\u200B\u{E0041}' } }],
    ['車の色 (空)', { vehicle: { color: '' } }],
    ['やることの名前', { care: [{ id: OIL, name: '\u200B' }] }],
  ])('「追加」だけのトークンは、%sを見えない文字で空にできない', async (_, change) => {
    const careLog = [{ id: hex(0), taskId: OIL, on: '2026-01-01', shop: '店', note: 'メモ' }];
    const { update, agent } = await start({ careLog, vehicle: { color: '白' } });
    const before = await dump();
    expect((await update(change, agent)).isError).toBe(true);
    expect(await dump()).toBe(before);
  });
});

describe('番号のある車とない車', () => {
  const numbers = { plate: '架空 300 あ 98-76', chassis: '長'.repeat(40) };
  const car = {
    ...{ kind: 'car', name: '架空の車', care, vehicle: { color: '白' } },
    careLog: [{ id: hex(0), taskId: WASH, on: '2026-01-31', note: 'あ'.repeat(100) }],
  };
  const normalized = (text: string) =>
    text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
      .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{12}\b/g, 'SHORT')
      .replace(/\b(?!3000000000)\d{12}\b/g, 'SHORT');

  /** 1 つのアカウントで、前の車を消してから、次を入れる。登録できる人は 1 人なので */
  async function run() {
    const { server, browser, account, library } = await setUp();
    const agent = new Agent(
      server,
      (await connect(browser, account, { canAdd: true, canDelete: true })).text,
    );
    const add = async (vehicleNumbers: object | undefined, more: object = {}) => {
      await env.DB.prepare('DELETE FROM products').run();
      return addProduct(library, account, { ...car, vehicleNumbers, ...more });
    };
    return { agent, add };
  }

  const LONG = '長'.repeat(40);
  const operations: readonly (readonly [string, string, (id: string) => object])[] = [
    ['記録', 'record_care', (id) => ({ id, taskId: OIL, note: 'メモ' })],
    ['作って記録', 'record_care', (id) => ({ id, task: LONG, createTask: {} })],
    ['車両情報', 'update_product', (id) => ({ id, version: 1, vehicle: { tire: LONG } })],
    ['やること', 'update_product', (id) => ({ id, version: 1, care: [{ name: LONG }] })],
    [
      '短くする',
      'update_product',
      (id) => ({ id, version: 1, careLog: [{ id: hex(0), note: 'a' }] }),
    ],
    ['消す', 'update_product', (id) => ({ id, version: 1, removeCareIds: [WASH] })],
    ['呼び名', 'update_product', (id) => ({ id, version: 1, nickname: LONG })],
  ];

  it.each(operations)(
    '%sが入る大きさの境目と、その前後の答えが同じ',
    async (label, tool, inputOf) => {
      const { agent, add } = await run();
      const answerOf = async (vehicleNumbers: object | undefined, length: number) => {
        const id = await add(vehicleNumbers, { future: 'a'.repeat(length) });
        return normalized((await agent.result(tool, inputOf(id))).text);
      };
      const fails = (text: string) => text.includes('多すぎます');
      let [low, high] = [29_000, 31_800];
      // 短くする・消すは、超えていても断らない
      const shrinks = ['短くする', '消す'].includes(label);
      expect(fails(await answerOf(undefined, high))).toBe(!shrinks);
      if (fails(await answerOf(undefined, high))) {
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (fails(await answerOf(undefined, middle))) high = middle;
          else low = middle;
        }
      }
      for (const length of [low - 1, low, high, high + 100]) {
        expect(await answerOf(numbers, length)).toBe(await answerOf(undefined, length));
      }
    },
  );

  it('どの道具の答えも、1 文字も違わない', async () => {
    const { agent, add } = await run();
    const answers = async (vehicleNumbers: object | undefined) => {
      const id = await add(vehicleNumbers);
      const calls: (readonly [string, object])[] = [
        ['find_products', {}],
        ['find_products', { query: '98-76' }],
        ['find_products', { query: '長長長' }],
        ['find_products', { careSoon: true }],
        ['get_product', { id }],
        ['add_product', { kind: 'car', name: '架空の車' }],
        ['record_purchase', { id, price: 1 }],
        ['record_care', { name: '98-76', task: '洗車' }],
        ['record_care', { name: '架空の車', task: '洗車', odometer: 10 }],
        ['update_product', { id, version: 9, maker: 'a' }],
        ['update_product', { id, version: 2, vehicle: null }],
        ['get_product', { id }],
        ['delete_product', { id, version: 3, name: '架空の車' }],
        ['update_product', { id, version: 4, maker: 'a' }],
      ];
      const texts = [];
      for (const [name, input] of calls) {
        texts.push(normalized((await agent.result(name, input)).text));
      }
      return texts;
    };
    expect(await answers(numbers)).toEqual(await answers(undefined));
  });
});
