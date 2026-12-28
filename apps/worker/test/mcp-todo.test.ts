// 製品の道具に、リマインダーを見せない (docs/stage-8.md)。消すことだけはできる
import { expect, it } from 'vitest';
import { count } from './support/client.ts';
import { Agent, connect, newProduct, sealProduct, setUp } from './support/mcp.ts';
import { newSchedule, ON, rowOf } from './support/signals.ts';

const TEXT = '架空の植木に水をやる';
const todo = (fields: object = {}) =>
  newProduct({ kind: 'todo', name: TEXT, note: '架空のメモ', schedule: newSchedule(), ...fields });

async function ready(fields?: object) {
  const made = await setUp(ON);
  const { server, browser, account, library } = made;
  const agent = new Agent(
    server,
    (await connect(browser, account, { canAdd: true, canDelete: true })).text,
  );
  const id = crypto.randomUUID();
  await library.write(id, 0, {
    record: await sealProduct(account, id, todo(fields)),
    signal: newSchedule(),
  });
  return { ...made, agent, id };
}

const call = async (agent: Agent, tool: string, input: object) =>
  JSON.stringify(await agent.read(tool, input).catch((error: unknown) => String(error)));

it.each([{}, { schedule: 'broken' }])(
  '探す・読む・直す・足す道具に、文も数も出ない (%j)',
  async (fields) => {
    const { agent, id } = await ready(fields);
    const answers = [
      await call(agent, 'find_products', {}),
      await call(agent, 'find_products', { query: '植木' }),
      await call(agent, 'get_product', { id }),
      await call(agent, 'update_product', { id, version: 1, note: 'x' }),
      await call(agent, 'record_purchase', { id, version: 1 }),
      await call(agent, 'add_product', { name: TEXT }),
    ];
    for (const answer of answers) {
      expect(answer).not.toMatch(/植木に水をやる".*schedule|架空のメモ|unreadable|07:15/);
    }
    expect(answers[0]).not.toContain(TEXT);
    expect(answers[1]).not.toContain(TEXT);
    expect(answers[2]).not.toContain(TEXT);
  },
);

it('消すことはでき、合図も消える', async () => {
  const { agent, id } = await ready();
  expect(await call(agent, 'delete_product', { id, version: 1, name: TEXT })).toContain(
    '"deleted":true',
  );
  expect(await rowOf(id)).toBeNull();
  expect(await count('products', 'deleted_at IS NOT NULL')).toBe(1);
});

it('版か名前が違えば断り、いまの文を返さない', async () => {
  const { agent, id } = await ready();
  for (const input of [
    { id, version: 1, name: '違う名前' },
    { id, version: 9, name: '違う名前' },
    { id, version: 9, name: TEXT },
  ]) {
    const answer = await call(agent, 'delete_product', input);
    expect(answer).not.toMatch(/植木|架空のメモ|07:15|"deleted":true/);
  }
  expect(await rowOf(id)).not.toBeNull();
});
