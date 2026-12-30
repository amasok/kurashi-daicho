// 2 台の端末が同時に直して送り、要求の届く順と失敗を入れ替えても、直したことが消えないことを確かめる。
// 順は `fc.scheduler()` が決め、落ちたら、いちばん短い順まで縮める。製品は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

/** 2 台が別々の項目を直すので、人に選んでもらうことはない */
const FIELDS = [
  ['name', 'maker'],
  ['model', 'nickname'],
] as const;

/** 暗号を通すので 1 回が重い (30 ミリ秒ほど)。ほかの性質の 8 分の 1 だけ試す */
const numRuns = Math.ceil((fc.readConfigureGlobal().numRuns ?? 100) / 8);

const step = fc.record({
  device: fc.nat({ max: 1 }),
  field: fc.nat({ max: 1 }),
  /** 直す前に起きること */
  fault: fc.constantFrom('none', 'none', 'lose put', 'fail put', 'fail list'),
  /** 送り終わるのを待たずに、次へ進むか */
  waits: fc.boolean(),
});

async function edit(library: Library, field: (typeof FIELDS)[number][number], value: string) {
  const editor = library.edit(only(library).id);
  if (!editor.start) throw new Error('直せない');
  const result = await editor.save({ ...toInput(editor.start), [field]: value });
  expect(result.status).toBe('saved');
}

it('要求の順と失敗を入れ替えても、2 台の直しが両方残り、同じ記録になる', async () => {
  const account = await newAccount('hanako');
  await fc.assert(
    fc.property(
      fc.scheduler(),
      fc.array(step, { minLength: 2, maxLength: 6 }),
      async (scheduler, steps) => {
        const server = new FakeLibraryServer();
        const devices = [0, 1].map(() => new FakeDevice(server, [account.accountId]));
        const [first, second] = devices as [FakeDevice, FakeDevice];
        const mine = await first.open(account);
        await mine.edit().save(input({ name: 'ほしぞら炊飯器' }));
        await flush(mine);
        const theirs = await second.open(account);
        const tabs = [mine, theirs] as const;
        // どの要求も、順番が決まるまで、サーバーに届かない
        server.before = (method) => scheduler.schedule(Promise.resolve(), method);
        const last = new Map<string, string>();
        const work = (async () => {
          for (const [index, { device, field, fault, waits }] of steps.entries()) {
            if (fault === 'lose put') server.lose('put');
            if (fault === 'fail put') server.fail('put');
            if (fault === 'fail list') server.fail('list');
            const library = tabs[device];
            const name = FIELDS[device]?.[field];
            if (!library || !name) continue;
            const value = `値${String(index)}`;
            await edit(library, name, value);
            last.set(name, value);
            if (waits) await library.flush();
          }
        })();
        await scheduler.waitFor(work);
        server.before = null;
        await scheduler.waitIdle();
        for (let round = 0; round < 3; round += 1) {
          for (const device of devices) await device.retry();
          for (const library of tabs) await flush(library);
        }
        for (const library of tabs) {
          expect(library.state().unsent).toBe(0);
          expect(only(library).product).toMatchObject(Object.fromEntries(last));
        }
        for (const library of tabs) library.close();
      },
    ),
    { numRuns },
  );
});
