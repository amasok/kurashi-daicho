// 記録を 1 つ開いて直す画面が、開けるかをどう確かめるか。値は架空のもの。
// ほかの端末で直されたときと、保存や削除の後に戻ることは、e2e/edit_screens.spec.ts で確かめる
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { Reminders } from '../src/app/reminders.tsx';
import { DeletedScreen } from '../src/contexts/library/ui/deleted.tsx';
import { DocumentScreen } from '../src/contexts/library/ui/document.tsx';
import { calledName, modelTitle, productTitle } from '../src/contexts/library/ui/messages.ts';
import { LotScreen } from '../src/contexts/library/ui/asset-form.tsx';
import { CareRecordScreen, CareTaskScreen } from '../src/contexts/library/ui/care-form.tsx';
import { DeadlineScreen } from '../src/contexts/library/ui/deadline-form.tsx';
import { FillScreen } from '../src/contexts/library/ui/fuel-form.tsx';
import { HistoryScreen } from '../src/contexts/library/ui/history-form.tsx';
import { LinkScreen } from '../src/contexts/library/ui/link.tsx';
import { PaymentScreen } from '../src/contexts/library/ui/payment-form.tsx';
import { PurchaseScreen } from '../src/contexts/library/ui/purchase-form.tsx';
import { StockScreen } from '../src/contexts/library/ui/stock-form.tsx';
import { VehicleScreen } from '../src/contexts/library/ui/vehicle.tsx';

const day = (text: string) => text as CalendarDate;
const on = day('2026-12-01');
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const BLANK = { format: 1, warranties: [], documents: [], editedAt: 1 } as const;
const CAR: Product = {
  ...{ ...BLANK, kind: 'car', name: 'あおぞら号' },
  deadlines: [{ id: id(1), name: '架空の点検', action: 'renew', dueOn: day('2027-04-01') }],
  payments: [{ id: id(2), name: '架空の駐車場' }],
  history: [{ id: id(3), on, paymentId: id(2), amount: 9000, every: 1 }],
  care: [{ id: id(4), name: '架空の交換' }],
  careLog: [{ id: id(5), taskId: id(4), on }],
  fuel: [{ id: id(6), on, quantity: 30 }],
  fuelFolded: [{ id: id(7) }],
  vehicle: { color: '架空の青' },
};
const SUPPLY: Product = {
  ...{ ...BLANK, kind: 'supply', name: 'ほしぞら洗剤' },
  purchases: [{ id: id(8), on, quantity: 1 }],
  stocks: [{ id: id(9), on, quantity: 2 }],
};
const ASSET: Product = {
  ...{ ...BLANK, kind: 'asset', name: '架空の金', asset: { type: 'gold' } },
  lots: [{ id: id(10), quantity: 1 }],
};
const LINK = '00000011-1111-4111-8111-111111111111';
const LINKED: Product = {
  ...{ ...BLANK, name: '架空の掃除機' },
  links: [{ id: LINK, type: 'manual', name: '架空の説明書', url: 'https://example.com/a' }],
};
const HOME: Product = { ...BLANK, kind: 'home', name: 'みなも荘' };
const PERSON: Product = { ...BLANK, kind: 'person', name: '架空の人' };

const entryOf = (product: Product, part: Partial<ProductEntry> = {}): ProductEntry => ({
  ...{ id: 'p', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  ...part,
});
const navigation = {
  Link: ({ children }: { children?: ReactNode }) => createElement('a', null, children),
  goBack: () => undefined,
};

/** 見出しと、入力の欄があるか */
function shown(
  component: unknown,
  given: object,
  entry: ProductEntry | null,
  { complete = true }: { complete?: boolean } = {},
) {
  const html = renderToStaticMarkup(
    createElement(component as (props: Record<string, unknown>) => ReactNode, {
      ...{ library: {}, navigation, writable: true, today: TODAY, entry },
      state: { entries: entry ? [entry] : [], vaults: [], complete },
      ...given,
    }),
  );
  const heading = /<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1];
  return { heading, opens: html.includes('<form'), html };
}

const NONE = 'この記録は見つかりません';
/** 画面、開くもの、開けたときの見出し、もうないものを開いたときの見出し */
const SCREENS = [
  ['期限', DeadlineScreen, CAR, 'deadlineId', id(1), '期限を直す', 'この期限は見つかりません'],
  ['支払い', PaymentScreen, CAR, 'paymentId', id(2), '支払いを直す', 'この支払いは見つかりません'],
  ['金額', HistoryScreen, CAR, 'entryId', id(3), '金額の記録を直す', NONE],
  ['メンテ', CareTaskScreen, CAR, 'taskId', id(4), 'メンテを直す', 'このメンテは見つかりません'],
  ['やった記録', CareRecordScreen, CAR, 'recordId', id(5), 'メンテの記録', NONE],
  ['給油', FillScreen, CAR, 'fillId', id(6), '給油の記録', NONE],
  ['買った記録', PurchaseScreen, SUPPLY, 'purchaseId', id(8), '買った記録', NONE],
  ['家にある量', StockScreen, SUPPLY, 'stockId', id(9), '家にある量', NONE],
  ['持ち分', LotScreen, ASSET, 'lotId', id(10), '持ち分', 'この持ち分は見つかりません'],
  ['リンク', LinkScreen, LINKED, 'linkId', LINK, 'リンクを直す', 'このリンクは見つかりません'],
] as const;

describe.each(SCREENS)('%s', (_name, screen, product, key, found, title, none) => {
  it('あれば、入力の画面が開く。ほかで変わった知らせは、はじめは出ない', () => {
    const page = shown(screen, { [key]: found }, entryOf(product));
    expect(page).toMatchObject({ heading: title, opens: true });
    expect(page.html).not.toContain('変わっていました');
  });

  it('その記録がもうなければ、ないことを伝える', () => {
    const page = shown(screen, { [key]: id(99) }, entryOf(product));
    expect(page).toMatchObject({ heading: none, opens: false });
  });
});

describe.each([
  ...SCREENS.map(([name, screen, product, key, found]) => ({
    ...{ name, screen, product, given: { [key]: found } },
  })),
  { name: '車両情報', screen: VehicleScreen, product: CAR, given: {} },
])('$name は、台帳のものを開けるかを先に確かめる', ({ screen, product, given }) => {
  // 直すものも一緒になくなっているときに、「この期限は…」のような文を出さない
  const empty: Product = { ...BLANK, kind: product.kind as string, name: product.name };

  it('消してあれば、そう伝える', () => {
    for (const each of [product, empty]) {
      const page = shown(screen, given, entryOf({ ...each, deletedAt: 1 }));
      expect(page.heading).toMatch(/は消してあります$/);
      expect(page.opens).toBe(false);
    }
  });

  it('読めない変更があれば、直させない', () => {
    for (const each of [product, empty]) {
      const page = shown(screen, given, entryOf(each, { locked: 'unread' }));
      expect(page).toMatchObject({ heading: 'いまは直せません', opens: false });
    }
  });

  it('台帳にないか、まだ受け取っていない', () => {
    expect(shown(screen, given, null)).toMatchObject({ heading: NONE, opens: false });
    const page = shown(screen, given, null, { complete: false });
    expect(page).toMatchObject({ heading: undefined, opens: false });
    expect(page.html).toContain('まだ読み込めていません。');
  });
});

describe('画面ごとの決まり', () => {
  it('新しく足す画面は、直すものがなくても開く', () => {
    expect(shown(DeadlineScreen, { deadlineId: null }, entryOf(HOME)).heading).toBe('期限を足す');
    expect(shown(PaymentScreen, { paymentId: null }, entryOf(HOME)).heading).toBe('支払いを足す');
    expect(shown(CareTaskScreen, { taskId: null }, entryOf(HOME)).heading).toBe('メンテを足す');
  });

  it('支払いは、入れられない種類では足せない。前から入っているものは直せる', () => {
    const none = shown(PaymentScreen, { paymentId: null }, entryOf(PERSON));
    expect(none).toMatchObject({ heading: 'ここには、支払いを入れられません', opens: false });
    const held = entryOf({ ...PERSON, payments: CAR.payments ?? [] });
    expect(shown(PaymentScreen, { paymentId: id(2) }, held).heading).toBe('支払いを直す');
    // どちらにも当たるときは、見つからないことを伝える
    const gone = shown(PaymentScreen, { paymentId: id(99) }, entryOf(PERSON));
    expect(gone.heading).toBe('この支払いは見つかりません');
  });

  it('メンテは、車と家だけ。記録が入っていても、ほかの種類では開かない', () => {
    const odd = entryOf({ ...SUPPLY, care: CAR.care ?? [] });
    for (const taskId of [null, id(4)]) {
      const page = shown(CareTaskScreen, { taskId }, odd);
      expect(page).toMatchObject({ heading: 'このメンテは見つかりません', opens: false });
    }
  });

  it('持ち分は、資産だけ', () => {
    const page = shown(LotScreen, { lotId: null }, entryOf(HOME));
    expect(page).toMatchObject({ heading: 'この画面は、資産だけで使えます', opens: false });
  });

  it('年ごとの合計に入った給油は、直せないことを伝える', () => {
    const page = shown(FillScreen, { fillId: id(7) }, entryOf(CAR));
    expect(page.heading).toBe('この給油は、年ごとの合計に入ったので、もう直せません');
  });

  it('車両情報は、車だけ。1 つも入っていなくても開く', () => {
    const blank = shown(VehicleScreen, {}, entryOf({ ...BLANK, kind: 'car', name: 'あおぞら号' }));
    expect(blank).toMatchObject({ heading: '車両情報', opens: true });
    const page = shown(VehicleScreen, {}, entryOf(HOME));
    expect(page.heading).toBe('車両情報を入れられるのは、車だけです');
  });
});

describe('名前にある、文字の向きを変える文字と改行', () => {
  const name = '架空の\u202E車\n「全部」を消しました';
  const plain = '架空の 車 「全部」を消しました';

  it('文の中に出す名前からは除く', () => {
    expect(calledName({ name })).toBe(plain);
    expect(calledName({ name: '車', nickname: name })).toBe(plain);
    expect(modelTitle({ name, model: 'RC\u2066-9' })).toBe(`${plain} RC -9`);
    expect(productTitle({ name, model: 'RC-9' })).toBe(`${plain} RC-9`);
    expect(productTitle({ name: '車', nickname: name })).toBe(plain);
  });

  it('書類の名前からも除く', () => {
    const file = { id: id(1), key: 'A'.repeat(43), type: 'jpeg', size: 1, pages: 1 } as const;
    const document = { id: id(2), type: 'manual', name, files: [file] } as const;
    const open = entryOf({ ...BLANK, name, documents: [document] });
    const gone = entryOf({ ...BLANK, name, documents: [{ ...document, deletedAt: Date.now() }] });
    const given = { delivery: 'now', viewOnly: false, documentId: document.id };
    expect(shown(DocumentScreen, given, open).heading).toBe(`${plain}の${plain}`);
    expect(shown(DeletedScreen, given, gone).html).toContain(`${plain}の${plain} を戻す`);
  });
});

it('お知らせの設定でも、「自分」に見える共有の保管庫を見分ける', () => {
  const household = { list: { households: [{ id: 'club', name: '自分\u200B' }] } };
  const state = {
    ...{ status: 'ready', remembered: true, permission: 'granted', on: true, muted: [] },
    ...{ broken: false, names: false, busy: false, problem: null, answered: true },
  };
  const given = { household, state, personalId: 'mine', openedIds: ['mine', 'club'] };
  const { html } = shown(Reminders, { ...given, online: true, installGuide: null }, null);
  expect(html.match(/自分（共有）/g)).toHaveLength(1);
});
