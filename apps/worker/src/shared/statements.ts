import { is, Placeholder, type SQL, sql } from 'drizzle-orm';
import type { BatchItem, BatchResponse } from 'drizzle-orm/batch';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';

// 同じ形の文を、要求のたびに組み立て直さないための部品 (docs/architecture.md の「文を使い回す」)。
//
// 文は許可の条件そのものなので、使い回すのは、文字列と、値を取り出す順番だけにする。組み立てるときは、
// 値の代わりに「枠」を渡す。枠でない値が 1 つでも文に入ったら、使わずに例外にする。要求の値が文に残って、
// 次の人の要求で使われることはない

export type Value = string | number | null;
/** 文に渡す値。まとまりごとに名前を付ける */
type Values = Readonly<Record<string, Readonly<Record<string, Value>>>>;
/** 文に渡せる値だけのまとまり */
export type ValuesOf<Group> = { readonly [Name in keyof Group]: Value };
/** 値の入る所。値と型が違うので、値を渡す所と取り違えられない */
export type Slots<Group> = { readonly [Name in keyof Group]: SQL };
type SlotGroups<Groups> = { readonly [Name in keyof Groups]: Slots<Groups[Name]> };
/** 文の形を決めるもの。値の違いだけなら、ここに入れない */
export interface Shape {
  readonly [name: string]: boolean | string | Shape;
}

/** 要求から、文の形と、文に渡す値を取り出す */
export type Asked<Subject, Group, Form> = (
  subject: Subject,
  now: number,
) => { readonly shape: Form; readonly values: Group };

/** 使い回さない文に、値をそのまま入れる */
export const inPlace = <Group extends ValuesOf<Group>>(values: Group): Slots<Group> =>
  Object.fromEntries(
    Object.entries<Value | undefined>(values).map(([name, value]) => {
      // drizzle は undefined を黙って抜くので、条件が欠けた文になる
      if (value === undefined) throw new Error(`no value for a statement: ${name}`);
      return [name, sql`${value}`];
    }),
  ) as Slots<Group>;

/** 1 つの文 */
interface Template {
  readonly text: string;
  /** 渡す順に並べた、値の名前 */
  readonly order: readonly (readonly [group: string, name: string])[];
  readonly read: (result: unknown, isFromBatch: boolean) => unknown;
}

/** 1 か所で覚えておく形の数。超えたら、古いものから忘れて、次に使うときに組み立て直す */
export const MAX_SHAPES = 32;

/** 流せるようにした文。答えは `Rows` の形になる */
export interface Bound<Rows extends readonly unknown[]> {
  readonly templates: readonly Template[];
  readonly values: Values;
  /** 型のためだけのもの */
  readonly rows?: Rows;
}

/**
 * 組み立てた文を、形ごとに覚えておく。要求ごとではなく、読み込んだときに 1 度だけ呼ぶ
 * @returns 形と値を渡すと、流せる文になるもの
 */
export const reusable =
  <
    Groups extends { readonly [Name in keyof Groups]: ValuesOf<Groups[Name]> },
    Form extends Shape,
  >() =>
  /** @param build 形と枠だけから文を組み立てる。要求の値や、要求ごとに変わる設定を、外から持ち込まない */
  <const Queries extends readonly BatchItem<'sqlite'>[]>(
    build: (db: DrizzleD1Database, at: SlotGroups<Groups>, shape: Form) => Queries,
  ) => {
    const known = new Map<string, readonly Template[]>();
    return (shape: Form, values: Groups): Bound<BatchResponse<Queries>> => {
      const key = JSON.stringify(shape);
      let templates = known.get(key);
      if (!templates) {
        templates = build(BUILDER, slotsFor(values), shape).map(toTemplate);
        const [oldest] = known.keys();
        if (known.size >= MAX_SHAPES && oldest !== undefined) known.delete(oldest);
        known.set(key, templates);
      }
      return { templates, values: values };
    };
  };

const prepare = (d1: D1Database, { templates, values }: Bound<readonly unknown[]>) =>
  templates.map(({ text, order }) =>
    d1.prepare(text).bind(...order.map((path) => valueAt(values, path))),
  );

/** いくつかに分けた文を、合わせて 1 つの `batch` で流す。答えは、分けたものごと */
export async function sendTogether<const Parts extends readonly Bound<readonly unknown[]>[]>(
  d1: D1Database,
  parts: Parts,
): Promise<{ [Index in keyof Parts]: NonNullable<Parts[Index]['rows']> }> {
  const results = await d1.batch(parts.flatMap((part) => prepare(d1, part)));
  const answers = parts.map(({ templates }) =>
    results.splice(0, templates.length).map((result, i) => templates[i]?.read(result, true)),
  );
  return answers as never;
}

/** 文を流す。1 つなら 1 つだけで、2 つ以上なら 1 つの `batch` で流す */
export async function send<Rows extends readonly unknown[]>(
  d1: D1Database,
  bound: Bound<Rows>,
): Promise<Rows> {
  const [only, ...others] = bound.templates;
  if (!only || others.length > 0) return (await sendTogether(d1, [bound]))[0];
  const [statement] = prepare(d1, bound);
  return [only.read(await statement?.raw(), false)] as unknown as Rows;
}

/** 文を組み立てるだけの DB。流すことはできない */
const BUILDER = drizzle({ prepare: () => undefined } as unknown as D1Database);

/** ないものを読むと例外になる枠。値を渡し忘れた条件が、抜けたまま文にならない */
function slotsFor<Groups>(values: Groups): SlotGroups<Groups> {
  const slots = Object.entries(values as Values).map(([group, names]) => [
    group,
    strict(
      Object.fromEntries(
        Object.keys(names).map((name) => [name, sql`${sql.placeholder(`${group}.${name}`)}`]),
      ),
    ),
  ]);
  return strict(Object.fromEntries(slots) as object) as SlotGroups<Groups>;
}

const strict = <Target extends object>(target: Target): Target =>
  new Proxy(target, {
    get(_, name) {
      if (typeof name === 'string' && !Object.hasOwn(target, name)) {
        throw new Error(`no value for a statement: ${name}`);
      }
      return Reflect.get(target, name) as unknown;
    },
  });

/** drizzle の、`batch` が使う口 */
interface Preparable {
  _prepare(): {
    getQuery(): { readonly sql: string; readonly params: readonly unknown[] };
    mapResult(result: unknown, isFromBatch: boolean): unknown;
  };
}

function toTemplate(query: BatchItem<'sqlite'>): Template {
  const prepared = (query as unknown as Preparable)._prepare();
  const { sql: text, params } = prepared.getQuery();
  const order = params.map((param) => {
    // 値は、例外の文にも入れない
    if (!is(param, Placeholder)) throw new Error('a value was left in a reusable statement');
    const [group = '', name = ''] = param.name.split('.');
    return [group, name] as const;
  });
  return { text, order, read: (result, isFromBatch) => prepared.mapResult(result, isFromBatch) };
}

function valueAt(values: unknown, [group, name]: Template['order'][number]): Value {
  const value = (values as Values)[group]?.[name];
  if (value === undefined) throw new Error(`no value for a statement: ${group}.${name}`);
  return value;
}
