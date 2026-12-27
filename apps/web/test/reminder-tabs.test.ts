import { describe, expect, it } from 'vitest';
import { Device, HANAKO, MINE, product, SHARED } from './support/reminder.ts';

describe('保管庫の切り替えが重なったとき', () => {
  it('聞いている間に切った保管庫は、画面でも切れたまま。続けて切っても、両方残る', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    const gate = device.hold('load');
    const refreshing = reminder.refresh();
    await gate.reached;
    reminder.mute(SHARED, true);
    gate.release();
    await refreshing;
    expect(reminder.state().muted).toEqual([SHARED]);
    await device.idle();
    expect(device.row?.muted).toEqual([SHARED]);
    expect(reminder.state().muted).toEqual([SHARED]);

    reminder.mute(MINE, true);
    await device.idle();
    expect(device.row?.muted).toEqual([SHARED, MINE]);
  });

  it('別のタブで切った保管庫を、こちらのタブの切り替えが入れ直さない', async () => {
    const device = new Device();
    await device.subscribed();
    const [a, b] = [await device.open(), await device.open()];
    a.mute(SHARED, true);
    await device.idle();
    b.mute(MINE, true);
    await device.idle();
    expect(device.row?.muted).toEqual([SHARED, MINE]);
    expect(b.state().muted).toEqual([SHARED, MINE]);
  });
});

describe('知らせる日を書くのは、1 つの記録に 1 回', () => {
  it('2 つのタブが同時に開いたとき', async () => {
    const device = new Device();
    await device.subscribed();
    device.current.clear();
    const before = device.dayCalls;
    const tabs = [device.tab(), device.tab()];
    for (const tab of tabs) tab.open(HANAKO);
    await Promise.all(tabs.map((tab) => tab.refresh()));
    await device.idle();
    expect(device.dayCalls - before).toBe(1);
  });

  it('2 つのタブで記録が変わったとき。その次に、日の変わらない記録が届いても書かない', async () => {
    const device = new Device();
    await device.subscribed();
    const tabs = [await device.open(), await device.open()];
    const before = device.dayCalls;
    for (const change of [7, 8]) {
      device.vaults = [device.vault(MINE, change, product('2027-04-30'))];
      for (const tab of tabs) tab.deliver();
      await device.idle();
    }
    expect(device.dayCalls - before).toBe(1);
  });

  it('ほかの端末が同じ番号で送ってあれば、印だけを合わせ、次に変わったら送る', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    const before = device.dayCalls;
    // ほかの端末が、番号 7 の記録から送った
    device.vaults = [device.vault(MINE, 7, product('2027-04-30'))];
    device.current.set(MINE, { generation: 1, change: 7 });
    await reminder.refresh();
    await device.idle();
    expect(device.dayCalls).toBe(before);
    expect(device.kept?.sent[MINE]?.change).toBe(7);

    device.vaults = [device.vault(MINE, 8, product('2027-05-31'))];
    reminder.deliver();
    await device.idle();
    expect(device.sent.at(-1)).toEqual([MINE, 8, ['2027-05-24']]);
  });

  it('世代が違えば、番号が同じでも送る', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    const before = device.dayCalls;
    device.vaults = [{ ...device.vault(MINE, 7, product('2027-04-30')), generation: 2 }];
    device.current.set(MINE, { generation: 1, change: 7 });
    await reminder.refresh();
    await device.idle();
    expect(device.dayCalls - before).toBe(1);
  });
});
