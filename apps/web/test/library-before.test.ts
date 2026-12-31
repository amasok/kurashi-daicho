// エージェントが変えた項目の、前といまの見せ方 (docs/assets.md の「前の内容」)。中身は架空のもの
import { editedByAgent, type Product } from '@torisetsu/domain/library';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { AgentNote } from '../src/contexts/library/ui/agent-note.tsx';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import { excerptOf } from '../src/contexts/library/ui/changed-items.tsx';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const [A, B, C] = ['00000000000a', '00000000000b', '00000000000c'] as const;
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const base = {
  ...{ format: 1, name: '架空のもの', warranties: [], documents: [], editedAt: 1 },
} as unknown as Product;
const stock = {
  ...{ ...base, kind: 'asset', asset: { type: 'stock-jp', payoutRatio: 30 } },
  lots: [{ id: A, holder: 'はると', quantity: 100, cost: 2000 }],
  dividends: [{ id: B, month: 3, amount: 50, holdUntil: '03-28', checkedAt: 1 }],
} as unknown as Product;
const contract = {
  ...{ ...base, kind: 'contract' },
  deadlines: [{ id: uuid(1), name: '更新月', action: 'renew', dueOn: '2027-01-31', months: 24 }],
  payments: [{ id: uuid(2), name: '月額', deadlineId: uuid(1) }],
} as unknown as Product;

const edit = (from: Product, change: object, others: string[] = []) =>
  editedByAgent(from, { ...from, ...change }, '架空の係', 5, undefined, others);
const rows = (product: Product, hides = false) => changedRows(product, hides).rows;
const shown = (product: Product, hides = false) =>
  renderToStaticMarkup(
    createElement(
      HiddenAmountsProvider,
      { value: hides },
      createElement(AgentNote as unknown as FunctionComponent<object>, {
        ...{ library: {}, entry: { id: 'p', product }, disabled: false, onDone: () => undefined },
      }),
    ),
  );

describe('変わった所', () => {
  it('中の、変わった項目だけを出す。どれのことかは、変わっていないはじめの行で分かる', () => {
    const [dividend] = stock.dividends ?? [];
    const edited = edit(stock, { dividends: [{ ...dividend, amount: 55, holdUntil: '03-30' }] });
    expect(rows(edited)).toEqual([
      {
        ...{ key: `dividend:${B}`, title: '配当の予定：3月ごろ', notes: [] },
        before: '1 株 50円\n3月28日まで持つ（目安）',
        now: '1 株 55円\n3月30日まで持つ（目安）',
      },
    ]);
  });

  it('期限と支払い。消した期限の名前は、前の内容から引く', () => {
    const [deadline] = contract.deadlines ?? [];
    const later = edit(contract, { deadlines: [{ ...deadline, dueOn: '2029-01-31' }] });
    expect(rows(later)).toMatchObject([
      { title: '期限', before: '更新月 2027年1月31日', now: '更新月 2029年1月31日' },
    ]);
    const gone = edit(contract, { deadlines: [], payments: [{ id: uuid(2), name: '月額' }] });
    expect(rows(gone)).toMatchObject([
      { tag: '削除', before: expect.stringContaining('更新月') as string },
      { title: '支払い：月額', before: '「更新月」の更新と一緒に払う', now: '（なし）' },
    ]);
  });

  it('保証と売買の、足したものと消したもの', () => {
    const warranty = { id: uuid(3), type: 'maker', months: 12 };
    expect(rows(edit(base, { warranties: [warranty] }))).toMatchObject([{ tag: '追加' }]);
    const trade = { id: C, lotId: A, on: '2026-12-01', kind: 'buy', quantity: 10, price: 2100 };
    const traded = { ...stock, trades: [trade] } as unknown as Product;
    expect(rows(edit(traded, { trades: [] }))).toMatchObject([
      { tag: '削除', before: '2026年12月1日に買い増した\n10 株\n1 株 2,100円' },
    ]);
  });

  it('積立の設定は、持ち分の変わった所に出ていれば、重ねて出さない', () => {
    const plans = [{ from: '2027-01', amount: 30_000, day: 5 }];
    const fund = { ...stock, asset: { type: 'fund', per: 10_000 }, dividends: [] } as Product;
    const edited = edit(fund, { lots: [{ ...fund.lots?.[0], plans }] }, [`plan:${A}`]);
    expect(rows(edited)).toMatchObject([
      { title: '持ち分：はるとの分', now: '積立 毎月 5 日に 30,000円（2027年1月の分から）' },
    ]);
  });
});

describe('お知らせの文', () => {
  it.each(['__proto__', 'constructor', 'newthing:1', 'futureField', 'quote:zzz'])(
    '知らない項目 (%s) は、消したことにせず、題のない行も出さない',
    (key) => {
      const unchecked = key.startsWith('quote:') ? [key, `ask:${key}`] : [key];
      const made = {
        ...base,
        agent: {
          ...{ name: '架空の係', at: 5, action: 'edited', unchecked },
          before: { at: 5, items: [{ key, value: 'x' }, { key }] },
        },
      } as unknown as Product;
      expect(rows(made)).toEqual([]);
      expect(shown(made)).not.toMatch(/削除|NaN|残っていません/);
    },
  );

  it('新しい版の形式の記録は、額を読まず、項目名だけを出す', () => {
    const asset = { type: 'stock-foreign', currency: 'eur' };
    const from = { ...stock, format: 99, asset } as unknown as Product;
    const html = shown(edit(from, { lots: [{ ...stock.lots?.[0], cost: 3000 }], deadlines: [{}] }));
    expect(html).toContain('入れたか、変えた項目：');
    expect(html).not.toMatch(/円|残っていません/);
  });

  it('持ち分の前の内容を残せなくても、積立の設定の変わった所は出す', () => {
    const plans = [{ from: '2027-01', amount: 30_000, day: 5 }];
    const fund = { ...stock, asset: { type: 'fund', per: 10_000 }, dividends: [] } as Product;
    const made = edit(fund, { lots: [{ ...fund.lots?.[0], plans }] }, [`plan:${A}`]);
    const before = made.agent?.before as { items: { key: string }[] };
    const items = before.items.map((item) =>
      item.key === `lot:${A}` ? { key: item.key, lost: true } : item,
    );
    const less = { ...made, agent: { ...made.agent, before: { ...before, items } } } as Product;
    expect(rows(less)).toMatchObject([
      { notes: ['前の内容は残せませんでした。'] },
      { title: '積立・再投資の設定' },
    ]);
  });

  it('前の版が付けた印は、項目名と、残っていないことだけを出す', () => {
    const old = {
      ...{ ...base, model: 'B' },
      agent: { name: '架空の係', at: 5, action: 'edited', unchecked: ['model'] },
    } as Product;
    expect(shown(old)).toContain('入れたか、変えた項目：型番<br/>前の内容は残っていません。');
    expect(shown(edit(base, { model: 'B' }))).not.toContain('残っていません');
  });

  it('大きくて捨てたものは、残せなかったと書く', () => {
    const edited = edit({ ...base, note: 'あ'.repeat(1500) }, { note: '短い' });
    expect(shown(edited)).toContain('前の内容は残せませんでした。');
  });

  it('改行の代わりや、向きを変える文字で、別の行に見せかけられない。HTML にもならない', () => {
    const html = shown(edit(base, { note: 'x\u202Ey\u2028前<img src=x>' }));
    expect(html).not.toMatch(/[\u202E\u2028]|<img/);
  });

  it('長い文は、違い始める所から出す', () => {
    const [text, other] = ['あ'.repeat(200) + '前', 'あ'.repeat(200) + '今'];
    expect(excerptOf(text, other)).toBe(`…${'あ'.repeat(16)}前`);
    expect(excerptOf(text, `${text}続き`)).toMatch(/前$/);
    expect(excerptOf('短い', '')).toBe('短い');
    expect(excerptOf('い'.repeat(200), '')).toBe(`${'い'.repeat(120)}…`);
  });
});

describe('金額を隠す', () => {
  it.each([
    ['数と買値', { lots: [{ ...stock.lots?.[0], quantity: 777, cost: 888 }] }],
    ['配当', { dividends: [{ ...stock.dividends?.[0], amount: 777 }] }],
    ['配当性向', { asset: { type: 'stock-jp', payoutRatio: 77 } }],
    [
      '優待',
      {
        benefits: [
          ...[{ id: C, name: '割引', kind: 'percent', months: [3] }].map((each) => ({
            ...each,
            steps: [{ quantity: 777, value: 77 }],
          })),
        ],
      },
    ],
    ['分割の比率', { stockSplits: [{ id: C, on: '2026-12-01', from: 1, to: 77 }] }],
    ['値段', { quotes: [{ on: '2026-12-01', price: 777, checkedAt: 1 }] }],
  ])('%s を出さない', (_label, change) => {
    const from = { ...stock, quotes: [{ on: '2026-12-01', price: 666, checkedAt: 1 }] } as never;
    const edited = edit(from, change);
    expect(shown(edited)).toMatch(/77/);
    expect(shown(edited, true)).not.toMatch(/77|888|666|>2,000|100 株|50円|30%/);
  });

  it('増えたか減ったかではなく、変わったことだけを書く', () => {
    const [up, down] = [200, 50].map((quantity) =>
      rows(edit(stock, { lots: [{ ...stock.lots?.[0], quantity }] }), true),
    );
    expect(up).toEqual(down);
    expect(up).toMatchObject([{ notes: ['隠している金額か数が変わっています。'] }]);
  });
});

it('書き出しには、前の内容を入れない', async () => {
  const product = edit(base, { model: 'B', note: 'いま' });
  const again = editedByAgent(product, { ...product, note: '別' }, '架空の係', 6);
  const start = edit({ ...base, note: 'まえのひみつ' }, { note: 'いま' });
  expect(JSON.stringify(start)).toContain('まえのひみつ');
  const { json, csv } = await exportedBy(
    exportProducts(
      personalOnly([
        { id: 'p', product: start },
        { id: 'q', product: again },
      ]),
      1,
      () => Promise.resolve(null),
    ),
  );
  expect(json + csv).not.toContain('まえのひみつ');
});
