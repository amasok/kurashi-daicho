// 運営者のエージェントだけ、1 日の回数の上限をゆるめる (docs/stage-4.md の「1 日 (UTC) の上限」)
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { connectShared, setUpShared } from './support/agent-shared.ts';
import { ALLOWED, count, register } from './support/client.ts';
import { askChange, change } from './support/email-change.ts';
import { emailOf } from './support/household.ts';
import { Agent, connect } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { ADDED, allow, setUpOperator } from './support/people.ts';

const LIMITS = {
  AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1',
  AGENT_OPERATOR_CALL_DAILY_LIMIT: '3',
  AGENT_CALL_DAILY_LIMIT: '4',
};
const ROOMY = {
  AGENT_ACCOUNT_CALL_DAILY_LIMIT: '100',
  AGENT_OPERATOR_CALL_DAILY_LIMIT: '100',
};
const BOTH = { canAdd: true, canDelete: true };

/** 運営者と、画面から足した人が、エージェントをつないだところ */
async function start(overrides: Parameters<typeof setUpOperator>[0]) {
  const made = await setUpOperator(overrides);
  const { server, sent, operator, account } = made;
  await allow(operator, account);
  const other = await register(server, sent, ADDED);
  const agentOf = async (...who: Parameters<typeof connect>) =>
    new Agent(server, (await connect(...who)).text);
  return {
    ...made,
    own: await agentOf(operator, account, BOTH),
    theirs: await agentOf(other.browser, other.account, BOTH),
  };
}

/** 続けて呼び、断られなかった数 */
async function accepted(times: number, call: (index: number) => Promise<{ isError: boolean }>) {
  let done = 0;
  for (let index = 0; index < times; index += 1) if (!(await call(index)).isError) done += 1;
  return done;
}
const find = (agent: Agent) => () => agent.result('find_products');
const add = (agent: Agent, more: object = {}) => {
  const run = crypto.randomUUID();
  return (index: number) =>
    agent.result('add_product', { name: `架空の品 ${run} ${String(index)}`, ...more });
};

it('運営者は多く呼べて、使い切っても、ほかの人の分が残る', async () => {
  const { own, theirs } = await start(LIMITS);
  expect(await accepted(5, find(own))).toBe(3);
  expect((await find(own)()).text).not.toMatch(/example\.com|operator|運営者/i);
  expect(await accepted(3, find(theirs))).toBe(1);
});

it('秘密の値から外れるか、アドレスを変えると、次の要求からふつうの上限に戻る', async () => {
  const { server, sent, operator, account, own } = await start(LIMITS);
  expect((await find(own)()).isError).toBe(false);
  server.env.EMAIL_RECIPIENT_ALLOWLIST = '';
  expect((await find(own)()).isError).toBe(true);
  server.env.EMAIL_RECIPIENT_ALLOWLIST = ALLOWED;
  expect((await find(own)()).isError).toBe(false);
  // 画面から足した別のアドレスに変える
  const next = 'moved@example.com';
  await allow(operator, account, next);
  const requested = await askChange(operator, sent, next);
  expect((await change(operator, account, requested, next)).status).toBe(204);
  expect((await find(own)()).isError).toBe(true);
});

it('足す・直すは運営者だけ多く、消すのは同じ', async () => {
  const { own, theirs } = await start({
    ...ROOMY,
    AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1',
    AGENT_OPERATOR_WRITE_DAILY_LIMIT: '3',
    AGENT_ACCOUNT_DELETE_DAILY_LIMIT: '1',
  });
  expect(await accepted(4, add(own))).toBe(3);
  expect(await accepted(3, add(theirs))).toBe(1);
  const { products } = await own.read('find_products');
  await accepted(3, (index) => {
    const product = products[index];
    return own.result('delete_product', { id: product?.id, version: 1, name: product?.name });
  });
  expect(await count('products', 'deleted_at IS NOT NULL')).toBe(1);
});

it('戻せない「空にする」は、運営者もふつうの上限で止まる', async () => {
  const { own } = await start({
    ...ROOMY,
    AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '2',
    AGENT_OPERATOR_WRITE_DAILY_LIMIT: '9',
  });
  expect(await accepted(2, add(own, { maker: '架空' }))).toBe(2);
  const { products } = await own.read('find_products');
  const id = products[0]?.id;
  const empty = await own.result('update_product', { id, version: 1, maker: null });
  expect(empty).toMatchObject({ isError: true });
  expect(empty.text).toContain('朝 9 時');
  const edit = await own.result('update_product', { id, version: 1, maker: '別の架空' });
  expect(edit.isError).toBe(false);
});

it('共有の保管庫では、アプリ全体の数が手前に達したら運営者だけが止まる', async () => {
  const { owner, vault, agent } = await setUpShared(
    {},
    {
      EMAIL_RECIPIENT_ALLOWLIST: [0, 1].map(emailOf).join(),
      AGENT_SHARED_WRITE_DAILY_LIMIT: '3',
      AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: '2',
    },
  );
  const { server } = owner.browser;
  const operators = await connectShared(owner, { canAdd: true });
  // 登録が済んだので、オーナーだけを運営者にする
  server.env.EMAIL_RECIPIENT_ALLOWLIST = emailOf(0);
  expect(await accepted(3, add(operators, { vault }))).toBe(2);
  expect(await accepted(3, add(agent, { vault }))).toBe(1);
});

it('書く行は運営者でも 2 行で、読む行もほぼ同じ。応答にアドレスも、運営者かも出さない', async () => {
  const { DB, written, read } = meteredD1(env.DB);
  const { server, own } = await start({ ...ROOMY, DB });
  const cost = async () => {
    const before = [written(), read()] as const;
    const { text } = await own.result('find_products');
    expect(text).not.toMatch(/example\.com|operator/i);
    return [written() - before[0], read() - before[1]] as const;
  };
  await cost();
  const operator = await cost();
  server.env.EMAIL_RECIPIENT_ALLOWLIST = '';
  const [rows, reads] = await cost();
  expect([operator[0], rows]).toEqual([2, 2]);
  expect(operator[1] - reads).toBeLessThanOrEqual(2);
});

it('運営者の数を大きく書き間違えても、共有の保管庫ではアプリ全体の数を超えない', async () => {
  const { owner, vault } = await setUpShared(
    {},
    { AGENT_SHARED_WRITE_DAILY_LIMIT: '1', AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: '9' },
  );
  const agent = await connectShared(owner, { canAdd: true });
  expect(await accepted(3, add(agent, { vault }))).toBe(1);
});
