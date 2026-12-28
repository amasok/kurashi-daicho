// 期限の通知の、端末の側。サーバーとブラウザは偽物。製品は架空のもの
import { dateInJapan } from '@torisetsu/domain/library';
import { describe, expect, it, vi } from 'vitest';
import { DAY, Device, HANAKO, MINE, product, SHARED } from './support/reminder.ts';

describe('宛先', () => {
  it('押すまで許可を求めず、押したら登録して、知らせる日を送る', async () => {
    const device = new Device();
    const reminder = await device.open();
    expect(reminder.state()).toMatchObject({ status: 'ready', on: false, answered: false });
    expect([device.asked, device.made, device.sent.length]).toEqual([0, 0, 0]);

    const turning = reminder.turnOn();
    // 待ってから求めると、断るブラウザがある
    expect(device.asked).toBe(1);
    await turning;
    await device.idle();
    expect(reminder.state()).toMatchObject({ on: true, broken: false, answered: true });
    expect(device.row).toEqual({ endpoint: `${device.host}1`, muted: [] });
    expect(device.sent).toEqual([[MINE, 5, ['2027-03-24']]]);
    // 宛先も日付も、端末にそのまま置かない
    expect([...device.values.values()].join()).not.toMatch(/https|2027/);
  });

  it.each(['default', 'denied'] as const)('許可されなければ入れない: %s', async (answer) => {
    const device = new Device();
    device.answer = answer;
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({
      ...{ on: false, busy: false, permission: answer },
      problem: answer === 'default' ? 'dismissed' : null,
    });
    expect([device.made, device.puts]).toEqual([0, 0]);
  });

  it('知らないサービスの宛先は、サーバーに送らずに捨てる', async () => {
    const device = new Device();
    device.host = 'https://push.example.com/';
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({ on: false, problem: 'unknown-service' });
    expect([device.puts, device.target]).toEqual([0, null]);
  });

  it('サーバーに書けなければ、入れていないことにして、宛先も捨てる', async () => {
    const device = new Device();
    device.refusals.put = 'daily-limit';
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({ on: false, problem: 'daily-limit' });
    expect([device.target, device.kept?.device]).toEqual([null, null]);
  });

  it('端末に覚えられなければ、入れない', async () => {
    const device = new Device();
    device.full = true;
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({ on: false, problem: 'not-kept' });
    expect(device.puts).toBe(0);
  });

  it('変わっていなければ、開き直しても書かない', async () => {
    const device = new Device();
    await device.subscribed();
    const reminder = await device.open();
    expect(reminder.state()).toMatchObject({ on: true, broken: false });
    expect([device.puts, device.made, device.sent.length]).toEqual([1, 1, 1]);
  });

  it('サーバーが宛先を消していたら、新しい宛先で登録し直す。切った保管庫は残す', async () => {
    const device = new Device();
    const first = await device.subscribed();
    first.mute(SHARED, true);
    await device.idle();
    device.row = null;
    const reminder = await device.open();
    // 断られた宛先を使い回すと、また消される
    expect(device.row).toEqual({ endpoint: `${device.host}2`, muted: [SHARED] });
    expect(reminder.state()).toMatchObject({ on: true, broken: false, muted: [SHARED] });
  });

  it('公開鍵が替わったら作り直し、ブラウザが宛先を替えていたら、それを書く', async () => {
    const device = new Device();
    await device.subscribed();
    device.publicKey = 'key-2';
    await device.open();
    expect(device.row?.endpoint).toBe(`${device.host}2`);
    expect(device.target?.publicKey).toBe('key-2');
    device.target = { endpoint: `${device.host}rotated`, publicKey: 'key-2' };
    await device.open();
    expect(device.row?.endpoint).toBe(`${device.host}rotated`);
    expect(device.made).toBe(2);
  });

  it('登録し直せなければ「切れている」にし、上限なら、その日は繰り返さない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.row = null;
    device.refusals.put = 'daily-limit';
    await reminder.refresh();
    expect(reminder.state()).toMatchObject({ on: true, broken: true, problem: 'daily-limit' });
    await reminder.refresh();
    expect(device.puts).toBe(2);
    device.time += DAY;
    delete device.refusals.put;
    await reminder.refresh();
    expect(reminder.state()).toMatchObject({ on: true, broken: false, problem: null });
  });

  it('許可が取り消されていたら、サーバーの宛先を消し、戻ったら登録し直す', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.permission = 'denied';
    await reminder.refresh();
    expect(reminder.state()).toMatchObject({ on: true, broken: true, permission: 'denied' });
    expect(device.row).toBeNull();
    device.permission = 'granted';
    await reminder.refresh();
    expect(reminder.state()).toMatchObject({ on: true, broken: false });
  });

  it('切ると、宛先を捨てて、サーバーからも消す。サーバーに届かなくても、もう届かない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.refusals.remove = 'unreachable';
    await reminder.turnOff();
    expect(reminder.state()).toMatchObject({ on: false, problem: null });
    expect([device.target, device.kept?.device]).toEqual([null, null]);
    // 残った行は、次に開いたときに消す
    delete device.refusals.remove;
    await device.open();
    expect([device.row, device.made]).toEqual([null, 1]);
  });

  it('保管庫を続けて切り替えても、最後のものになる。書けなければ、前に戻す', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    reminder.mute(SHARED, true);
    reminder.mute(MINE, true);
    reminder.mute(SHARED, false);
    expect(reminder.state().muted).toEqual([MINE]);
    await device.idle();
    expect(device.row).toEqual({ endpoint: `${device.host}1`, muted: [MINE] });
    device.refusals.put = 'unreachable';
    reminder.mute(MINE, false);
    await device.idle();
    expect(reminder.state()).toMatchObject({ muted: [MINE], problem: 'unreachable', on: true });
    delete device.refusals.put;
    await device.open();
    expect(device.row?.muted).toEqual([MINE]);
  });

  it('覚えない端末では入れられず、端末に何も置かない', async () => {
    const device = new Device();
    device.wanted.add(MINE);
    const reminder = await device.open({ accountId: 'hanako', remembered: false });
    await reminder.turnOn();
    await device.idle();
    expect(reminder.state()).toMatchObject({ status: 'ready', remembered: false, on: false });
    expect([device.asked, device.made, device.values.size]).toEqual([0, 0, 0]);
    // ほかの端末で受ける人がいれば、知らせる日は送る
    expect(device.sent).toHaveLength(1);
  });

  it('機能が切なら、何もしない', async () => {
    const device = new Device();
    device.publicKey = null;
    const reminder = await device.subscribed();
    expect(reminder.state()).toMatchObject({ status: 'unavailable', on: false });
    expect([device.asked, device.sent.length]).toEqual([0, 0]);
    device.publicKey = 'key-1';
    device.refusals.load = 'closed';
    expect((await device.open()).state().status).toBe('unavailable');
    device.refusals.load = 'unauthenticated';
    expect((await device.open()).state().status).toBe('failed');
    expect(device.sessionsLost).toBe(1);
  });
});

describe('ログアウト', () => {
  it('鍵が端末から消えたら、つながっていなくても宛先を捨てる', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.refusals.remove = device.refusals.load = 'unreachable';
    reminder.close();
    device.remembered = [];
    await reminder.tidy();
    expect([device.target, device.kept]).toEqual([null, null]);
  });

  it('鍵を閉じただけなら残し、次の人が開いたら捨てる', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    reminder.close();
    device.remembered = null;
    await reminder.tidy();
    expect(device.target).not.toBeNull();

    device.remembered = ['taro'];
    device.row = null;
    const next = await device.open({ accountId: 'taro', remembered: true });
    expect(next.state().on).toBe(false);
    expect([device.target, device.row, device.kept?.accountId]).toEqual([null, null, undefined]);
  });

  it('同じ端末に 2 人いても、前の人の宛先を次の人に登録しない', async () => {
    const device = new Device();
    await device.subscribed();
    device.row = null;
    const next = await device.open({ accountId: 'taro', remembered: true });
    expect(next.state().on).toBe(false);
    expect([device.target, device.row]).toEqual([null, null]);
  });
});

describe('知らせる日を送る', () => {
  it('変わったときだけ送る。受け取った番号だけが進んでも送らない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.vaults = [device.vault(MINE, 6, product('2027-03-31'))];
    reminder.deliver();
    await device.idle();
    expect(device.sent).toHaveLength(1);
    device.vaults = [device.vault(MINE, 7, product('2027-04-30'))];
    reminder.deliver();
    reminder.deliver();
    await device.idle();
    expect(device.sent.slice(1)).toEqual([[MINE, 7, ['2027-04-23']]]);
    // 記録のためにサーバーに聞き直さない
    expect(device.loads).toBe(1);
  });

  it('サーバーに並びがなければ、前と同じでも送り直す', async () => {
    const device = new Device();
    await device.subscribed();
    device.current.clear();
    await device.open();
    expect(device.sent).toHaveLength(2);
  });

  it('自分の記録のほうが古ければ送らず、間にほかの端末が送っていれば送り直す', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.current.set(MINE, { generation: 1, change: 8 });
    device.vaults = [device.vault(MINE, 7, product('2027-05-31'))];
    await reminder.refresh();
    await device.idle();
    expect(device.sent).toHaveLength(1);
    // 番号 8 で違う日が送られ、番号 9 で元の日に戻った
    device.vaults = [device.vault(MINE, 9, product('2027-03-31'))];
    reminder.deliver();
    await device.idle();
    expect(device.sent.slice(1)).toEqual([[MINE, 9, ['2027-03-24']]]);
  });

  it('受ける人がいない保管庫の分は送らない', async () => {
    const device = new Device();
    device.vaults.push(device.vault(SHARED, 3, product('2027-06-30')));
    await device.open();
    expect(device.sent).toEqual([]);
    device.wanted.add(SHARED);
    await device.open();
    expect(device.sent.map(([id]) => id)).toEqual([SHARED]);
  });

  it('上限に達したら、その日は送らず、次の日に送る。ほかの保管庫は送る', async () => {
    const device = new Device();
    device.vaults.push(device.vault(SHARED, 3, product('2027-06-30')));
    device.wanted.add(MINE).add(SHARED);
    device.refusals.days = 'daily-limit';
    const reminder = await device.open();
    delete device.refusals.days;
    await reminder.refresh();
    await device.idle();
    expect(device.sent).toEqual([]);
    device.time += DAY;
    await reminder.refresh();
    await device.idle();
    expect(device.sent.map(([id]) => id)).toEqual([MINE, SHARED]);
  });

  it.each(['outdated', 'unreachable'] as const)(
    '断られても繰り返さず、次に聞いたときに送る: %s',
    async (code) => {
      const device = new Device();
      device.wanted.add(MINE);
      device.refusals.days = code;
      const reminder = await device.open();
      const days = vi.fn(device.vaults[0]?.products);
      device.vaults = device.vaults.map((vault) => ({ ...vault, products: days }));
      reminder.deliver();
      await device.idle();
      expect(days).not.toHaveBeenCalled();
      delete device.refusals.days;
      await reminder.refresh();
      await device.idle();
      expect(device.sent).toHaveLength(1);
    },
  );

  it('日付が変わったら、過ぎた日を除いて送り直す', async () => {
    const device = new Device();
    device.vaults = [device.vault(MINE, 5, product('2026-12-29', [1, 0]))];
    const reminder = await device.subscribed();
    expect(device.sent[0]?.[2]).toEqual(['2026-12-28', '2026-12-29']);
    device.time += DAY;
    expect(dateInJapan(device.time)).toBe('2026-12-29');
    await reminder.refresh();
    await device.idle();
    expect(device.sent[1]?.[2]).toEqual(['2026-12-29']);
  });

  it('待つ間にログアウトしたら、送らない', async () => {
    const device = new Device();
    device.wanted.add(MINE);
    const reminder = device.tab();
    reminder.open(HANAKO);
    const refreshing = reminder.refresh();
    reminder.close();
    await refreshing;
    await device.idle();
    expect(device.sent).toEqual([]);
    expect(reminder.state().status).toBe('unknown');
  });
});

it.each(['{', '{"accountId":1}', '{"accountId":"a","sent":{},"device":{"endpoint":1}}'])(
  '端末に覚えたものが壊れていても、ないものとして使う: %s',
  async (text) => {
    const device = new Device();
    device.values.set('torisetsu-reminder', text);
    expect((await device.subscribed()).state().on).toBe(true);
  },
);

describe('リマインダーの合図', () => {
  it('サーバーと Service Worker の両方が扱えるときだけ、受けられると書く', async () => {
    for (const [server, worker] of [
      [false, true],
      [true, false],
    ] as const) {
      const device = new Device();
      device.signals = { server, worker };
      await device.subscribed();
      expect(device.row).toEqual({ endpoint: `${device.host}1`, muted: [] });
    }
    const device = new Device();
    device.signals = { server: true, worker: true };
    await device.subscribed();
    expect(device.row).toMatchObject({ signals: true });
  });

  it('前から入れてある宛先は、作り直さずに 1 度だけ書き直す', async () => {
    const device = new Device();
    await device.subscribed();
    device.signals = { server: true, worker: true };
    await device.open();
    await device.open();
    expect(device.row).toEqual({ endpoint: `${device.host}1`, muted: [], signals: true });
    expect(device.puts).toBe(2);
  });

  it('書き直せなくても、期限の通知は入ったままにする', async () => {
    const device = new Device();
    await device.subscribed();
    device.signals = { server: true, worker: true };
    device.refusals.put = 'rejected';
    const reminder = await device.open();
    expect(reminder.state()).toMatchObject({ on: true, broken: false, problem: null });
    delete device.refusals.put;
    await device.open();
    expect(device.row).toMatchObject({ signals: true });
  });
});

describe('試しの通知', () => {
  it('受け取っている端末でだけ頼み、サーバーには何も送らない', async () => {
    const device = new Device();
    const reminder = await device.open();
    expect(await reminder.tryNotice()).toBe(false);
    expect(device.trials).toBe(0);

    await reminder.turnOn();
    await device.idle();
    const before = [device.loads, device.puts, device.dayCalls];
    expect(await reminder.tryNotice()).toBe(true);
    expect(device.trials).toBe(1);
    expect([device.loads, device.puts, device.dayCalls]).toEqual(before);
  });

  it('通知が切れているか、許可を取り消した端末では、頼まない', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.permission = 'denied';
    reminder.recheck();
    expect(reminder.state()).toMatchObject({ on: true, broken: false });
    expect(await reminder.tryNotice()).toBe(false);

    device.permission = 'granted';
    device.target = null;
    device.refusals.put = 'trouble';
    const again = await device.open();
    expect(again.state()).toMatchObject({ on: true, broken: true, permission: 'granted' });
    expect(await again.tryNotice()).toBe(false);
    expect(device.trials).toBe(0);
  });

  it('Service Worker が答えないか、頼めなければ、false にする', async () => {
    const device = new Device();
    const reminder = await device.subscribed();
    device.trial = () => Promise.resolve(false);
    expect(await reminder.tryNotice()).toBe(false);
    device.trial = () => Promise.reject(new Error('頼めない'));
    expect(await reminder.tryNotice()).toBe(false);
  });
});
