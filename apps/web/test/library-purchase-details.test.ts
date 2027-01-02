// 購入先・注文番号と、保証の対象になるもの・連絡先。店・番号・URL は架空のもの
import {
  addedByAgent,
  editedByAgent,
  nameWarranty,
  type Product,
  withNotice,
} from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { contactHref, isUncheckedWarranty } from '../src/contexts/library/application/contact.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  applyInput,
  blankWarranty,
  firstMistake,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import { sideText } from '../src/contexts/library/ui/messages.ts';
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

const TERMS = { covers: '部品と出張費', contact: '0120-000-000' };
const WARRANTY = { ...blankWarranty('maker'), term: 12, ...TERMS };
const made = (part: object = {}): Product => {
  const product = applyInput(null, input({ warranties: [WARRANTY], ...part }), 5);
  if (!product) throw new Error('保存できない');
  return product;
};
const without = <T extends object>(value: T, ...names: (keyof T)[]): T =>
  Object.fromEntries(
    Object.entries(value).filter(([name]) => !names.some((each) => each === name)),
  ) as T;
/** 新しい保証を 1 つ持つ製品を、端末に入れる */
async function opened() {
  const hanako = await newAccount('hanako');
  const library = await new FakeDevice(new FakeLibraryServer(), ['hanako']).open(hanako);
  await library.edit().save(input({ warranties: [WARRANTY] }));
  await flush(library);
  const warranty = () => {
    const [found] = only(library).product.warranties;
    if (!found) throw new Error('保証がない');
    return found;
  };
  return { library, id: only(library).id, warranty };
}

describe('入力', () => {
  it('購入先と注文番号を入れ、空にすればなくす。ほかを直しても残る', () => {
    const product = made({ shop: ' ほしぞら電器 ', orderNumber: 'AB-7' });
    expect(product).toMatchObject({ shop: 'ほしぞら電器', orderNumber: 'AB-7' });
    const renamed = applyInput(product, { ...toInput(product), name: '別の名前' }, 6);
    expect(renamed).toMatchObject({ shop: 'ほしぞら電器', orderNumber: 'AB-7' });
    const cleared = applyInput(product, { ...toInput(product), shop: '', orderNumber: ' ' }, 6);
    expect(cleared).not.toHaveProperty('shop');
    expect(cleared).not.toHaveProperty('orderNumber');
  });

  it('製品と車のほかには、渡されても入れない', () => {
    const given = { kind: 'home' as const, warranties: [], shop: '店', orderNumber: '1' };
    const home = applyInput(null, input(given), 5);
    expect(home).not.toBeNull();
    expect(home).not.toHaveProperty('shop');
    expect(home).not.toHaveProperty('orderNumber');
  });

  it('保証の対象と連絡先を入れ、空にすればなくす。ほかを直しても残る', () => {
    const product = made();
    expect(product.warranties).toMatchObject([TERMS]);
    const before = toInput(product);
    expect(applyInput(product, { ...before, name: '別の名前' }, 6)?.warranties).toMatchObject([
      TERMS,
    ]);
    const warranties = before.warranties.map((each) => ({ ...each, covers: ' ', contact: '' }));
    expect(applyInput(product, { ...before, warranties }, 6)?.warranties).toEqual([
      { id: WARRANTY.id, type: 'maker', months: 12 },
    ]);
  });

  it.each(['covers', 'contact'] as const)(
    '%s だけを入れて長さを忘れたら、黙って捨てない',
    (name) => {
      const forgotten = input({ warranties: [{ ...blankWarranty('maker'), [name]: '窓口' }] });
      expect(firstMistake(forgotten)).toMatchObject({ item: 'term' });
      expect(applyInput(null, forgotten, 5)).toBeNull();
    },
  );
});

describe('名前だけを直す', () => {
  it('対象と連絡先を渡さなければ残し、undefined ならなくす', async () => {
    const { library, id, warranty } = await opened();
    const rename = (names: object) =>
      library.entries.nameWarranties(id, [{ seen: warranty(), names }]);
    expect(await rename({ name: 'パネル' })).toBeNull();
    expect(warranty()).toMatchObject({ name: 'パネル', ...TERMS });
    expect(await rename({ name: 'パネル', covers: undefined, contact: '窓口' })).toBeNull();
    expect(warranty()).toMatchObject({ name: 'パネル', contact: '窓口' });
    expect(warranty()).not.toHaveProperty('covers');
  });
});

describe('連絡先の行き先', () => {
  it.each([
    ['0120-000-000', 'tel:0120000000'],
    ['03-0000-0000', 'tel:0300000000'],
    ['09000000000', 'tel:09000000000'],
    [' 0800-000-0000 ', 'tel:08000000000'],
    ['https://example.com/help?a=1', 'https://example.com/help?a=1'],
    ['https://example.com', 'https://example.com/'],
  ])('%s は押せる', (text, href) => {
    expect(contactHref(text)).toBe(href);
  });

  it.each([
    ...['', 'お客様窓口', '110', '#7119', '*31#0300000000', '0300000000;ext=1', '0300000000,1'],
    ...['電話 03-0000-0000', '03-0000-0000 平日のみ', '０３-0000-0000', '0-3-0-0-0-0-0-0-0-0'],
    ...['010-1-555-0100', '0100000000', '00100000000', '+1-555-0100', '12345678901'],
    ...['tel:0300000000', 'javascript:alert(1)', 'data:text/html,a', 'http://example.com/'],
    ...['//example.com/', 'mailto:a@example.com', 'sms:0300000000', 'intent://example.com/'],
    ...['https://user@example.com/', 'https://example.com@evil.example/', 'https://exаmple.com/'],
    ...[
      'https://example.com/ 窓口',
      'https://example.com\\@evil.example/',
      'https://例え.example/',
    ],
    ...['https://%65xample.com/', 'https://example.com/a/../b', 'https://example.com/\u202e'],
    '0300000000\n0300000001',
  ])('%j は文字のまま', (text) => {
    expect(contactHref(text)).toBeUndefined();
  });

  const shown = (text: string, unchecked: boolean) =>
    renderToStaticMarkup(createElement(ContactText, { text, unchecked }));

  it.each(['0120-000-000', 'https://example.com/help'])(
    '%s は、確かめるまで押せない',
    (contact) => {
      expect(shown(contact, false)).toContain('<a href=');
      const unchecked = shown(contact, true);
      expect(unchecked).not.toContain('<a');
      expect(unchecked).toContain(contact);
    },
  );

  it('エージェントが入れた保証は、人が確かめるまで「確かめていない」とみなす', () => {
    const product = made();
    expect(isUncheckedWarranty(product, WARRANTY.id)).toBe(false);
    const added = addedByAgent(product, '架空のエージェント', 9);
    expect(isUncheckedWarranty(added, WARRANTY.id)).toBe(true);
    // 連絡先の出ていない画面で直しても、確かめたことにしない
    const renamed = nameWarranty(added, WARRANTY.id, { name: 'パネル' }, 10);
    expect(isUncheckedWarranty(renamed, WARRANTY.id)).toBe(true);
    const muted = withNotice(added, { item: 'warranty', id: WARRANTY.id }, [], 10);
    expect(isUncheckedWarranty(muted, WARRANTY.id)).toBe(true);
    const edited = nameWarranty(added, WARRANTY.id, { name: 'パネル', ...TERMS }, 10);
    expect(isUncheckedWarranty(edited, WARRANTY.id)).toBe(false);
    const plain = made({ warranties: [{ ...WARRANTY, covers: '', contact: '' }] });
    const named = nameWarranty(addedByAgent(plain, '架空', 9), WARRANTY.id, { name: '本体' }, 10);
    expect(isUncheckedWarranty(named, WARRANTY.id)).toBe(false);
    const saved = applyInput(added, toInput(added), 10);
    expect(saved && isUncheckedWarranty(saved, WARRANTY.id)).toBe(false);
  });
});

describe('出す所', () => {
  const [warranty] = made().warranties;
  if (!warranty) throw new Error('保証がない');
  const LINES = ['対象になるもの：部品と出張費', '連絡先：0120-000-000'];

  it('重なりに出す', () => {
    const theirs = without(warranty, 'contact');
    const conflict = { item: 'warranty', key: `warranty:${warranty.id}`, mine: warranty, theirs };
    const text = (side: 'mine' | 'theirs') => sideText(conflict as never, side);
    for (const line of LINES) expect(text('mine')).toContain(line);
    expect(text('theirs')).not.toContain('連絡先');
  });

  it('エージェントが足した保証と、購入先・注文番号に出す', () => {
    const after = made({ shop: 'ほしぞら電器', orderNumber: 'AB-7' });
    const before = { ...without(after, 'shop', 'orderNumber'), warranties: [] };
    const text = JSON.stringify(changedRows(editedByAgent(before, after, '架空', 9), false));
    for (const part of [...LINES, '購入先', 'ほしぞら電器', '注文番号', 'AB-7']) {
      expect(text).toContain(part);
    }
  });

  it('書き出す表の、保証の欄に出す', async () => {
    const items = [{ id: WARRANTY.id, product: made() }];
    const vaults = [{ name: '自分', kind: 'personal' as const, items }];
    const { csv } = await exportedBy(exportProducts(vaults, 1, () => Promise.resolve(null)));
    for (const line of LINES) expect(csv).toContain(line);
  });
});
