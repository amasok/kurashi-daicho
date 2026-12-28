// 通知に期限の名前を出すために、端末に置く並び (push-view)。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { DAY, Device, MINE, product, SHARED } from './support/reminder.ts';

const DUE = '2027-01-04';
const DAY_OF = '2026-12-28';

describe('期限の名前', () => {
  it('初めは出さず、記録の ID も置かない。切った保管庫は置く', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DUE))];
    const reminder = await device.subscribed();
    expect(reminder.state().names).toBe(false);
    reminder.mute(SHARED, true);
    await device.idle();
    expect(device.view).toEqual({
      ...{ accountId: 'hanako', enabled: false, done: {}, unsent: {} },
      muted: [SHARED],
    });
  });

  it('入れると、90 日先までの日ごとに ID を置き、切ると消す。ほかの行は変えない', async () => {
    const device = new Device();
    const far = product('2027-12-31', [0]);
    device.vaults = [device.vault(MINE, 1, product(DUE, [7, 0]), far, product(DUE))];
    const reminder = await device.subscribed();
    device.view = { ...device.view, done: { a: 1 }, unsent: { b: 2 } } as typeof device.view;
    await reminder.showNames(true);
    await device.idle();
    expect(reminder.state().names).toBe(true);
    expect(device.view).toMatchObject({ done: { a: 1 }, unsent: { b: 2 }, muted: [] });
    expect(device.view?.deadlines).toEqual({
      [DAY_OF]: [`${MINE} ${MINE}-0`, `${MINE} ${MINE}-2`],
      [DUE]: [`${MINE} ${MINE}-0`],
    });
    await reminder.showNames(false);
    expect(device.view).not.toHaveProperty('deadlines');
  });

  it('1 日に 4 つまで。切った保管庫の分は消し、戻すと、また置く', async () => {
    const device = new Device();
    const many = [1, 2, 3, 4, 5].map(() => product(DUE));
    device.vaults = [device.vault(SHARED, 1, ...many), device.vault(MINE, 1, product(DUE))];
    const reminder = await device.subscribed();
    await reminder.showNames(true);
    await device.idle();
    const index = () => device.view?.deadlines?.[DAY_OF];
    expect(index()).toEqual([0, 1, 2, 3].map((each) => `${SHARED} ${SHARED}-${String(each)}`));
    reminder.mute(SHARED, true);
    await device.idle();
    expect(index()).toEqual([`${MINE} ${MINE}-0`]);
    reminder.mute(SHARED, false);
    await device.idle();
    expect(index()).toHaveLength(4);
  });

  it('抜けた保管庫の ID が、ほかの保管庫の枠をふさがない', async () => {
    const device = new Device();
    const many = [1, 2, 3, 4].map(() => product(DUE));
    device.vaults = [device.vault(SHARED, 1, ...many), device.vault(MINE, 1, product(DUE))];
    const reminder = await device.subscribed();
    await reminder.showNames(true);
    await device.idle();
    device.vaults = device.vaults.slice(1);
    reminder.deliver();
    await device.idle();
    expect(device.view?.deadlines?.[DAY_OF]?.[0]).toBe(`${MINE} ${MINE}-0`);
  });

  it('記録か日付が変わったときだけ、計算し直して書く', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DUE))];
    const reminder = await device.subscribed();
    await reminder.showNames(true);
    await device.idle();
    const writes = device.viewWrites;
    reminder.deliver();
    await device.idle();
    expect(device.viewWrites).toBe(writes);
    device.vaults = [device.vault(MINE, 2, product('2027-01-05'))];
    reminder.deliver();
    await device.idle();
    expect(Object.keys(device.view?.deadlines ?? {})).toEqual(['2026-12-29']);
    device.time += 2 * DAY;
    reminder.deliver();
    await device.idle();
    expect(device.view?.deadlines).toEqual({});
  });

  it('開き直しても続き、まだ受け取っていない保管庫の分は残す', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DUE))];
    await (await device.subscribed()).showNames(true);
    await device.idle();
    const before = device.view?.deadlines;
    device.vaults = [];
    const next = await device.open();
    expect(next.state().names).toBe(true);
    expect(device.view?.deadlines).toEqual(before);
  });

  it('知らせるのをやめると、ID も消す。鍵がなければ、入れられない', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 1, product(DUE))];
    const reminder = await device.subscribed();
    await reminder.showNames(true);
    await device.idle();
    await reminder.turnOff();
    await device.idle();
    expect(device.view).not.toHaveProperty('deadlines');
    expect(reminder.state().names).toBe(false);
    await reminder.showNames(true);
    expect(reminder.state().names).toBe(false);

    const locked = await device.subscribed();
    device.remembered = [];
    await locked.showNames(true);
    expect(locked.state()).toMatchObject({ names: false, problem: 'not-kept' });
  });
});
