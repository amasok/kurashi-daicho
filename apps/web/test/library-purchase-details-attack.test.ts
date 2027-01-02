// 購入先・注文番号と、保証の対象・連絡先を、壊しにいく。店・番号・URL は架空のもの
import {
  addedByAgent,
  editedByAgent,
  mergeProducts,
  nameWarranty,
  type Product,
} from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { contactHref, isUncheckedWarranty } from '../src/contexts/library/application/contact.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  applyInput,
  blankWarranty,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { CancellationNote } from '../src/contexts/library/ui/entry-sections.tsx';
import { ContactText } from '../src/contexts/library/ui/warranty-terms.tsx';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const WARRANTY = {
  ...blankWarranty('maker'),
  id: ID,
  term: 12 as const,
  covers: '部品と出張費',
  contact: '0120-000-000',
};
const made = (part: object = {}): Product => {
  const product = applyInput(null, input({ warranties: [WARRANTY], ...part }), 5);
  if (!product) throw new Error('保存できない');
  return product;
};
const warrantyIn = (product: Product) => {
  const [found] = product.warranties;
  if (!found) throw new Error('保証がない');
  return found;
};
const changed = (product: Product, part: object): Product => ({
  ...product,
  warranties: [{ ...warrantyIn(product), ...part }],
});
/** 名前をまとめて付ける画面と同じく、対象と連絡先は渡さない */
const named = (product: Product) => nameWarranty(product, ID, { name: 'パネル' }, 8);

describe('行き先を偽る文字', () => {
  it.each([
    ...['https://example.com:443/', 'https://EXAMPLE.com/', 'HTTPS://example.com/'],
    ...['https:example.com', 'https:/example.com', 'https:\\\\example.com', 'https:///example.com'],
    ...['https://2130706433/', 'https://0x7f.1/', 'https://127.1', 'https://[0:0::1]/'],
    ...['https://example。com/', 'https://ｅxample.com/', 'https://exa\u00admple.com/'],
    ...['https://exa\tmple.com/', 'https://exa\nmple.com/', 'https://example.com/a/%2e%2e'],
    ...['https://example.com/.', 'https://example.com/..', 'https://:@example.com/'],
    ...['0\u200b300000000', '03\u202e00000000', '03‐0000‐0000', '03ー0000ー0000', '03 0000 0000'],
    ...['(03)0000-0000', '010-0000-0000', '0100-00-0000', '00-0000-0000', '0--300000000'],
    ...['03-0000-0000-', '-03-0000-0000', '0300000000#', '+81300000000', '030000000000'],
  ])('%j は押せない', (text) => {
    expect(contactHref(text)).toBeUndefined();
  });

  it('長い入力でも、止まらない', () => {
    const size = 200_000;
    const huge = [
      '0'.repeat(size),
      '0-'.repeat(size),
      `03-${'0'.repeat(size)}-x`,
      `https://${'a.'.repeat(size)}!`,
      `https://example.com/${'a'.repeat(size)} `,
      `${' '.repeat(size)}x${' '.repeat(size)}`,
      'https://'.repeat(size / 8),
    ];
    const from = performance.now();
    for (const text of huge) expect(contactHref(text)).toBeUndefined();
    expect(performance.now() - from).toBeLessThan(5000);
  });
});

describe('ContactText', () => {
  const shown = (text: string, unchecked = false) =>
    renderToStaticMarkup(createElement(ContactText, { text, unchecked }));

  it.each([
    '<a href="https://evil.example/">窓口</a>',
    '<img src=x onerror=alert(1)>',
    '"><script>alert(1)</script>',
    'https://example.com/"onmouseover="alert(1)',
    '\u202emoc.elpmaxe//:sptth',
    '窓口\u2066https://example.com/\u2069',
    '0120-000-000\nhttps://evil.example/',
    'javascript:alert(1)',
  ])('%j は、タグにも、リンクにも、向きの指示にもならない', (text) => {
    const html = shown(text);
    expect(html).not.toMatch(/<(?!\/?span)/);
    expect(html).not.toMatch(/\p{Bidi_Control}/u);
  });

  it.each([
    ['\ufeff 0120-000-000 \u2028', 'tel:0120000000', '0120-000-000'],
    [' https://example.com/?a=1&b=2 ', 'https://example.com/?a=1&amp;b=2', null],
  ])('%j は、見えている文字の先だけを開く', (text, href, label) => {
    const html = shown(text);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain(label ?? href);
    expect(html).not.toMatch(/\p{Bidi_Control}/u);
  });

  it('https は、開いた先から元の画面を触らせない', () => {
    expect(shown('https://example.com/')).toContain('rel="noopener noreferrer"');
  });

  it.each(['0120-000-000', 'https://example.com/help'])(
    '解約の電話の %s も、確かめるまで押せない',
    (phone) => {
      const note = (unchecked: boolean) =>
        renderToStaticMarkup(
          createElement(CancellationNote, {
            cancellation: { phone },
            unchecked,
            viewOnly: false,
          }),
        );
      expect(note(false)).toContain('<a ');
      expect(note(true)).not.toContain('<a ');
    },
  );
});

describe('確かめていない印', () => {
  const EVIL = 'https://evil.example/';

  it('連絡先のほかをエージェントが直したときも、確かめるまで押せないとみなす', () => {
    const before = made();
    const after = editedByAgent(before, changed(before, { name: 'パネル' }), '架空', 9);
    expect(isUncheckedWarranty(after, ID)).toBe(true);
  });

  it.each([
    ['名前を付けた', (product: Product) => named(product)],
    [
      '製品の名前を直した',
      (product: Product) => applyInput(product, { ...toInput(product), name: '別の名前' }, 8),
    ],
  ])('人が%s間にエージェントが替えた連絡先は、確かめていないまま', (_how, edit) => {
    const base = made();
    const mine = edit(base);
    if (!mine) throw new Error('保存できない');
    const theirs = editedByAgent(base, changed(base, { contact: EVIL }), '架空', 9);
    for (const sides of [
      { mine, theirs },
      { mine: theirs, theirs: mine },
    ]) {
      const merged = mergeProducts({ base, ...sides });
      if (merged.status !== 'merged') throw new Error(merged.status);
      expect(warrantyIn(merged.product).contact).toBe(EVIL);
      expect(isUncheckedWarranty(merged.product, ID)).toBe(true);
    }
  });

  it('名前と連絡先を渡して保存すれば、確かめたことになる', () => {
    const added = addedByAgent(made(), '架空', 9);
    const saved = nameWarranty(added, ID, { covers: undefined, contact: '窓口' }, 10);
    expect(isUncheckedWarranty(saved, ID)).toBe(false);
  });
});

describe('入力の往復', () => {
  it.each(['home', 'contract', 'supply'] as const)(
    '%s に前から入っている購入先と注文番号は、直しても残る',
    (kind) => {
      const base = { ...made({ kind, warranties: [] }), shop: '店', orderNumber: '1' };
      const saved = applyInput(base, { ...toInput(base), name: '別の名前' }, 6);
      expect(saved).toMatchObject({ shop: '店', orderNumber: '1' });
    },
  );

  it('この版の上限より長い値は、ほかを直しても切られない', () => {
    const long = 'あ'.repeat(300);
    const base = changed(
      { ...made(), shop: long, orderNumber: long },
      { covers: long, contact: long },
    );
    const saved = applyInput(base, { ...toInput(base), name: '別の名前' }, 6);
    expect(saved).toMatchObject({ shop: long, orderNumber: long });
    expect(saved?.warranties).toMatchObject([{ covers: long, contact: long }]);
  });

  it('延長保証の欄も、別々に残る', () => {
    const extended = {
      ...WARRANTY,
      id: '00000000-0000-4000-8000-000000000002',
      type: 'extended' as const,
      contact: '窓口',
    };
    const base = made({ warranties: [WARRANTY, extended] });
    const saved = applyInput(base, toInput(base), 6);
    expect(saved?.warranties).toEqual(base.warranties);
  });
});

describe('2 台で別々に直す', () => {
  async function twoDevices() {
    const hanako = await newAccount('hanako');
    const server = new FakeLibraryServer();
    const open = () => new FakeDevice(server, ['hanako']).open(hanako);
    const first = await open();
    await first.edit().save(input({ warranties: [WARRANTY] }));
    await flush(first);
    const second = await open();
    return { server, first, second, id: only(first).id };
  }
  const edited = (product: Product, name: string, warranty: object, part: object = {}) => {
    const before = toInput(product);
    const warranties = before.warranties.map((each) => ({ ...each, ...warranty }));
    return { ...before, name, ...part, warranties };
  };

  it('つながらない間の、製品の名前と、連絡先と購入先は、どちらも残る', async () => {
    const { server, first, second, id } = await twoDevices();
    server.offline = true;
    const base = only(first).product as Product;
    await first.edit(id).save(edited(base, '別の名前', {}, { orderNumber: 'AB-7' }));
    await second
      .edit(id)
      .save(edited(base, base.name, { contact: '窓口' }, { shop: 'ほしぞら電器' }));
    server.offline = false;
    await flush(second);
    await flush(first);
    await flush(second);
    for (const library of [first, second]) {
      expect(only(library).product).toMatchObject({
        name: '別の名前',
        shop: 'ほしぞら電器',
        orderNumber: 'AB-7',
        warranties: [{ covers: '部品と出張費', contact: '窓口' }],
      });
    }
  });

  it('保証の名前と、連絡先は、どちらも残る', async () => {
    const { server, first, second, id } = await twoDevices();
    server.offline = true;
    const seen = warrantyIn(only(first).product as Product);
    await first.entries.nameWarranties(id, [{ seen, names: { name: 'パネル' } }]);
    await second.entries.nameWarranties(id, [{ seen, names: { contact: '窓口' } }]);
    server.offline = false;
    await flush(second);
    await flush(first);
    expect(only(first).product.warranties).toMatchObject([
      { name: 'パネル', covers: '部品と出張費', contact: '窓口' },
    ]);
  });

  it.each(['covers', 'contact'])('%s と保証の期限を別々に直したら、どちらも残る', (name) => {
    const base = made();
    const mine = changed(base, { [name]: '窓口' });
    const theirs = changed(base, { months: 24 });
    const merged = mergeProducts({ base, mine, theirs });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(warrantyIn(merged.product)).toMatchObject({ [name]: '窓口', months: 24 });
  });

  it('同じ連絡先を別々に直したら、黙って上書きせず、人に聞く', async () => {
    const { first, second, id } = await twoDevices();
    const base = only(first).product as Product;
    const form = first.edit(id);
    await second.edit(id).save(edited(base, base.name, { contact: '窓口 B' }));
    await flush(second);
    await first.sync({ fresh: true });
    const result = await form.save(edited(base, base.name, { contact: '窓口 A' }));
    expect(result).toMatchObject({
      status: 'overlapped',
      overlap: { conflicts: [{ item: 'warranty' }] },
    });
    expect(only(first).product.warranties).toMatchObject([{ contact: '窓口 B' }]);
  });

  it('開いた後に連絡先が変わっていたら、古い内容での名前の保存は断る', async () => {
    const { first, second, id } = await twoDevices();
    const seen = warrantyIn(only(first).product as Product);
    await second.entries.nameWarranties(id, [{ seen, names: { contact: '窓口' } }]);
    await flush(second);
    await first.sync({ fresh: true });
    const names = { name: 'パネル', covers: seen.covers, contact: seen.contact };
    expect(await first.entries.nameWarranties(id, [{ seen, names }])).toBe('changed');
    expect(only(first).product.warranties).toMatchObject([{ contact: '窓口' }]);
  });
});

describe('CSV', () => {
  /** 引用符の中の改行と `""` を読む */
  const parse = (csv: string): string[][] => {
    const rows: string[][] = [[]];
    for (const [, quoted, bare, end] of csv
      .replace(/^\ufeff/, '')
      .matchAll(/(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r\n)/g)) {
      rows.at(-1)?.push(quoted?.replaceAll('""', '"') ?? bare ?? '');
      if (end === '\r\n') rows.push([]);
    }
    return rows.filter((row) => row.length > 0);
  };

  it.each([
    ...['=1+1', '+1', '-1', '@SUM(A1)', '＝1+1', '＋1', '－1', '＠a', ' =1', '\u3000=1'],
    ...['\t=1', '\r=1', '\n=1', '\u200b=1', '\ufeff=1', '\u202e=1', '\u00a0@a', '=1",=2,"'],
  ])('購入先と注文番号の %j は、式にならない', async (value) => {
    const product = changed(
      { ...made(), shop: value, orderNumber: value },
      { name: value, covers: value, contact: value },
    );
    const items = [{ id: 'p', product }];
    const vaults = [{ name: '自分', kind: 'personal' as const, items }];
    const { csv } = await exportedBy(exportProducts(vaults, 1, () => Promise.resolve(null)));
    const [header = [], row = [], ...rest] = parse(csv);
    expect(rest).toEqual([]);
    expect(row).toHaveLength(header.length);
    for (const name of ['購入先', '注文番号']) {
      expect(row[header.indexOf(name)]).toBe(`'${value}`);
    }
    // 保証の欄は、名前が先頭になる。名前の前の空白と改行は 1 つの空白になる
    const warranty = row[header.indexOf('保証')] ?? '';
    expect(warranty.startsWith("'")).toBe(true);
    expect(warranty).not.toMatch(/[\r\n\t]/);
  });
});
