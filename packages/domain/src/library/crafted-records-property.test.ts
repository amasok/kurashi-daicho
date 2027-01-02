// 共有の相手が書いた、形は合っているが値のおかしな記録で、一覧と詳細に使う計算が例外を投げないことを確かめる。
// 1 つでも投げると、ほかの記録も見えなくなる。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { namesDueToday, reminderDays } from '../reminder/index.ts';
import { interestOf } from './bond.ts';
import * as library from './index.ts';
import { mergeProducts, type ProductVersions, type Side } from './merge.ts';
import { parseProduct } from './product.ts';
import { craftedRecord, craftedVersions } from './record-property-support.ts';
import { date } from './test-support.ts';

const today = date('2026-12-30');
const now = Date.parse('2026-12-30T03:00:00Z');
type Product = library.Product;

/** 画面とサーバーが、記録を見せるために呼ぶもの */
const READERS: Readonly<Record<string, (product: Product) => unknown>> = {
  deadlines: (p) => [library.shownDeadlines(p, today), library.nearestDeadline(p, today)],
  notices: (p) => library.deadlinesOf(p).map((deadline) => library.noticeDaysOf(p, deadline)),
  reminders: (p) => [reminderDays([p], now), namesDueToday(p, now)],
  targets: (p) => [library.targetIdsOf(p), library.linkingKindsOf(p), library.isLinkedTo(p, 'x')],
  payments: (p) => [
    library.payingOf(p, today),
    library.totalsOf([p], today),
    library.totalsOf([p], today, 15_000),
    library.unknownPayments(p, today),
  ],
  paid: (p) =>
    p.payments?.map((each) => [
      library.paidEstimate(p, each, today),
      library.paidEstimate(p, each, today, 'usd'),
      library.amountChanges(p, each.id),
    ]),
  loans: (p) => p.payments?.map((each) => library.loanEstimate(p, each, today)),
  supplies: (p) => [
    library.supplyOutlook(p, today),
    library.supplySpending([p], today),
    library.priceRise(p, today),
    library.stockGap(p, today),
  ],
  care: (p) => [
    library.shownCare(p, today),
    library.careNotices(p, today),
    library.careSpending([p], today),
  ],
  car: (p) => [
    library.fuelIntervals(p, today),
    library.fuelPriceRise(p, today),
    library.fuelSpending([p], today),
    library.steadyReadings(p, today),
  ],
  prices: (p) => [
    library.quotesOf(p, today),
    library.latestQuote(p, today),
    library.assetPriceOf(p, today),
    library.quoteToCompare(p, today, today),
  ],
  received: (p) => p.dividendLog?.map((record) => library.paidByLot(p, record, 15_000)),
  assumed: (p) =>
    library.dividendsOf(p).map((plan) => library.plannedByLot(p, plan, today, 15_000)),
  benefitMonths: (p) =>
    library.benefitMonths(library.benefitYear(p, library.heldLots(p)), () => true),
  held: (p) => {
    const lots = library.heldLots(p);
    return lots.map((lot) => {
      const figures = library.lotFigures(p, lot, library.assetPriceOf(p, today), 15_000);
      return [
        library.averageSen(lot),
        library.tradeRows(p, lot.start),
        library.splitResults(p, lot.start),
        library.lotDividend(p, lot, figures, today, 15_000),
      ];
    });
  },
  onDay: (p) => {
    const historyOf = library.historiesIn(p);
    return library.heldLots(p).map((lot) =>
      [date('2020-02-29'), date('2025-12-31'), today].map((on) => {
        const then = library.lotOnDay(p, lot, on, historyOf);
        return [
          typeof then !== 'string' &&
            library.lotFigures(p, then, library.quoteOnDay(p, on)?.price, 15_000),
          library.tradedYen(p, lot.start, on, today, historyOf),
        ];
      }),
    );
  },
  rounds: (p) => [
    library.blocksOf(p, library.dueRounds(p, today)),
    library.pastDates(p, today),
    library.emptyRounds(p),
    p.lots?.map((lot) => [
      library.nextRound(p, lot, 'plan', today),
      library.nextRound(p, lot, 'reinvest', today),
      library.runningPlanOf(p, lot, today),
    ]),
  ],
  dividends: (p) => [
    library.comingDividends(p, today),
    library.yearlyDividend(p),
    library.benefitYear(p, library.heldLots(p)),
  ],
  bonds: (p) => [
    library.awaitsReturn(p, today),
    library.needsRate(p, now, today),
    interestOf(p.asset),
  ],
  stale: (p) => [library.staleItemsOf(p, now, today), library.needsQuotes(p, today)],
  warranties: (p) => [library.warrantyGroups(p), library.nearestWarranty(p, today)],
  splits: (p) => [
    library.comingSplits(p),
    p.stockSplits?.map((split) => library.lotsLeftOut(p, split)),
    library.writtenDueSplits(p, p, today),
    library.writtenDueSplits(p, p, date('2999-12-31')),
  ],
  others: (p) => [
    library.searchKeys(p),
    library.linksOf(p),
    library.manualToFetch(p),
    library.sitePictureToFetch(p),
    library.enteredItems(p),
    library.settled(p),
    library.formatOf(p),
    library.fittedRecord(p),
  ],
};

it.each(Object.keys(READERS))('%s は、おかしな値の記録で例外を投げず、固まらない', async (name) => {
  await fc.assert(
    fc.property(craftedRecord(), (product) => {
      const startedAt = Date.now();
      READERS[name]?.(product);
      expect(Date.now() - startedAt).toBeLessThan(1000);
    }),
  );
});

const choicesFor = (versions: ProductVersions, side: Side) => {
  const result = mergeProducts(versions);
  return result.status === 'conflicted'
    ? Object.fromEntries(result.conflicts.map(({ key }) => [key, side]))
    : {};
};

it('おかしな値の記録をまとめても、例外を投げず、選べば決まり、読める記録になる', async () => {
  await fc.assert(
    fc.property(
      craftedVersions(),
      fc.constantFrom<Side>('mine', 'theirs'),
      fc.boolean(),
      (versions, side, isKnown) => {
        const all = { ...versions, base: isKnown ? versions.base : null };
        const result = mergeProducts(all, choicesFor(all, side));
        expect(result.status).not.toBe('conflicted');
        if (result.status !== 'merged') return;
        expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
      },
    ),
  );
});

it('おかしな値の記録でも、2 台のどちらでまとめるかで、聞くかどうかが変わらない', async () => {
  await fc.assert(
    fc.property(craftedVersions(), ({ base, mine, theirs }) => {
      const result = mergeProducts({ base, mine, theirs });
      const reverse = mergeProducts({ base, mine: theirs, theirs: mine });
      expect(reverse.status).toBe(result.status);
    }),
  );
});
