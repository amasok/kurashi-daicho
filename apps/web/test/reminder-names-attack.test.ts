// 期限の名前のスイッチを、連打・2 つのタブ・切り替えの重なり・ログアウトで攻める。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { DAY, Device, MINE, product, SHARED } from './support/reminder.ts';

const DUE = '2027-01-04';
const DAY_OF = '2026-12-28';

const ready = async () => {
  const device = new Device();
  device.vaults = [device.vault(SHARED, 1, product(DUE)), device.vault(MINE, 1, product(DUE))];
  const reminder = await device.subscribed();
  return { device, reminder };
};
const BOTH = [`${SHARED} ${SHARED}-0`, `${MINE} ${MINE}-0`];

describe('期限の名前のスイッチ', () => {
  it.each([
    [7, true],
    [8, false],
  ])('待たずに %i 回押すと、最後の値になる', async (times, expected) => {
    const { device, reminder } = await ready();
    await Promise.all(
      Array.from({ length: times }, (_, each) => reminder.showNames(each % 2 === 0)),
    );
    await device.idle();
    expect(reminder.state().names).toBe(expected);
    expect(device.view?.deadlines?.[DAY_OF]).toEqual(expected ? BOTH : undefined);
  });

  it('切って、すぐ入れ直しても、並びは空にならない', async () => {
    const { device, reminder } = await ready();
    await reminder.showNames(true);
    await device.idle();
    await reminder.showNames(false);
    await reminder.showNames(true);
    await device.idle();
    expect(device.view?.deadlines?.[DAY_OF]).toEqual(BOTH);
  });

  it('保管庫を切るのと同時に入れても、切った保管庫の ID は置かない', async () => {
    const { device, reminder } = await ready();
    reminder.mute(SHARED, true);
    await reminder.showNames(true);
    await device.idle();
    expect(device.view?.deadlines?.[DAY_OF]).toEqual([`${MINE} ${MINE}-0`]);
  });

  it('ほかのタブで切った後は、古いタブが書き直さない', async () => {
    const { device, reminder } = await ready();
    await reminder.showNames(true);
    await device.idle();
    const other = await device.open();
    await other.showNames(false);
    device.vaults = [device.vault(MINE, 2, product(DUE))];
    reminder.deliver();
    await device.idle();
    expect(device.view).not.toHaveProperty('deadlines');
  });

  it('計算の途中で閉じて、行が消えたら、作り直さない', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DUE))];
    const gate = Promise.withResolvers<undefined>();
    const paused = Promise.withResolvers<undefined>();
    let time = device.time;
    const reminder = device.tab({
      // 呼ぶたびに時間が進み、記録ごとに順番を譲る
      now: () => (time += 20),
      pause: () => {
        paused.resolve(undefined);
        return gate.promise;
      },
    });
    reminder.open({ accountId: 'hanako', remembered: true });
    await reminder.refresh();
    await reminder.turnOn();
    const naming = reminder.showNames(true);
    await naming;
    await paused.promise;
    // ログアウト
    device.remembered = [];
    device.view = null;
    reminder.close();
    gate.resolve(undefined);
    await device.idle();
    expect(device.view).toBeNull();
  });

  it('日付をまたぐと、過ぎた日を捨て、90 日目を足す', async () => {
    const device = new Device();
    // 知らせる日は 2027-03-29 (今日から 91 日目)
    device.vaults = [device.vault(MINE, 1, product(DAY_OF, [0]), product('2027-03-29', [0]))];
    const reminder = await device.subscribed();
    await reminder.showNames(true);
    await device.idle();
    expect(Object.keys(device.view?.deadlines ?? {})).toEqual([DAY_OF]);
    device.time += DAY;
    reminder.deliver();
    await device.idle();
    expect(Object.keys(device.view?.deadlines ?? {})).toEqual(['2027-03-29']);
  });

  it('開き直して、記録を受け取る前に日付が変わっても、過ぎた日は残さない', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DAY_OF, [0]), product('2026-12-30', [0]))];
    await (await device.subscribed()).showNames(true);
    await device.idle();
    device.vaults = [];
    device.time += DAY;
    const next = await device.open();
    next.mute(SHARED, true);
    await device.idle();
    expect(Object.keys(device.view?.deadlines ?? {})).toEqual(['2026-12-30']);
  });
});
