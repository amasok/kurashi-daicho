// エージェントの書き込みと、人の確かめ・直しを、種を固定した乱数で重ねる。値は書くたびに違うものにして、
// 人が見た値と、まだ見ていない値を、値から見分けられるようにする
import { describe, expect, it } from 'vitest';
import { addedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { settled } from './documents.ts';
import { itemKey, itemValue } from './items.ts';
import { removeLink, replaceLink } from './links.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product, type ProductLink, type Warranty } from './product.ts';
import { id, product as plain } from './test-support.ts';

function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}

const TEXTS = ['name', 'nickname', 'maker', 'model', 'note'] as const;
const WARRANTY_IDS = [id(11), id(12), id(13)];
const LINK_IDS = [id(41), id(42)];

function world(seed: number) {
  const next = random(seed);
  let serial = 0;
  let time = 1000;
  /** 人が入れたか、「合っています」などで見た値。端末で見た分は、送って届いてから数える */
  const seen = new Set<string>();
  /** エージェントが入れた値 */
  const byAgent = new Set<string>();
  const value = (by: 'human' | 'agent') => `${by}-${String(++serial)}`;
  const link = (linkId: string, name: string): ProductLink => ({
    id: linkId,
    type: next(3) === 0 ? 'manual' : 'other',
    name,
    url: 'https://example.com/a',
  });
  const warranty = (warrantyId: string): Warranty => ({
    id: warrantyId,
    type: 'maker',
    months: ++serial,
  });
  const signature = (product: Product, key: string) =>
    `${key}=${JSON.stringify(itemValue(product, key).value)}`;

  function agentWrites(product: Product): Product {
    const marks = new Set(uncheckedItems(product));
    let out: Product = { ...product };
    for (let count = 1 + next(3); count > 0; count -= 1) {
      const which = next(7);
      let key: string;
      if (which < 5) {
        key = TEXTS[which] ?? 'name';
        out = { ...out, [key]: value('agent') };
      } else if (which === 5) {
        const found = WARRANTY_IDS[next(3)] ?? '';
        key = itemKey('warranty', found);
        out = {
          ...out,
          warranties: [...out.warranties.filter((w) => w.id !== found), warranty(found)],
        };
      } else {
        const found = LINK_IDS[next(2)] ?? '';
        key = itemKey('link', found);
        const links = (out.links ?? []).filter((l) => l.id !== found);
        out = { ...out, links: [...links, link(found, value('agent'))] };
      }
      marks.add(key);
      byAgent.add(signature(out, key));
    }
    ++time;
    const agent = { name: '架空のお手伝いさん', at: time, action: 'edited' as const };
    return settled({ ...out, editedAt: time, agent: { ...agent, unchecked: [...marks] } });
  }

  /** 画面での操作。どれも、いまの画面と同じに印を外す */
  function humanWrites(product: Product, looked: Set<string>): Product {
    const look = (of: Product, keys = uncheckedItems(of)) => {
      for (const key of keys) looked.add(signature(of, key));
    };
    ++time;
    switch (next(4)) {
      case 0:
        look(product);
        return { ...markChecked(product), editedAt: time };
      case 1: {
        look(product);
        const key = TEXTS[next(TEXTS.length)] ?? 'name';
        const out = { ...markChecked(product), [key]: value('human'), editedAt: time };
        looked.add(signature(out, key));
        return out;
      }
      case 2: {
        const [found] = product.links ?? [];
        if (!found) return product;
        look(product, [itemKey('link', found.id)]);
        const out = replaceLink(product, { ...found, name: value('human') }, time);
        looked.add(signature(out, itemKey('link', found.id)));
        return out;
      }
      default: {
        const [found] = product.links ?? [];
        if (!found) return product;
        look(product, [itemKey('link', found.id)]);
        return removeLink(product, found.id, time);
      }
    }
  }

  return { next, seen, byAgent, signature, agentWrites, humanWrites };
}

const start = () =>
  addedByAgent(
    { ...plain, documents: [], nickname: 'n0', note: 'memo0' },
    '架空のお手伝いさん',
    1000,
  );

describe('2 台の端末とエージェントが重ねて書く', () => {
  it('見た値の印は戻らず、見ていないエージェントの値には印が残り、選んでいない値は消えない', () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= 4000; seed += 1) {
      const { next, seen, byAgent, signature, agentWrites, humanWrites } = world(seed);
      let server = start();
      for (const key of uncheckedItems(server)) byAgent.add(signature(server, key));
      const devices = [
        { base: server, mine: server, looked: new Set<string>() },
        { base: server, mine: server, looked: new Set<string>() },
      ];
      for (let step = 0; step < 14 && problems.length < 5; step += 1) {
        const device = devices[next(2)];
        if (!device) continue;
        const action = next(4);
        if (action === 0) {
          server = agentWrites(server);
          continue;
        }
        if (action === 1) {
          device.mine = humanWrites(device.mine, device.looked);
          continue;
        }
        // 送る
        const versions = { base: device.base, mine: device.mine, theirs: server };
        if (device.mine === device.base) {
          device.base = device.mine = server;
          continue;
        }
        let result = mergeProducts(versions);
        const chosen: Record<string, Side> = {};
        if (result.status === 'conflicted') {
          for (const { key } of result.conflicts) {
            chosen[key] = next(2) === 0 ? 'mine' : 'theirs';
            seen.add(signature(versions.mine, key));
            seen.add(signature(versions.theirs, key));
          }
          result = mergeProducts(versions, chosen);
        }
        const at = `seed ${String(seed)} step ${String(step)}`;
        if (result.status !== 'merged') {
          problems.push(`${at}: ${result.status}`);
          break;
        }
        const merged = result.product;
        for (const found of device.looked) seen.add(found);
        if (parseProduct(JSON.stringify(merged)).status !== 'editable') {
          problems.push(`${at}: 読めない`);
        }
        for (const key of uncheckedItems(merged)) {
          if (itemValue(merged, key).value !== undefined && seen.has(signature(merged, key))) {
            problems.push(`${at}: 見た値に印が戻った ${signature(merged, key)}`);
          }
        }
        const keys = [
          ...TEXTS,
          ...WARRANTY_IDS.map((w) => itemKey('warranty', w)),
          ...LINK_IDS.map((l) => itemKey('link', l)),
        ];
        for (const key of keys) {
          const now = signature(merged, key);
          if (byAgent.has(now) && !seen.has(now) && !uncheckedItems(merged).includes(key)) {
            problems.push(`${at}: 見ていない値の印が消えた ${now}`);
          }
          if (chosen[key]) continue;
          const [base, mine, theirs] = [versions.base, versions.mine, versions.theirs].map(
            (product) => signature(product, key),
          );
          // 片方だけが変えた値は、そのまま残る
          if (mine === base && now !== theirs) problems.push(`${at}: 相手の値が消えた ${key}`);
          if (theirs === base && now !== mine) problems.push(`${at}: 自分の値が消えた ${key}`);
        }
        server = merged;
        device.base = device.mine = merged;
        for (const found of device.looked) seen.add(found);
      }
    }
    expect(problems).toEqual([]);
  });

  it('どちらを自分にしても、まだ確かめていない項目は同じになる', () => {
    let compared = 0;
    for (let seed = 1; seed <= 4000; seed += 1) {
      const { agentWrites, humanWrites, next } = world(seed);
      const base = start();
      const branch = () => {
        let out = base;
        for (let count = 1 + next(3); count > 0; count -= 1) {
          out = next(2) === 0 ? agentWrites(out) : humanWrites(out, new Set());
        }
        return out;
      };
      const [left, right] = [branch(), branch()];
      const one = mergeProducts({ base, mine: left, theirs: right });
      const two = mergeProducts({ base, mine: right, theirs: left });
      expect(two.status).toBe(one.status);
      if (one.status !== 'merged' || two.status !== 'merged') continue;
      compared += 1;
      expect([seed, [...uncheckedItems(two.product)].sort()]).toEqual([
        seed,
        [...uncheckedItems(one.product)].sort(),
      ]);
    }
    expect(compared).toBeGreaterThan(500);
  });
});

it('製品を捨てるほうを選んで、聞かずに人の値にそろえた項目には、印を付けない', () => {
  const base = { ...plain, documents: [], price: 100 };
  const theirs: Product = {
    ...base,
    price: 200,
    agent: { name: '架空のお手伝いさん', at: 2000, action: 'edited', unchecked: ['price'] },
  };
  const mine = { ...base, price: 300, deletedAt: 3000 };
  const result = mergeProducts({ base, mine, theirs }, { deletion: 'mine' });
  expect(result).toMatchObject({ status: 'merged', product: { price: 300 } });
  if (result.status === 'merged') expect(uncheckedItems(result.product)).toEqual([]);
});
