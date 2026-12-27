// 記録を外へ移した知らせ (docs/stage-5.md の「保管庫の間で移す」)。名前は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { expect, it } from 'vitest';
import { movedOutEvent, openEvent } from '../src/contexts/household/application/names.ts';
import { noticeText } from '../src/contexts/household/ui/messages.ts';

const newVault = async () => ({
  ...{ id: crypto.randomUUID(), keyVersion: 1 },
  key: await importVaultKey(generateVaultKey()),
});
const common = { kind: 'moved-out', createdAt: 1 } as const;
const stored = (event: Awaited<ReturnType<typeof movedOutEvent>>) => ({
  ...{ ...common, ...event, accountId: 'sora' },
});

it('移した人と記録の名前を、保管庫の鍵で伝える', async () => {
  const vault = await newVault();
  const event = await movedOutEvent(vault, 'そら', '架空のカメラ');
  const opened = await openEvent(vault, stored(event));
  expect(opened).toMatchObject({ name: 'そら', title: '架空のカメラ', role: null });
  const notice = { ...common, ...opened, id: 'x', agent: null, isSelf: false, isNew: true };
  expect(noticeText(notice)).toBe('そらさんが「架空のカメラ」を外へ移しました');
  expect((await openEvent(await newVault(), stored(event))).title).toBeNull();
});

it('長い名前でも、サーバーが受け取る大きさに収め、文字の途中で切らない', async () => {
  const vault = await newVault();
  for (const long of ['\u3042'.repeat(200), '"\\'.repeat(100), 'a' + '\u{1F3A5}'.repeat(100)]) {
    const event = await movedOutEvent(vault, long.slice(0, 40), long);
    // contract の eventContentSchema。版と IV と認証タグの 29 バイトのほかに、512 バイトまで
    expect(event.content.length).toBeLessThanOrEqual(29 + 512);
    expect((await openEvent(vault, stored(event))).title?.isWellFormed()).toBe(true);
  }
});
