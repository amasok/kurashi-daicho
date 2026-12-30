// 契約にある引数を、道具の処理が 1 つ残らず受け取っていること。違えば、型の確かめ (typecheck) が失敗する。
// 受け取った後に使い忘れることは、処理の側の `allRead` が、同じように型で見つける
import type * as contract from '@torisetsu/contract/mcp';
import { describe, expectTypeOf, it } from 'vitest';
import type * as z from 'zod';
import type { addProduct } from '../src/contexts/agent/application/add-product.ts';
import type {
  listStaleAssets,
  updateAssets,
} from '../src/contexts/agent/application/asset-updates.ts';
import type {
  deleteProduct,
  updateProduct,
} from '../src/contexts/agent/application/edit-product.ts';
import type { updatePrices } from '../src/contexts/agent/application/price-updates.ts';
import type { findProducts, getProduct } from '../src/contexts/agent/application/products.ts';
import type { recordCare } from '../src/contexts/agent/application/record-care.ts';
import type { recordFuel } from '../src/contexts/agent/application/record-fuel.ts';
import type { recordPurchase } from '../src/contexts/agent/application/record-purchase.ts';
import type { recordStockSplit } from '../src/contexts/agent/application/record-stock-split.ts';
import type { recordStock } from '../src/contexts/agent/application/record-stock.ts';
import type { recordTrade } from '../src/contexts/agent/application/record-trade.ts';
import type {
  addReminder,
  completeReminder,
  findReminders,
  updateReminder,
} from '../src/contexts/agent/application/reminders.ts';
import type { setFundPlan } from '../src/contexts/agent/application/set-fund-plan.ts';

type Contract = typeof contract;
/** 道具の引数の形。`…ArgumentsSchema` という名前にそろえてある */
type Schemas = Extract<keyof Contract, `${string}ArgumentsSchema`>;
/** 道具の処理が受け取るもの。`session` と `token` の後にある */
type Input<Tool extends (...args: never[]) => unknown> = Parameters<Tool>[3];

/** 契約の形ごとの、処理が受け取るもの。道具を足して、ここに書き忘れても、型エラーになる */
interface Received {
  readonly addPersonArgumentsSchema: Input<typeof addProduct>;
  readonly addProductArgumentsSchema: Input<typeof addProduct>;
  readonly addReminderArgumentsSchema: Input<typeof addReminder>;
  readonly completeReminderArgumentsSchema: Parameters<typeof completeReminder>[2];
  readonly deleteProductArgumentsSchema: Input<typeof deleteProduct>;
  readonly findPeopleArgumentsSchema: Input<typeof findProducts>;
  readonly findProductsArgumentsSchema: Input<typeof findProducts>;
  readonly findRemindersArgumentsSchema: Input<typeof findReminders>;
  readonly getProductArgumentsSchema: { readonly id: Input<typeof getProduct> };
  readonly listStaleAssetsArgumentsSchema: { readonly cursor: Input<typeof listStaleAssets> };
  readonly listVaultsArgumentsSchema: object;
  readonly recordCareArgumentsSchema: Input<typeof recordCare>;
  readonly recordFuelArgumentsSchema: Input<typeof recordFuel>;
  readonly recordPurchaseArgumentsSchema: Input<typeof recordPurchase>;
  readonly recordStockArgumentsSchema: Input<typeof recordStock>;
  readonly recordStockSplitArgumentsSchema: Input<typeof recordStockSplit>;
  readonly recordTradeArgumentsSchema: Input<typeof recordTrade>;
  readonly setFundPlanArgumentsSchema: Input<typeof setFundPlan>;
  readonly updateAssetsArgumentsSchema: { readonly updates: Input<typeof updateAssets> };
  readonly updatePricesArgumentsSchema: { readonly prices: Input<typeof updatePrices> };
  readonly updateProductArgumentsSchema: Input<typeof updateProduct>;
  readonly updateReminderArgumentsSchema: Input<typeof updateReminder>;
}

/** `lots.cost` のような、入れ子も含めた名前 */
type Names<T> = T extends string | number | boolean
  ? never
  : T extends readonly (infer Item)[]
    ? Names<Item>
    : string extends keyof T
      ? never // 引数がないときの形
      : T extends object
        ? { [Key in keyof T & string]-?: Key | `${Key}.${Names<T[Key]>}` }[keyof T & string]
        : never;

/** 契約にあるのに、処理が受け取らない名前 */
type Unread<Given, Taken> = Exclude<Names<Given>, Names<Taken>>;

type UnreadOf = {
  [Name in Schemas]: Unread<z.output<Contract[Name]>, Received[Name]>;
}[Schemas];

describe('契約にある引数の名前は', () => {
  it('処理が受け取る形に、すべてある', () => {
    expectTypeOf<UnreadOf>().toEqualTypeOf<never>();
    expectTypeOf<keyof Received>().toEqualTypeOf<Schemas>();
  });

  it('入れ子の中や、並びの中で足りなくても、見つかる', () => {
    interface Given {
      readonly name: string;
      readonly lots?: readonly { readonly cost?: number | null; readonly shop?: string }[];
      readonly renew?: { readonly on: string } | undefined;
    }
    interface Taken {
      readonly lots?: readonly { readonly shop?: string }[];
      readonly renew?: object | undefined;
    }
    expectTypeOf<Unread<Given, Taken>>().toEqualTypeOf<'name' | 'lots.cost' | 'renew.on'>();
  });
});
