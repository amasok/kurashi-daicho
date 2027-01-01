// 画面の表。道を作る関数と、道から読むことが、どの画面でも合う
import { describe, expect, it } from 'vitest';
import * as navigation from '../src/contexts/library/ui/navigation.ts';

const { isForm, routeOf } = navigation;
const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SHORT = '0123456789ab';
const DAY = '2026-12-30';

const RECORD: readonly (readonly [string, object, boolean])[] = [
  [navigation.productPath(ID), { screen: 'product' }, false],
  [navigation.editPath(ID), { screen: 'edit' }, true],
  [navigation.overlapPath(ID), { screen: 'overlap' }, true],
  [navigation.picturePath(ID), { screen: 'picture' }, true],
  [navigation.vehiclePath(ID), { screen: 'vehicle' }, true],
  [navigation.carLogPath(ID), { screen: 'car-log' }, false],
  [navigation.splitPath(ID), { screen: 'split' }, true],
  [navigation.bondRatePath(ID), { screen: 'rate' }, true],
  [navigation.profilePath(ID), { screen: 'profile' }, true],
  [navigation.newDocumentPath(ID), { screen: 'new-document' }, true],
  [navigation.newDocumentPath(ID, OTHER), { screen: 'new-document', warrantyId: OTHER }, true],
  [navigation.documentPath(ID, OTHER), { screen: 'document', documentId: OTHER }, false],
  [navigation.linkPath(ID, OTHER), { screen: 'link', linkId: OTHER }, true],
  [navigation.newTradePath(ID, SHORT), { screen: 'new-trade', lotId: SHORT }, true],
  [navigation.planPath(ID, SHORT), { screen: 'plan', lotId: SHORT }, true],
  [navigation.askedPath(ID, DAY), { screen: 'asked', on: DAY }, true],
  [navigation.historyPath(ID, OTHER), { screen: 'history', entryId: OTHER }, true],
  [navigation.purchasePath(ID, OTHER), { screen: 'purchase', entryId: OTHER }, true],
  [navigation.stockPath(ID, SHORT), { screen: 'stock', entryId: SHORT }, true],
  [navigation.careRecordPath(ID, SHORT), { screen: 'care-record', entryId: SHORT }, true],
  [navigation.fillPath(ID, SHORT), { screen: 'fill', entryId: SHORT }, true],
  [navigation.tradePath(ID, SHORT), { screen: 'trade', entryId: SHORT }, true],
  [navigation.deadlinePath(ID), { screen: 'deadline', entryId: null }, true],
  [navigation.deadlinePath(ID, OTHER), { screen: 'deadline', entryId: OTHER }, true],
  [navigation.paymentPath(ID), { screen: 'payment', entryId: null }, true],
  [navigation.carePath(ID), { screen: 'care', entryId: null }, true],
  [navigation.lotPath(ID), { screen: 'lot', entryId: null }, true],
  [navigation.quotePath(ID, DAY), { screen: 'quote', entryId: DAY }, true],
  [navigation.dividendPath(ID, 'plan'), { screen: 'dividend', entryId: 'plan' }, true],
  [navigation.benefitPath(ID), { screen: 'benefit', entryId: null }, true],
  [navigation.stockSplitPath(ID), { screen: 'stock-split', entryId: null }, true],
];

const OTHERS: readonly (readonly [string, object, boolean])[] = [
  ['/', { screen: 'deadlines' }, false],
  ['/list', { screen: 'list' }, false],
  ['/money', { screen: 'money' }, false],
  ['/money/update', { screen: 'stale-assets' }, false],
  ['/money/dividends', { screen: 'dividends' }, false],
  ['/money/yields', { screen: 'yields' }, false],
  ['/money/high-dividends', { screen: 'high-dividends' }, true],
  [navigation.PLANS_PATH, { screen: 'plans' }, false],
  [navigation.monthPath(), { screen: 'month' }, false],
  [navigation.monthPath('2027-02'), { screen: 'month', month: '2027-02' }, false],
  ['/settings/deleted', { screen: 'deleted' }, false],
  ['/settings/export', { screen: 'export' }, false],
  ['/unsent', { screen: 'unsent' }, false],
  ['/products/new', { screen: 'new' }, true],
  ['/products/new/asset', { screen: 'new', kind: 'asset' }, true],
];

describe('画面の道', () => {
  it.each(RECORD)('%s', (path, route, hasInput) => {
    expect(routeOf(path)).toEqual({ id: ID, ...route });
    expect(isForm(path)).toBe(hasInput);
  });

  it.each(OTHERS)('%s', (path, route, hasInput) => {
    expect(routeOf(path)).toEqual(route);
    expect(isForm(path)).toBe(hasInput);
  });

  it.each([
    '',
    '/settings',
    '/products/x',
    '/products/new/car',
    `/products/${ID}/`,
    `/products/${ID}/later`,
    `/products/${ID}/history/new`,
    `/products/${ID}/documents/new/x`,
    `/products/${ID}/lots/new/trade`,
    `/products/${ID}/trades/${SHORT}/plan`,
    `/x/products/${ID}`,
  ])('知らない道は読まない: %s', (path) => {
    expect(routeOf(path)).toBeNull();
    expect(isForm(path)).toBe(false);
  });
});
