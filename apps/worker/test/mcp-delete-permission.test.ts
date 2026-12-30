// 「削除」の許可のないトークンでは、何も空にできず、何も消せないこと (docs/stage-4.md)。
// 確かめる引数は、道具の一覧が返す形から取り出すので、項目や道具を足せば、ここでも確かめる。値は架空のもの
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { setUpShared } from './support/agent-shared.ts';
import { addProduct, Agent, connect, rpc, setUp } from './support/mcp.ts';
import { ON } from './support/signals.ts';

interface Shape {
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, Shape>>;
  readonly type?: string | readonly string[];
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly anyOf?: readonly Shape[];
  readonly oneOf?: readonly Shape[];
  readonly allOf?: readonly Shape[];
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly required?: readonly string[];
  readonly items?: Shape;
}
interface Tool {
  readonly name: string;
  readonly inputSchema: Shape;
}
/** 引数の名前。並びの中は `ITEM` */
type Path = readonly string[];
const ITEM = '[]';

/** 「削除」の許可がなくても渡せる `null` と `remove…` と、その理由。いまは 1 つもない */
const ALLOWED: Readonly<Record<string, string>> = {};

/** 項目が増えても、取り出し方が壊れて「1 つもない」にならないように */
const KNOWN = [
  ...['update_product note', 'update_product purchasedOn', 'update_product lots.[].cost'],
  ...['update_product standard', 'update_product care.[].every', 'update_product removeLotIds'],
  'update_reminder note',
];

const isNull = ({ type, const: only, enum: some }: Shape): boolean =>
  type === 'null' || (Array.isArray(type) && type.includes('null')) || only === null
    ? true
    : (some?.includes(null) ?? false);

/** 参照と「どれか」「すべて」をほどいた、すべての形 */
function branches(root: Shape, shape: Shape): readonly Shape[] {
  const { $ref, anyOf = [], oneOf = [], allOf = [] } = shape;
  const name = $ref?.split('/').at(-1);
  const referred = name === undefined ? undefined : root.$defs?.[name];
  if ($ref !== undefined && !referred) throw new Error(`参照をたどれない: ${$ref}`);
  const inner = [...(referred ? [referred] : []), ...anyOf, ...oneOf, ...allOf];
  return [shape, ...inner.flatMap((each) => branches(root, each))];
}

function* pathsOf(root: Shape, shape: Shape, path: Path = []): Generator<Path> {
  const all = branches(root, shape);
  const last = path.at(-1);
  if (all.some(isNull) || (last !== undefined && /^remove/.test(last))) yield path;
  for (const { properties = {}, items } of all) {
    for (const [name, each] of Object.entries(properties)) {
      yield* pathsOf(root, each, [...path, name]);
    }
    if (items) yield* pathsOf(root, items, [...path, ITEM]);
  }
}

const childOf = (root: Shape, shape: Shape, name: string): Shape => {
  const found = branches(root, shape).flatMap(({ properties, items }) => {
    const child = name === ITEM ? items : properties?.[name];
    return child ? [child] : [];
  });
  if (!found[0]) throw new Error(`引数がない: ${name}`);
  return found[0];
};

type Ids = readonly [product: string, item: string];

/** 形に合う値の候補。ID は、製品のものと、その中のもの (持ち分など) で形が違う */
function samples(name: string, [product, item]: Ids): readonly unknown[] {
  if (/^remove|^notDuplicateOf$/.test(name)) return [[product], [item]];
  if (/^id$|Id$/.test(name)) return [product, item];
  if (/^on$|On$/.test(name)) return ['2026-12-01'];
  return [1, '架空の値'];
}

/** その道だけに `value` を入れ、要るほかの引数を足した、引数の候補 */
function inputsFor(root: Shape, shape: Shape, path: Path, value: unknown, ids: Ids): unknown[] {
  const [name, ...rest] = path;
  if (name === undefined) return [value];
  const inner = inputsFor(root, childOf(root, shape, name), rest, value, ids);
  if (name === ITEM) return inner.map((each) => [each]);
  const all = branches(root, shape);
  const required = new Set(all.flatMap((each) => each.required ?? []));
  // 並びの中のものは、`id` があれば、足すのではなく直す
  const names = all.flatMap(({ properties = {} }) => Object.keys(properties));
  if (names.includes('id')) required.add('id');
  let made = inner.map((each): Record<string, unknown> => ({ [name]: each }));
  for (const other of required) {
    if (other === name) continue;
    made = made.flatMap((each) =>
      samples(other, ids).map((sample) => ({ ...each, [other]: sample })),
    );
  }
  // `every` と `unit` のように、組で渡すもの。並んだ項目も、同じく空にする
  const empty = names.filter(
    (other) => other !== name && branches(root, childOf(root, shape, other)).some(isNull),
  );
  return value === null && rest.length === 0
    ? [...made, ...made.flatMap((each) => empty.map((other) => ({ ...each, [other]: null })))]
    : made;
}

async function toolsOf(agent: Agent): Promise<readonly Tool[]> {
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: readonly Tool[] } }>();
  return result.tools;
}

const written = async () => ({
  products: (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results,
  writes: await env.DB.prepare('SELECT count(*) AS n FROM product_writes').first('n'),
});

it('空にする・消す引数は、どれも「削除」の許可がないと断られ、何も書かない', async () => {
  // `setUp` のトークンには、「削除」の許可がない
  const { agent, server, browser, account, library } = await setUp(ON);
  const { text: allowed } = await connect(browser, account, { canDelete: true });
  const item = '000000000001';
  const product = await addProduct(library, account, {
    ...{ kind: 'asset', name: 'ほしぞら自動車', note: '架空のメモ' },
    asset: { type: 'stock-jp', code: '0000' },
    lots: [{ id: item, holder: 'はると', quantity: 137, cost: 2003 }],
  });
  const before = await written();
  const tools = await toolsOf(agent);
  const names = tools.map(({ name }) => name);
  const everyTool = await toolsOf(new Agent(server, allowed));
  const found: string[] = [];
  const wrong: unknown[] = [];

  for (const { name, inputSchema } of tools) {
    const paths = [...pathsOf(inputSchema, inputSchema)];
    const unique = new Map(paths.map((path) => [path.join('.'), path]));
    for (const [label, path] of unique) {
      const key = `${name} ${label}`;
      found.push(key);
      if (key in ALLOWED) continue;
      const ids = [product, item] as const;
      const candidates = /^remove/.test(path.at(-1) ?? '')
        ? [[product], [item]].flatMap((some) =>
            inputsFor(inputSchema, inputSchema, path, some, ids),
          )
        : inputsFor(inputSchema, inputSchema, path, null, ids);
      let answer = '試せる引数を作れない';
      for (const input of candidates) {
        ({ text: answer } = await agent.result(name, input));
        if (!answer.includes('引数が違います')) break;
      }
      if (!answer.includes('「削除」の許可がありません')) wrong.push([key, answer]);
    }
  }

  // 道具ごと許していないものは、一覧に出さず、呼んでも動かない
  const closed = everyTool.map(({ name }) => name).filter((name) => !names.includes(name));
  expect(closed).toEqual(['delete_product']);
  for (const name of closed) {
    const response = await agent.call(name, { id: product, version: 1, name: 'ほしぞら自動車' });
    expect(await response.json()).toHaveProperty('error');
  }

  expect(wrong).toEqual([]);
  expect(await written()).toEqual(before);
  expect(found).toEqual(expect.arrayContaining(KNOWN));
  expect(Object.keys(ALLOWED).filter((key) => !found.includes(key))).toEqual([]);
});

it('共有の保管庫を使えるトークンにだけ見せる道具は、空にする引数も、資産も持たないものだけ', async () => {
  const { server, browser, account } = await setUp(ON);
  const { text } = await connect(browser, account, { canDelete: true });
  const alone = (await toolsOf(new Agent(server, text))).map(({ name }) => name);
  const { agent } = await setUpShared({}, ON);
  const added = (await toolsOf(agent)).filter(({ name }) => !alone.includes(name));
  // 上のテストと mcp-prices-only-answers.test.ts は、共有のないトークンの一覧を使う。ここに増えたら、そちらでも確かめる
  expect(added.map(({ name }) => name)).toEqual(['list_vaults']);
});
