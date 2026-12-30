// まとめた結果が読めない形になるときと、1 件だけ画面に出せないとき。記録は架空のもの
import type * as Domain from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { problemText, refusalText } from '../src/contexts/library/ui/messages.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  names,
  newAccount,
  only,
} from './support/library.ts';

const { rules } = vi.hoisted(() => ({
  rules: {
    /** まとめた記録を、読めない形にする */
    breaksMerge: false,
    /** この名前の記録は、画面に出す形にできない */
    unshowable: '',
  },
}));

// domain のどの決まりが抜けていても止まることを、決まりの中身に頼らずに確かめる
vi.mock('@torisetsu/domain/library', async (load) => {
  const domain = await load<typeof Domain>();
  const mergeProducts: typeof domain.mergeProducts = (...given) => {
    const result = domain.mergeProducts(...given);
    if (!rules.breaksMerge || result.status !== 'merged') return result;
    return { ...result, product: { ...result.product, price: 1e300 } };
  };
  const expiredDocuments: typeof domain.expiredDocuments = (given) => {
    if ((given.product as Domain.Product).name === rules.unshowable) throw new Error('壊れている');
    return domain.expiredDocuments(given);
  };
  return { ...domain, mergeProducts, expiredDocuments };
});

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  rules.breaksMerge = false;
  rules.unshowable = '';
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
});

const edit = (library: Library, part: Parameters<typeof input>[0]) => {
  const editor = library.edit(only(library).id);
  return editor.save({ ...toInput(editor.start), ...part });
};
const seenOf = ({ waiting }: ProductEntry): string => {
  if (!waiting) throw new Error('待っていない');
  return waiting.seen;
};

/** つながらない間に名前を直し、その間に、ほかの端末がメモを直した */
async function apart(mine = { name: '直した名前' }, theirs: object = { note: '相手のメモ' }) {
  const first = await device.open(hanako);
  await first.edit().save(input());
  await flush(first);
  const second = await other.open(hanako);
  server.offline = true;
  await edit(first, mine);
  await device.idle();
  server.offline = false;
  await edit(second, theirs);
  await flush(second);
  return { first, second };
}

describe('まとめた結果が、読めない形になる', () => {
  it('送らずに脇に置き、この端末の変更は、開き直しても残す', async () => {
    const { first, second } = await apart();
    const sent = server.writes.size;
    rules.breaksMerge = true;
    await flush(first);
    expect(server.writes.size).toBe(sent);
    expect(only(first)).toMatchObject({
      product: { name: '直した名前' },
      waiting: { step: 'refused', reason: 'unreadable' },
    });

    const again = await device.open(hanako);
    expect(only(again)).toMatchObject({
      product: { name: '直した名前' },
      locked: null,
      waiting: { step: 'refused', reason: 'unreadable' },
    });
    expect(server.writes.size).toBe(sent);
    await flush(second);
    expect(only(second).product).toMatchObject({ note: '相手のメモ' });
  });

  it('もう一度送っても、読めないうちは送らず、読めるようになれば送る', async () => {
    const { first } = await apart();
    rules.breaksMerge = true;
    await flush(first);
    const sent = server.writes.size;
    expect(await first.retry(only(first).id, seenOf(only(first)))).toBeNull();
    await device.idle();
    expect(server.writes.size).toBe(sent);
    expect(only(first).waiting).toMatchObject({ step: 'refused', reason: 'unreadable' });

    rules.breaksMerge = false;
    await first.retry(only(first).id, seenOf(only(first)));
    await flush(first);
    expect(only(first)).toMatchObject({
      product: { name: '直した名前', note: '相手のメモ' },
      waiting: null,
    });
  });

  it('入力の途中で相手が変えていたら、保存を断り、端末の記録は変えない', async () => {
    const library = await device.open(hanako);
    await library.edit().save(input());
    await flush(library);
    const editor = library.edit(only(library).id);
    const second = await other.open(hanako);
    await edit(second, { note: '相手のメモ' });
    await flush(second);
    await flush(library);
    rules.breaksMerge = true;
    expect(await editor.save({ ...toInput(editor.start), name: '入れた名前' })).toEqual({
      status: 'failed',
      problem: 'unreadable',
    });
    expect(only(library)).toMatchObject({ product: { note: '相手のメモ' }, waiting: null });
    expect(device.store.pending()).toEqual([]);
  });

  it('重なりを選んだ結果でも、送らずに、選ぶ前のまま残す', async () => {
    const { first } = await apart({ name: '直した名前' }, { name: '相手の名前' });
    await flush(first);
    const { id, waiting } = only(first);
    if (waiting?.step !== 'choose') throw new Error('重なっていない');
    const choices = Object.fromEntries(waiting.conflicts.map(({ key }) => [key, 'mine' as const]));
    rules.breaksMerge = true;
    expect(await first.choose(id, waiting.seen, choices)).toBe('unreadable');
    expect(only(first)).toMatchObject({
      product: { name: '直した名前' },
      waiting: { step: 'choose' },
    });
  });

  it('理由と、次にすることを伝える', () => {
    const text = refusalText('unreadable', false, { warranties: [] });
    expect(text).toContain('この端末の変更は残っています');
    expect(text).toContain('もう一度送ってください');
    expect(problemText('unreadable')).toContain('保存していません');
  });
});

describe('1 件だけ、画面に出せない', () => {
  it('その記録だけを読めない変更に数え、ほかは出す', async () => {
    const library = await device.open(hanako);
    for (const name of ['加湿器', '細工した記録', '掃除機']) {
      await library.edit().save(input({ name }));
    }
    await flush(library);
    rules.unshowable = '細工した記録';
    const again = await other.open(hanako);
    expect(names(again)).toEqual(['加湿器', '掃除機']);
    expect(again.state()).toMatchObject({ status: 'open', unread: 1 });

    rules.unshowable = '';
    await again.sync({ fresh: true });
    expect(names(again)).toHaveLength(3);
    expect(again.state().unread).toBe(0);
  });
});
