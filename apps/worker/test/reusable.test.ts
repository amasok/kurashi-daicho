// 文を使い回す部品 (`src/shared/statements.ts`)。要求の値を覚えないことと、使い方を間違えたら止まること
import { env } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import {
  inPlace,
  MAX_SHAPES,
  reusable,
  send,
  sendTogether,
  type Shape,
} from '../src/shared/statements.ts';
import { accounts } from '../src/contexts/identity/infrastructure/schema.ts';
import { recordingD1 } from './support/recorded.ts';

interface Asked {
  asked: { id: string; now: number };
}

it('同じ形なら 1 度だけ組み立て、値は呼ぶたびに渡したものを使う', async () => {
  const build = vi.fn();
  const read = reusable<Asked, { isLate: boolean }>()((db, { asked }, { isLate }) => {
    build();
    return [
      db
        .select({
          id: sql<string>`${asked.id}`.as('id'),
          again: sql<string>`${asked.id}`.as('again'),
        })
        .from(sql`(SELECT 1)`)
        .where(isLate ? sql`${asked.now} > 5` : sql`${asked.now} <= 5`),
    ];
  });
  const rowsOf = async (isLate: boolean, id: string, now: number) =>
    (await send(env.DB, read({ isLate }, { asked: { id, now } })))[0];
  await expect(
    Promise.all([
      rowsOf(true, 'one', 9),
      rowsOf(true, 'two', 1),
      rowsOf(false, 'three', 1),
      rowsOf(true, 'four', 9),
    ]),
  ).resolves.toEqual([
    [{ id: 'one', again: 'one' }],
    [],
    [{ id: 'three', again: 'three' }],
    [{ id: 'four', again: 'four' }],
  ]);
  expect(build).toHaveBeenCalledTimes(2);
});

it('分けた文を 1 つの batch で流し、答えを分けて返す', async () => {
  const read = reusable<Asked, Shape>()((db, { asked }) => [
    db.select({ id: sql<string>`${asked.id}`.as('id') }).from(sql`(SELECT 1)`),
    db.select({ now: sql<number>`${asked.now}`.as('now') }).from(sql`(SELECT 1)`),
  ]);
  const batch = vi.spyOn(env.DB, 'batch');
  await expect(
    sendTogether(env.DB, [
      read({}, { asked: { id: 'one', now: 1 } }),
      read({}, { asked: { id: 'two', now: 2 } }),
    ]),
  ).resolves.toEqual([
    [[{ id: 'one' }], [{ now: 1 }]],
    [[{ id: 'two' }], [{ now: 2 }]],
  ]);
  expect(batch).toHaveBeenCalledOnce();
});

it('枠でない値が文に残っていたら、値を出さずに止まり、覚えもしない', () => {
  const leaked = 'someone-else';
  const values = { asked: { id: 'one', now: 1 } };
  const inText = reusable<Asked, Shape>()((db) => [
    db.select({ id: sql`${leaked}` }).from(sql`(SELECT 1)`),
  ]);
  const inColumn = reusable<Asked, Shape>()((db) => [
    db.select().from(accounts).where(eq(accounts.id, leaked)),
  ]);
  const inSet = reusable<Asked, Shape>()((db, { asked }) => [
    db.update(accounts).set({ detachedAt: null }).where(eq(accounts.id, asked.id)),
  ]);
  for (const build of [inText, inColumn, inSet, inText]) {
    expect(() => build({}, values)).toThrow(/^a value was left in a reusable statement$/);
  }
});

it('渡していない値を使うと、条件が抜けた文にせずに止まる', async () => {
  const read = reusable<Asked, Shape>()((db, { asked }) => [
    db
      .select({ id: sql`${asked.id}` })
      .from(sql`(SELECT 1)`)
      .where(sql`${asked.now} > 1`),
  ]);
  // 組み立てるとき
  expect(() => read({}, { asked: { id: 'one' } } as unknown as Asked)).toThrow(/: now$/);
  // 覚えた文を使うとき
  read({}, { asked: { id: 'one', now: 1 } });
  const { DB, take } = recordingD1();
  const forgotten = [{ asked: { id: 'one' } }, { asked: { id: 'one', now: undefined } }, {}];
  for (const values of forgotten) {
    await expect(send(DB, read({}, values as unknown as Asked))).rejects.toThrow(
      /^no value for a statement: asked\.(?:id|now)$/,
    );
  }
  expect(take()).toEqual([]);
});

it('覚えておく形の数には上限があり、忘れた形も正しく組み立て直す', async () => {
  const built: string[] = [];
  const read = reusable<Asked, { name: string }>()((db, { asked }, { name }) => {
    built.push(name);
    return [
      db
        .select({
          id: sql<string>`${asked.id}`.as('id'),
          name: sql<string>`${sql.raw(`'${name}'`)}`.as('name'),
        })
        .from(sql`(SELECT 1)`),
    ];
  });
  const use = (name: string) =>
    send(env.DB, read({ name }, { asked: { id: `id of ${name}`, now: 1 } }));
  for (let number = 0; number <= MAX_SHAPES; number += 1) await use(`shape-${String(number)}`);
  expect(built).toHaveLength(MAX_SHAPES + 1);
  // いちばん新しい形は残り、いちばん古い形だけを忘れている
  await use(`shape-${String(MAX_SHAPES)}`);
  await use('shape-1');
  expect(built).toHaveLength(MAX_SHAPES + 1);
  await expect(use('shape-0')).resolves.toEqual([[{ id: 'id of shape-0', name: 'shape-0' }]]);
  expect(built).toHaveLength(MAX_SHAPES + 2);
});

it('使い回さない文にも、同じ枠の形で値を渡せる', () => {
  const { id, none } = inPlace({ id: 'one', none: null });
  expect([id, none].map((slot) => slot.queryChunks[1])).toEqual(['one', null]);
  const forgotten = { id: undefined } as unknown as { id: string };
  expect(() => inPlace(forgotten)).toThrow(/^no value for a statement: id$/);
});
