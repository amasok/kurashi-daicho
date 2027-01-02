// 契約と消耗品の対象を、画面に出すために調べるところ (docs/contract-targets.md)。記録は架空のもの
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  listDeadlines,
  listDisposed,
  listProducts,
  search,
} from '../src/contexts/library/application/lists.ts';
import { applyInput, toInput } from '../src/contexts/library/application/product-input.ts';
import type { LibraryState, ProductEntry } from '../src/contexts/library/application/state.ts';
import { cutLinks } from '../src/contexts/library/application/target-links.ts';
import { namedWithTarget } from '../src/contexts/library/application/target-names.ts';
import {
  linkedTargets,
  relatedOf,
  searchChoices,
  targetChoices,
} from '../src/contexts/library/application/targets.ts';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import { newLinkedPath, routeOf } from '../src/contexts/library/ui/navigation.ts';
import { Related, StillRunning, Targets } from '../src/contexts/library/ui/related.tsx';
import { namesToBuy } from '../src/contexts/library/ui/share-supplies.tsx';

const TODAY = '2027-01-02' as CalendarDate;
const DAY = (on: string) => on as CalendarDate;
const entry = (
  id: string,
  kind: string | undefined,
  name: string,
  more: Partial<Product> = {},
  vaultId = 'home',
): ProductEntry => ({
  ...{ id, vaultId, version: 1, generation: 1, locked: null, deletedAt: null, createdBy: 'me' },
  ...{ expired: [], waiting: null, unsentFiles: [] },
  product: {
    ...{ format: 1, name, warranties: [], documents: [], editedAt: 1 },
    ...(kind !== undefined && { kind }),
    ...more,
  },
});
const IDS = new Map<string, string>();
/** 短い名前ごとに決まった、決まりに合う ID */
const uuid = (name: string): string => {
  const id = IDS.get(name) ?? crypto.randomUUID();
  IDS.set(name, id);
  return id;
};
const to = (...ids: string[]) => ({ targets: ids.map((id) => ({ id })) });
const paying = (amount: number, currency?: 'usd', every = 1): Partial<Product> => ({
  ...(currency && { format: 4 }),
  payments: [{ id: 'p', name: '月額' }],
  history: [
    {
      id: 'h',
      on: DAY('2026-01-01'),
      paymentId: 'p',
      amount,
      every,
      ...(currency && { currency }),
    },
  ],
});
const renewing = (dueOn: string, more: object = {}): Partial<Product> => ({
  deadlines: [{ id: 'd', name: '更新', action: 'renew', dueOn: DAY(dueOn), ...more }],
});

const CAR = entry('car', 'car', 'あおぞら号', { nickname: 'ファミリーカー' });
const HOUSE = entry('house', 'home', '架空の家');
const WASHER = entry('washer', undefined, 'ほしぞら洗濯機');
const settled: Pick<LibraryState, 'complete' | 'receiving' | 'problem' | 'unread'> = {
  ...{ complete: true, receiving: false, problem: null, unread: 0 },
};

describe('名前に添える対象', () => {
  const named = (contract: ProductEntry, ...others: ProductEntry[]) =>
    namedWithTarget(contract, [contract, ...others]);

  it('呼び名を優先し、記録の順ではじめのものと、残りの数を出す', () => {
    const contract = entry('c', 'contract', '遠隔操作アプリ', to('car', 'house'));
    expect(named(contract, HOUSE, CAR)).toBe('遠隔操作アプリ（ファミリーカー ほか 1 件）');
    expect(named(entry('c', 'contract', '遠隔操作アプリ'), CAR)).toBe('遠隔操作アプリ');
  });

  it('消したもの・ないもの・違う保管庫・対象になれない種類は添えず、数にも入れない。手放したものは添える', () => {
    const deleted = entry('gone', 'car', '消した車', { deletedAt: 1 });
    const other = entry('other', 'car', 'ほかの家の車', {}, 'club');
    const asset = entry('asset', 'asset', '架空の株');
    const sold = entry('sold', 'car', '前の車', { disposedOn: TODAY });
    const contract = entry('c', 'contract', '保険', to('gone', 'other', 'asset', 'none', 'sold'));
    expect(named(contract, deleted, other, asset, sold)).toBe('保険（前の車）');
  });

  it('同じ ID の記録がほかの保管庫にあっても、同じ保管庫のほうを使う', () => {
    const fake = entry('car', 'car', '偽の車', {}, 'club');
    const contract = entry('c', 'contract', '保険', to('car'));
    expect(named(contract, CAR, fake)).toBe('保険（ファミリーカー）');
  });

  it('改行で、ほかの行に見せかけられない', () => {
    const car = entry('car', 'car', 'あおぞら号\n期限なし');
    expect(named(entry('c', 'contract', '保険', to('car')), car)).not.toContain('\n');
  });

  it('どの期限を出すかと、「買うものを送る」の文は変えない', () => {
    const shownOf = (more: Partial<Product>) => {
      const contract = entry('c', 'contract', '保険', { ...more, ...renewing('2027-01-10') });
      const { urgent, within30Days } = listDeadlines([contract, CAR], TODAY);
      return [urgent, ...within30Days].map((row) => row?.deadline);
    };
    expect(shownOf(to('car'))).toEqual(shownOf({}));
    const oil = entry('oil', 'supply', '架空のオイル', to('car'));
    expect(namesToBuy([{ entry: oil, dueOn: TODAY, daysLeft: 0 }])).toEqual(['架空のオイル']);
  });
});

it('対象の名前と呼び名で契約が見つかり、契約の名前で対象は見つからない', () => {
  const contract = entry('c', 'contract', '遠隔操作アプリ', to('car'));
  const ended = entry('e', 'contract', '前の保険', { ...to('car'), disposedOn: TODAY });
  const entries = [CAR, contract, ended, HOUSE];
  const all = [...listProducts(entries, TODAY), ...listDisposed(entries)];
  const found = (query: string) =>
    search(all, query)
      .map((item) => item.entry.id)
      .sort();
  expect(found('ふぁみりーかー')).toEqual(['c', 'car', 'e']);
  expect(found('あおぞら')).toEqual(['c', 'car', 'e']);
  // 契約の名前と対象の名前を、一緒に打てる
  expect(found('遠隔 ファミリー')).toEqual(['c']);
  expect(found('遠隔操作')).toEqual(['c']);
});

describe('付いている対象', () => {
  const state = (more: Partial<typeof settled> = {}, ...entries: ProductEntry[]) => ({
    ...{ ...settled, ...more, entries },
  });
  const statusOf = (at: ReturnType<typeof state>, id: string) =>
    linkedTargets(at, 'home', 'contract', [{ id }])[0]?.status;

  it('開けるもの・消したもの・対象になれない種類を分ける', () => {
    const deleted = entry('gone', 'car', '消した車', { deletedAt: 1 });
    const asset = entry('asset', 'asset', '架空の株');
    const at = state({}, CAR, deleted, asset);
    expect(['car', 'gone', 'asset'].map((id) => statusOf(at, id))).toEqual([
      ...['shown', 'deleted', 'missing'],
    ]);
  });

  it('最後まで受け取ったと分かるときだけ、見つからないと言う', () => {
    expect(statusOf(state(), 'none')).toBe('missing');
    for (const more of [
      { complete: false },
      { receiving: true },
      { problem: 'unreachable' as const },
      { unread: 1 },
    ]) {
      expect(statusOf(state(more), 'none')).toBe('waiting');
    }
  });

  it('選べるのは、同じ保管庫の、消しても手放してもいないものだけ。人は契約にだけ出す', () => {
    const entries = [
      ...[CAR, HOUSE, WASHER],
      entry('me', 'person', 'はなこの控え'),
      entry('sold', 'car', '前の車', { disposedOn: TODAY }),
      entry('gone', 'car', '消した車', { deletedAt: 1 }),
      entry('other', 'car', 'ほかの家の車', {}, 'club'),
      entry('stock', 'asset', '架空の株'),
      entry('c', 'contract', '保険'),
    ];
    const ids = (from: 'contract' | 'supply') =>
      targetChoices(entries, 'home', from)
        .map(({ id }) => id)
        .sort();
    expect(ids('contract')).toEqual(['car', 'house', 'me', 'washer']);
    expect(ids('supply')).toEqual(['car', 'house', 'washer']);
    const found = (query: string) => searchChoices(entries, query).map(({ id }) => id);
    expect(found('ふぁみりー')).toEqual(['car']);
    expect(found('あおぞら')).toEqual(['car']);
  });
});

describe('関連する契約と消耗品', () => {
  it('月あたりの額と、自動で続くものは次に来る日を出す。額は割らずに、ほかの対象の数を添える', () => {
    const entries = [
      ...[CAR, HOUSE],
      entry('b', 'contract', 'い 保険', {
        ...to('car', 'house', 'none'),
        ...paying(24_000, undefined, 12),
      }),
      entry('a', 'contract', 'あ アプリ', {
        ...{ ...to('car'), ...paying(3.5, 'usd') },
        ...renewing('2026-01-20', { action: 'auto', months: 1 }),
      }),
      entry('x', 'contract', 'ほかの契約', paying(1)),
      entry('gone', 'contract', '消した契約', { ...to('car'), deletedAt: 1 }),
      entry('club', 'contract', 'ほかの保管庫の契約', to('car'), 'club'),
    ];
    const { contracts, ended } = relatedOf(entries, CAR, TODAY);
    expect(ended).toEqual([]);
    expect(
      contracts.map(({ entry: { id }, monthly, deadline, others }) => [
        ...[id, monthly.jpy, monthly.usd, deadline?.dueOn, others],
      ]),
    ).toEqual([
      ['a', undefined, 3.5, '2027-01-20', 0],
      ['b', 2000, undefined, undefined, 1],
    ]);
  });

  it('解約したものは、新しい順に分ける。買わなくなった消耗品は出さない', () => {
    const entries = [
      CAR,
      entry('old', 'contract', '前の保険', { ...to('car'), disposedOn: DAY('2025-01-01') }),
      entry('new', 'contract', 'この間までの保険', { ...to('car'), disposedOn: DAY('2026-12-01') }),
      entry('oil', 'supply', '架空のオイル', to('car')),
      entry('wax', 'supply', '前のワックス', { ...to('car'), disposedOn: TODAY }),
    ];
    const related = relatedOf(entries, CAR, TODAY);
    expect(related.ended.map(({ id }) => id)).toEqual(['new', 'old']);
    expect(related.supplies.map((each) => [each.entry.id, each.outlook?.status])).toEqual([
      ['oil', 'too-few'],
    ]);
  });

  it('人には契約だけ。対象になれない種類には、どちらも出さない', () => {
    const me = entry('me', 'person', 'はなこの控え');
    const contract = entry('c', 'contract', '架空の生命保険', to('me'));
    const oil = entry('oil', 'supply', '架空のオイル', to('me'));
    const related = relatedOf([me, contract, oil], me, TODAY);
    expect(related.kinds).toEqual(['contract']);
    expect(related.contracts.map((each) => each.entry.id)).toEqual(['c']);
    expect(related.supplies).toEqual([]);
    expect(relatedOf([contract], contract, TODAY).kinds).toEqual([]);
  });
});

it('移すと切れるものを、移す前に分ける。解約した契約は知らせない', () => {
  const contract = entry('c', 'contract', '保険', to('car', 'none'));
  const oil = entry('oil', 'supply', '架空のオイル', to('car'));
  const ended = entry('e', 'contract', '前の保険', { ...to('car'), disposedOn: TODAY });
  const entries = [CAR, contract, oil, ended];
  const state = { ...settled, entries, movedIds: new Map<string, string>() };
  const ids = (moving: ProductEntry[]) => {
    const { targets, unnamed, contracts, supplies } = cutLinks(state, moving, 'club');
    return [targets, contracts, supplies]
      .map((all) => all.map(({ id }) => id))
      .concat([[String(unnamed)]]);
  };
  expect(ids([CAR])).toEqual([[], ['c'], ['oil'], ['0']]);
  expect(ids([contract])).toEqual([['car'], [], [], ['1']]);
  expect(ids([CAR, contract])).toEqual([[], [], ['oil'], ['1']]);
  // 受け取り終わっていなければ、なくなったとは言わない
  const early = cutLinks({ ...state, complete: false }, [contract], 'club');
  expect([early.unnamed, early.waiting]).toEqual([0, 1]);
});

describe('登録と編集の入力', () => {
  const base = entry('c', 'contract', '保険', to(uuid('car'), uuid('house'))).product as Product;
  const applied = (product: Product, ids: readonly string[]) =>
    applyInput(product, { ...toInput(product), targets: ids.map((id) => ({ id: uuid(id) })) }, 9);

  it('変わった対象だけを付け外しし、残したものの並びは変えない', () => {
    expect(applied(base, ['washer', 'house'])?.targets).toEqual(
      to(uuid('house'), uuid('washer')).targets,
    );
    expect(applied(base, [])).not.toHaveProperty('targets');
  });

  it('上限を超えて足せず、付けられない種類には入れない', () => {
    const many = Array.from({ length: 11 }, (_, index) => `t${String(index)}`);
    expect(applied(base, many)).toBeNull();
    const car = CAR.product as Product;
    expect(applied(car, ['house'])).not.toHaveProperty('targets');
  });
});

it('エージェントが変えた対象は、名前で出す。分からなければ、付いているかだけを出す', () => {
  const [car, house] = [uuid('car'), uuid('house')];
  const product: Product = {
    ...(entry('c', 'contract', '保険', to(car)).product as Product),
    agent: {
      ...{ name: '架空のエージェント', at: 5, action: 'edited' },
      unchecked: [`target:${car}`, `target:${house}`],
      before: {
        at: 5,
        items: [{ key: `target:${car}` }, { key: `target:${house}`, value: { id: house } }],
      },
    },
  };
  const textsOf = (names?: (id: string) => string | undefined) =>
    changedRows(product, false, names).rows.map(({ tag, before, now }) => [tag, before ?? now]);
  expect(textsOf((id) => (id === car ? 'ファミリーカー' : '架空の家'))).toEqual([
    ['追加', 'ファミリーカー'],
    ['削除', '架空の家'],
  ]);
  expect(textsOf()).toEqual([
    ['追加', '付いている'],
    ['削除', '付いている'],
  ]);
});

it('対象を決めた登録の道は、契約と消耗品だけを読む', () => {
  const id = crypto.randomUUID();
  expect(routeOf(newLinkedPath(id, 'supply'))).toEqual({
    ...{ screen: 'new-linked', id, kind: 'supply' },
  });
  expect(routeOf(`/products/${id}/add/asset`)).toBeNull();
});

describe('詳細の画面', () => {
  const Link = (({ to: path, children }: { to: string; children: string }) =>
    createElement('a', { href: path }, children)) as FunctionComponent;
  const show = (
    Screen: unknown,
    shown: ProductEntry,
    entries: ProductEntry[],
    more: { viewOnly?: boolean; complete?: boolean } = {},
  ): string => {
    const { viewOnly = false, complete = true } = more;
    return renderToStaticMarkup(
      createElement(Screen as FunctionComponent<Record<string, unknown>>, {
        ...{ library: {}, navigation: { Link }, Link, today: TODAY, entry: shown, target: shown },
        ...{ entries, state: { ...settled, complete, entries }, disabled: viewOnly, viewOnly },
      }),
    );
  };
  const contract = entry('c', 'contract', '遠隔操作アプリ', to('car', 'none'));

  it('見るだけの人には、対象と契約は見せて、外すことと足すことは出さない', () => {
    expect(show(Targets, contract, [CAR, contract])).toContain('見つからない対象を外す');
    const targets = show(Targets, contract, [CAR, contract], { viewOnly: true });
    expect(targets).toContain('/products/car');
    expect(targets).toContain('見つからない対象');
    expect(targets).not.toContain('button');
    const related = show(Related, CAR, [CAR, contract], { viewOnly: true });
    expect(related).toContain('/products/c');
    expect(related).not.toContain('を足す');
    // 契約も消耗品もなければ、節ごと出さない
    expect(show(Related, CAR, [CAR], { viewOnly: true })).toBe('');
  });

  it('受け取り終わるまでは、対象をなくなったと言わず、外すボタンも出さない', () => {
    const html = show(Targets, contract, [contract], { complete: false });
    expect(html).toContain('まだ読み込めていない対象');
    expect(html).not.toContain('見つからない対象');
    expect(html).not.toContain('button');
  });

  it('手放したものには、足すところを出さない。手放す前には、続いている契約だけを知らせる', () => {
    expect(show(Related, CAR, [CAR])).toContain('/products/car/add/contract');
    const sold = entry('car', 'car', 'あおぞら号', { disposedOn: TODAY });
    expect(show(Related, sold, [sold, contract])).not.toContain('を足す');
    const ended = entry('e', 'contract', '前の保険', { ...to('car'), disposedOn: TODAY });
    const notice = show(StillRunning, CAR, [CAR, contract, ended]);
    expect(notice).toContain('続いている契約が 1 件あります。');
    expect(notice).not.toContain('前の保険');
    expect(show(StillRunning, CAR, [CAR, ended])).toBe('');
  });

  it('名前の中のタグは、文字として出す', () => {
    const odd = entry('car', 'car', '<img src=x>');
    expect(show(Targets, contract, [odd, contract])).not.toContain('<img');
  });
});
