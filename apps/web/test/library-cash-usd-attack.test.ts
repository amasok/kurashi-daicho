// ドルの口座を壊しにいく。2 台がオフラインで通貨と残高を直す、古い入力画面、桁の大きい合計。中身もレートも架空のもの
import type { Balance, CalendarDate, Product } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { newInput, toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
type Currency = 'jpy' | 'usd';

/** 円かドルの口座を 1 つ作り、2 台で受け取る */
async function twoDevices(currency: Currency = 'jpy') {
  const server = new FakeLibraryServer();
  const hanako = await newAccount('hanako');
  const first = await new FakeDevice(server, ['hanako']).open(hanako);
  const blank = newInput('asset', TODAY);
  const made = { ...blank, name: '生活費', asset: { ...blank.asset, type: 'cash', currency } };
  const saved = await first.edit().save(made, undefined, hanako.vaults[0]?.id);
  expect(saved.status).toBe('saved');
  await first.sync();
  const second = await new FakeDevice(server, ['hanako']).open(hanako);
  await second.sync();
  return { server, first, second, id: only(first).id };
}

async function switchTo(library: Library, id: string, currency: Currency) {
  const input = toInput(only(library).product as Product);
  return library.edit(id).save({ ...input, asset: { ...input.asset, currency } });
}

const shape = (library: Library) => {
  const { product } = only(library);
  return {
    currency: product.asset?.currency ?? 'jpy',
    amounts: (product.balances ?? []).map(({ amount }) => amount),
  };
};

/** 送り直して、その結果と相手の分を受け取る */
async function send(library: Library) {
  await library.sync({ resend: true });
  await flush(library);
}

/** 重なりを聞かれた端末で、片方を選ぶ */
async function choose(library: Library, side: 'mine' | 'theirs') {
  const { id, waiting } = only(library);
  if (waiting?.step !== 'choose') throw new Error('聞かれていない');
  const choices = Object.fromEntries(waiting.conflicts.map(({ key }) => [key, side]));
  expect(await library.choose(id, waiting.seen, choices)).toBeNull();
}
const isAsked = (library: Library) => only(library).waiting?.step === 'choose';

describe('2 台がオフラインで、通貨の替えと残高の追加を重ねる', () => {
  it.each([
    ['dollar', 'mine'],
    ['dollar', 'theirs'],
    ['yen', 'mine'],
    ['yen', 'theirs'],
  ] as const)('%s の端末から先に送り、%s を選んでも、混ざらない', async (sender, side) => {
    const { server, first: dollar, second: yen, id } = await twoDevices();
    server.offline = true;
    expect((await switchTo(dollar, id, 'usd')).status).toBe('saved');
    expect(await dollar.entries.addBalance(id, { on: TODAY, amount: 12.25 }, 'usd')).toBeNull();
    expect(await yen.entries.addBalance(id, { on: TODAY, amount: 500_000 }, 'jpy')).toBeNull();
    server.offline = false;
    const order = sender === 'dollar' ? [dollar, yen] : [yen, dollar];
    for (const library of order) await send(library);

    const [asked, ...others] = order.filter(isAsked);
    if (!asked) throw new Error('どちらも聞かれていない');
    expect(others).toEqual([]);
    await choose(asked, side);
    await send(asked);
    for (const library of order) await library.sync({ fresh: true });

    const expected =
      (side === 'mine') === (asked === dollar)
        ? { currency: 'usd', amounts: [12.25] }
        : { currency: 'jpy', amounts: [500_000] };
    expect(shape(dollar)).toEqual(expected);
    expect(shape(yen)).toEqual(expected);
  });

  it('ドルの残高をすべて消して円にした端末と、ドルの残高を直した端末', async () => {
    const { server, first, second, id } = await twoDevices('usd');
    await first.entries.addBalance(id, { on: TODAY, amount: 10.5 }, 'usd');
    await first.sync({ resend: true });
    await second.sync({ fresh: true });

    server.offline = true;
    const seen = only(first).product.balances?.[0] as Balance;
    expect(await first.entries.removeBalance(id, seen)).toBeNull();
    expect((await switchTo(first, id, 'jpy')).status).toBe('saved');
    await first.entries.addBalance(id, { on: day('2026-12-01'), amount: 700 }, 'jpy');
    await second.entries.editBalance(id, seen, { on: TODAY, amount: 99.75 }, 'usd');
    server.offline = false;
    await send(second);
    await send(first);
    // 円にした端末か、ドルの残高を直した端末の、後で送ったほうに聞く。円にするほうを選ぶ
    if (isAsked(first)) await choose(first, 'mine');
    else if (isAsked(second)) await choose(second, 'theirs');
    for (const library of [first, second]) await send(library);
    await first.sync({ fresh: true });

    expect(shape(first)).toEqual({ currency: 'jpy', amounts: [700] });
    expect(shape(second)).toEqual(shape(first));
  });
});

describe('古い入力画面', () => {
  it('円で開いた編集の画面で、ドルに替えて保存する間に、円の残高が入っていても、ドルとして読まない', async () => {
    const { first, id } = await twoDevices();
    const editor = first.edit(id);
    const input = toInput(only(first).product as Product);
    expect(await first.entries.addBalance(id, { on: TODAY, amount: 500_000 }, 'jpy')).toBeNull();
    const result = await editor.save({ ...input, asset: { ...input.asset, currency: 'usd' } });
    expect(result.status).not.toBe('saved');
    expect(shape(first)).toEqual({ currency: 'jpy', amounts: [500_000] });
  });

  it('古い通貨の残高を直そうとしても、書かない', async () => {
    const { first, id } = await twoDevices('usd');
    await first.entries.addBalance(id, { on: TODAY, amount: 10.5 }, 'usd');
    const seen = only(first).product.balances?.[0] as Balance;
    expect(await first.entries.editBalance(id, seen, { on: TODAY, amount: 3000 }, 'jpy')).toBe(
      'changed',
    );
    expect(shape(first)).toEqual({ currency: 'usd', amounts: [10.5] });
  });
});

const entry = (name: string, amount: number, currency: Currency) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 5, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
      asset: { type: 'cash', ...(currency === 'usd' && { currency }) },
      balances: [{ on: TODAY, amount, checkedAt: 1 }],
    },
  }) satisfies ProductEntry;

describe('円への丸めと、桁の大きい合計', () => {
  const list = (entries: readonly ProductEntry[], rate: UsdRate) =>
    listAssets(entries, [], TODAY, false, [rate]);

  it('合計は、口座ごとに丸めた円の足し算で、行の値と合う', () => {
    const entries = ['あ', 'い', 'う'].map((name) => entry(name, 0.01, 'usd'));
    // 0.01 ドル × 150 円 = 1.5 円。1 つずつ 2 円に丸める
    const { total, rows } = list(entries, { on: TODAY, sen: 15_000 });
    expect(rows.map((row) => row.total.value)).toEqual([2, 2, 2]);
    expect(total.value).toBe(6);
  });

  it('上限の残高が 200 口座あっても、円もセントも整数のまま狂わない', () => {
    const entries = Array.from({ length: 200 }, (_, index) =>
      entry(`口座${String(index)}`, 9_999_999_999, 'usd'),
    );
    const { total, rows } = list(entries, { on: TODAY, sen: 100_000 });
    expect(total.value).toBe(9_999_999_999 * 1000 * 200);
    expect(rows[0]?.dollars?.value).toBe(999_999_999_900);
  });

  it('レートが 1 つもなくても、0 ドルは 0 円にせず、合計に入っていないものとして数える', () => {
    const { total } = listAssets([entry('空', 0, 'usd')], [], TODAY, false, []);
    expect(total).toMatchObject({ value: undefined, unvalued: 1 });
  });
});
