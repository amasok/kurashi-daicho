// よそに置いた書類へのリンクを、壊しにいく。URL と製品は架空のもの
import { describe, expect, it } from 'vitest';
import { isLinkUrl, linkHost, MAX_URL_LENGTH, readLinkUrl } from './link-url.ts';
import { checkLink, linksOf } from './links.ts';
import { mergeProducts, type MergeResult, type Side } from './merge.ts';
import { parseProduct, type Product, type ProductLink } from './product.ts';
import { id, product } from './test-support.ts';

// この型は、テストで使う分だけ
declare const URL: new (text: string) => {
  readonly protocol: string;
  readonly host: string;
  readonly username: string;
  readonly password: string;
};

const link = (number: number, part: object = {}): ProductLink => ({
  id: id(400 + number),
  type: 'manual',
  name: '説明書',
  url: `https://example.com/${String(number)}`,
  ...part,
});
const statusOf = (links: unknown) => parseProduct(JSON.stringify({ ...product, links })).status;

/** 同じ種なら、同じ並びになる */
function randomOf(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    chance: (probability: number) => next() < probability,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
    count: (max: number) => Math.floor(next() * (max + 1)),
  };
}

/** 貼った文字を読めたなら、入れてよい形になっていること */
function expectSafe(pasted: string) {
  const { url, problem } = readLinkUrl(pasted);
  if (url === undefined) {
    expect(problem, JSON.stringify(pasted)).toBeDefined();
    return;
  }
  const label = JSON.stringify(pasted);
  expect(isLinkUrl(url), label).toBe(true);
  expect(url.length, label).toBeLessThanOrEqual(MAX_URL_LENGTH);
  expect(statusOf([link(1, { url })]), label).toBe('editable');
  expect(readLinkUrl(url), label).toEqual({ url });
  const read = new URL(url);
  expect([read.protocol, read.username, read.password], label).toEqual(['https:', '', '']);
  // 画面に出す行き先は、ブラウザが実際に行く所と同じ。443 は省かれる
  expect(linkHost(url).replace(/:443$/, ''), label).toBe(read.host);
}

describe('URL の難読化', () => {
  const PARTS = [
    'https:',
    'HTTPS:',
    'javascript:',
    'data:',
    '/',
    '//',
    '\\',
    '\\\\',
    '@',
    ':',
    '.',
    '..',
    '%',
    '%2e',
    '%2E',
    '%40',
    '%00',
    '%2f',
    '[',
    ']',
    '::1',
    'example.com',
    'evil.example',
    '例え',
    'ｅｘａｍｐｌｅ',
    '。',
    '443',
    '80',
    '65536',
    '0x7f',
    '1',
    '?',
    '#',
    ' ',
    '\t',
    '\n',
    '\r',
    '\u0000',
    '\u0001',
    '\u007f',
    '\u0085',
    '\u00a0',
    '\u00ad',
    '\u200b',
    '\u2028',
    '\u202e',
    '\u2066',
    '\ufeff',
    '\ud800',
    '"',
    "'",
    '<',
    '>',
    '`',
    '{',
    '}',
    '|',
    '^',
    '~',
    '!',
    '$',
    '&',
    '(',
    ')',
    '*',
    '+',
    ',',
    ';',
    '=',
  ];

  it('どう組み合わせて貼っても、読めたものは決まりに合い、もう一度そろえても変わらない', () => {
    const random = randomOf(1);
    for (let count = 0; count < 20_000; count += 1) {
      let tail = '';
      for (let length = random.count(9); length > 0; length -= 1) tail += random.pick(PARTS);
      const head = random.pick(['https://', 'https://example.com', 'https://example.com/', '']);
      expectSafe(head + tail);
    }
  });

  it('1 文字ずつ、host・パス・問い合わせ・断片に入れても、同じ', () => {
    for (let code = 0; code <= 0x3100; code += 1) {
      const c = String.fromCharCode(code);
      for (const pasted of [
        `https://a${c}b.example/`,
        `https://example.com/a${c}b`,
        `https://example.com/?a${c}b`,
        `https://example.com/#a${c}b`,
        `${c}https://example.com/`,
        `https:${c}//example.com/`,
      ]) {
        expectSafe(pasted);
      }
    }
  });

  it('記録に直に書いた URL は、見えない文字・空白・@ の入った host・別のスキームを断る', () => {
    const bad = [
      '\u0000',
      '\t',
      '\n',
      '\r',
      ' ',
      '\u007f',
      '\u00a0',
      '\u200b',
      '\u202e',
      '"',
      '<',
      '>',
    ];
    const urls = [
      ...bad.flatMap((c) => [`https://example.com/a${c}`, `https://exam${c}ple.com/`]),
      ...bad.map((c) => `${c}https://example.com/`),
      'https://example.com/\n',
      'https://@example.com/',
      'https://a%40b@example.com/',
      'https://example.com%2f@evil.example/',
      'https://example.com\\evil.example/',
      'https:\\\\example.com/',
      'https:/example.com/',
      'https:example.com',
      'javascript:https://example.com/',
      'HTTPS://example.com/',
      'https://[fe80::1%25en0]/',
      'https://example.com:/',
      'https://example.com:123456/',
    ];
    for (const url of urls) {
      expect(statusOf([link(1, { url })]), JSON.stringify(url)).toBe('invalid');
      expect(linksOf({ links: [link(1, { url })] }), JSON.stringify(url)).toEqual([]);
    }
  });

  it('長さの境界。2,048 文字まで', () => {
    const head = 'https://example.com/';
    for (const [length, ok] of [
      [MAX_URL_LENGTH - 1, true],
      [MAX_URL_LENGTH, true],
      [MAX_URL_LENGTH + 1, false],
    ] as const) {
      const url = head.padEnd(length, 'a');
      expect(isLinkUrl(url)).toBe(ok);
      expect(readLinkUrl(url).url !== undefined).toBe(ok);
      // 前後の空白は数えない
      expect(readLinkUrl(`  ${url}\n`).url !== undefined).toBe(ok);
    }
    // そろえると / が増える
    const bare = `https://${'a'.repeat(MAX_URL_LENGTH - 8)}`;
    expect(readLinkUrl(bare)).toEqual({ problem: 'too-long' });
    expectSafe(bare.slice(0, -1));
  });

  it('長い入力でも、すぐに答える', () => {
    const inputs = [
      `https://${'a.'.repeat(500_000)} `,
      `https://${'a'.repeat(2000)}" `,
      `https://${'['.repeat(2000)}`,
      `https://[${':'.repeat(2030)}]x`,
      `https://${'a:'.repeat(1000)}`,
      `https://a/${'?'.repeat(2030)} `,
      `https://${' '.repeat(2000)}a`,
    ];
    const started = Date.now();
    for (let count = 0; count < 100; count += 1) {
      for (const text of inputs) {
        readLinkUrl(text);
        isLinkUrl(text);
      }
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('名前は、切れた代理対と、空白だけを断る', () => {
    const url = 'https://example.com/';
    for (const name of ['\ud800', 'a\udc00', ' \u3000\n', 'a'.repeat(101)]) {
      expect(checkLink({ type: 'manual', name, url })).toBeUndefined();
    }
    const kept = checkLink({ type: 'manual', name: ` ${'a'.repeat(100)} `, url });
    expect(kept && statusOf([{ ...kept, id: id(1) }])).toBe('editable');
  });
});

/** 入力を書き換えたら、例外になる */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

const merge = (
  base: Product | null,
  mine: Product,
  theirs: Product,
  choices: Record<string, Side> = {},
) => mergeProducts(frozen({ base, mine, theirs }), choices);

/** 並びの順と、空の並びの持ち方を除いた中身 */
function shape({ links = [], ...rest }: Product) {
  const sorted = [...links].sort((a, b) => a.id.localeCompare(b.id));
  return { ...rest, links: sorted };
}

describe('リンクの 3 つの記録のまとめ', () => {
  const random = randomOf(7);
  /** 知らない項目も持つリンク。__proto__ は、JSON から読んだときと同じ自分の項目 */
  const version = (number: number): ProductLink =>
    link(number, {
      name: random.pick(['説明書', '別の名前', '__proto__']),
      url: random.pick(['https://example.com/a', 'https://example.com/b']),
      ...(random.chance(0.05) &&
        (JSON.parse(random.pick(['{"__proto__":{"x":1}}', '{"constructor":2}'])) as object)),
    });
  const record = (from: readonly ProductLink[]): Product => {
    const links = [1, 2, 3, 4].flatMap((number) => {
      const old = from.find((found) => found.id === id(400 + number));
      if (old && random.chance(0.5)) return [old];
      return random.chance(0.6) ? [version(number)] : [];
    });
    if (links.length === 0 && random.chance(0.8)) return product;
    return { ...product, links };
  };
  const swap = (side: Side): Side => (side === 'mine' ? 'theirs' : 'mine');

  it('入れ替えても同じ結果で、読めて、片方だけの変更は消えない', () => {
    const seen = new Set<string>();
    for (let count = 0; count < 5000; count += 1) {
      const base = record([]);
      const mine = record(base.links ?? []);
      const theirs = record(base.links ?? []);
      const known = random.chance(0.8) ? base : null;
      const label = JSON.stringify({ known, mine, theirs });
      const one = merge(known, mine, theirs);
      const two = merge(known, theirs, mine);
      expect(two.status, label).toBe(one.status);
      seen.add(one.status);
      if (one.status === 'update-required') continue;

      let result: MergeResult = one;
      let other: MergeResult = two;
      const choices: Record<string, Side> = {};
      if (one.status === 'conflicted') {
        for (const { key } of one.conflicts) choices[key] = random.pick(['mine', 'theirs']);
        const swapped = Object.fromEntries(
          Object.entries(choices).map(([key, side]) => [key, swap(side)]),
        );
        result = merge(known, mine, theirs, choices);
        other = merge(known, theirs, mine, swapped);
      }
      if (result.status !== 'merged' || other.status !== 'merged') throw new Error(label);
      expect(shape(other.product), label).toEqual(shape(result.product));
      expect(parseProduct(JSON.stringify(result.product)).status, label).toBe('editable');

      for (let number = 1; number <= 4; number += 1) {
        const [b, m, t, got] = [known, mine, theirs, result.product].map((record) =>
          JSON.stringify(record?.links?.find((found) => found.id === id(400 + number))),
        );
        const chosen = choices[`link:${id(400 + number)}`];
        // 外した側と直した側なら、聞かずに直したほうを残す
        if (known && (m === undefined || t === undefined)) expect(chosen, label).toBeUndefined();
        let expected: string | undefined;
        if (chosen) expected = chosen === 'mine' ? m : t;
        else if (m === t || (known && b === m)) expected = t;
        else if (known && b === t) expected = m;
        else expected = m ?? t;
        expect(got, label).toBe(expected);
      }
    }
    expect([...seen].sort()).toEqual(['conflicted', 'merged', 'update-required']);
  });

  it('製品を消した側と重なっても、選んだ結果は読める', () => {
    for (let count = 0; count < 500; count += 1) {
      const base = record([]);
      const mine = { ...record(base.links ?? []), deletedAt: 2000 };
      const theirs = record(base.links ?? []);
      const first = merge(base, mine, theirs);
      if (first.status === 'update-required') continue;
      for (const side of ['mine', 'theirs'] as const) {
        const conflicts = first.status === 'conflicted' ? first.conflicts : [];
        const choices = Object.fromEntries(conflicts.map(({ key }) => [key, side]));
        const result = merge(base, mine, theirs, choices);
        if (result.status !== 'merged') throw new Error(result.status);
        expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
      }
    }
  });

  it('記録の知らない項目 __proto__ と一緒でも、項目として残り、原型は変わらない', () => {
    const odd = JSON.parse(
      JSON.stringify({ ...product, links: [link(1)] }).replace(
        '{"format"',
        '{"__proto__":{"polluted":1},"format"',
      ),
    ) as Product;
    const result = merge(product, odd, { ...product, links: [link(2)] });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(Object.hasOwn(result.product, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(result.product)).toBe(Object.prototype);
    expect(result.product.links).toHaveLength(2);
  });
});
