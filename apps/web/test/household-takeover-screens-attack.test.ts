// 引き継ぎの段階の境目と、画面の出し分け (docs/takeover.md の「画面」)。名前は架空のもの
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { offerIn } from '../src/contexts/household/application/takeover.ts';
import type { Household, HouseholdState } from '../src/contexts/household/application/state.ts';
import { HouseholdBar } from '../src/contexts/household/ui/bars.tsx';
import { SuccessorSection } from '../src/contexts/household/ui/owner-notes.tsx';
import { SuccessorScreen, TakeoverScreen } from '../src/contexts/household/ui/takeover.tsx';
import { choose, DAY, family, waitForTakeover } from './support/family.ts';

const NOW = 1_800_000_000_000;

describe('申し出の段階の境目', () => {
  const at = (takeover: { id: string | null; readyAt: number | null }, now: number) =>
    offerIn({ takeover: { requestedAt: NOW, ...takeover } }, 0, now);
  const readyAt = NOW + 30 * DAY;

  it.each([
    ['送る前の 7 日の直前', { id: 'a', readyAt: null }, NOW + 7 * DAY - 1, 'notifying', null],
    ['送れないまま 7 日ちょうど', { id: 'a', readyAt: null }, NOW + 7 * DAY, 'unsent', null],
    ['替えられる日の直前', { id: 'a', readyAt }, readyAt - 1, 'waiting', readyAt],
    ['替えられる日ちょうど', { id: 'a', readyAt }, readyAt, 'ready', readyAt + 30 * DAY],
    ['期限の直前', { id: 'a', readyAt }, readyAt + 30 * DAY - 1, 'ready', readyAt + 30 * DAY],
    ['期限ちょうど', { id: 'a', readyAt }, readyAt + 30 * DAY, 'expired', null],
    [
      '取りやめ、7 日の直前',
      { id: null, readyAt: null },
      NOW + 7 * DAY - 1,
      'cancelled',
      NOW + 7 * DAY,
    ],
    ['取りやめ、7 日ちょうど', { id: null, readyAt: null }, NOW + 7 * DAY, 'cancelled', null],
    ['端末の時計が遅れている', { id: 'a', readyAt }, NOW - 365 * DAY, 'waiting', readyAt],
  ] as const)('%s', (_, takeover, now, step, until) => {
    expect(at(takeover, now)).toMatchObject({ step, at: until });
  });

  it('申し出た日時まで見ていれば、新しい知らせではない', () => {
    const takeover = { id: null, requestedAt: NOW, readyAt: null };
    expect(offerIn({ takeover }, NOW - 1, NOW)?.isNew).toBe(true);
    expect(offerIn({ takeover }, NOW, NOW)?.isNew).toBe(false);
  });
});

const nothing = () => undefined;

const section = (household: Household, enabled = true) =>
  renderToStaticMarkup(
    createElement(SuccessorSection, { household, enabled, onChoose: nothing, onTakeOver: nothing }),
  );

const screenProps = (household: Household) => ({
  households: { prepare: nothing },
  state: { problem: null } as unknown as HouseholdState,
  ...{ blocked: null, busy: false, onBack: nothing, onSubmit: nothing, household },
});

const render = (component: unknown, props: object) =>
  renderToStaticMarkup(createElement(component as FunctionComponent<object>, props));

const takeoverScreen = (household: Household, enabled = true) =>
  render(TakeoverScreen, {
    ...screenProps(household),
    ...{ successor: household.successor, enabled, showsAgents: false },
  });

const buttonOf = (html: string, text: string) =>
  new RegExp(`<button[^>]*>${text}</button>`).exec(html)?.[0];

describe('画面の出し分け', () => {
  async function chosen() {
    const made = await family();
    await choose(made.aoi, made.sora);
    await made.sora.refresh();
    await made.umi.refresh();
    return made;
  }

  it('機能が切のとき、新しく選べず、取り消しは押せる。申し出るボタンは出さない', async () => {
    const { aoi, sora } = await chosen();
    const screen = render(SuccessorScreen, { ...screenProps(aoi.household), enabled: false });
    expect(buttonOf(screen, 'この人を選ぶ')).toBeUndefined();
    expect(buttonOf(screen, '選んだことを取り消す')).toContain('aria-disabled="false"');
    expect(screen).toContain('いまは、新しく選べません。取り消すことはできます。');
    expect(section(sora.household, false)).not.toContain('<button');
    expect(buttonOf(takeoverScreen(sora.household, false), '引き継ぎを申し出る')).toContain(
      'aria-disabled="true"',
    );
  });

  it('機能が切で選んでいないオーナーと、1 人だけの保管庫には、出さない', async () => {
    const { aoi } = await family();
    expect(section(aoi.household, false)).toBe('');
    const [self] = aoi.household.members;
    expect(section({ ...aoi.household, members: self ? [self] : [] })).toBe('');
  });

  it('オーナーがいないとき、選んでいなければ引き継げないことを伝え、選ばれていればメールなしの文にする', async () => {
    const { server, aoi, sora, umi, home } = await family();
    server.loseOwner(home);
    await umi.refresh();
    expect(section(umi.household)).toContain('あとを頼む人が選ばれていなかったので');
    expect(aoi.household.successor).toBeNull();

    const second = await chosen();
    second.server.loseOwner(second.home);
    await second.sora.refresh();
    await second.umi.refresh();
    expect(section(second.umi.household)).toContain('あとを頼む人：そらさん');
    const screen = takeoverScreen(second.sora.household);
    expect(screen).toContain('7 日たつと、オーナーになれます');
    expect(screen).not.toContain('オーナーにメールで知らせます');
    await sora.refresh();
  });

  it.each([
    ['cancelled', NOW, 'オーナーが開いたので、取りやめになりました。'],
    ['unsent', null, 'オーナーに知らせを送れませんでした。'],
    ['expired', null, '期限が切れました。'],
  ] as const)('終わった申し出 (%s) を、保管庫の画面でも伝える', async (step, at, text) => {
    const { sora } = await chosen();
    const offer = { id: null, step, at, isNew: false };
    expect(section({ ...sora.household, offer })).toContain(text);
  });

  it('機能が切の間は、帯を出さず、いまは進められないと伝える', async () => {
    const { server, home, sora } = await chosen();
    await waitForTakeover(server, home, sora);
    server.enabled = false;
    await sora.refresh();
    const state = sora.households.state();
    expect(render(HouseholdBar, { state, hidden: false, action: () => null })).not.toContain(
      'オーナーになれます',
    );
    expect(section(sora.household, false)).toContain('いまは、引き継ぎを進められません。');
  });

  it('名簿にいない人がいれば、オーナーになるボタンは押せない', async () => {
    const { server, sora, home } = await chosen();
    await waitForTakeover(server, home, sora);
    expect(buttonOf(takeoverScreen(sora.household), 'オーナーになる')).toContain(
      'aria-disabled="false"',
    );
    server.tamper = (it) => {
      const [first] = it.members;
      if (!first) return it;
      return { ...it, members: [...it.members, { ...first, accountId: crypto.randomUUID() }] };
    };
    await sora.refresh();
    const screen = takeoverScreen(sora.household);
    expect(buttonOf(screen, 'オーナーになる')).toContain('aria-disabled="true"');
    expect(screen).toContain('オーナーの名簿にいないので');
  });

  it('帯は、選ばれた人に「オーナーになれます」、オーナーに取りやめを 1 度伝える', async () => {
    const { server, aoi, sora, umi, home } = await chosen();
    await waitForTakeover(server, home, sora);
    const bar = (tab: typeof aoi) =>
      render(HouseholdBar, { state: tab.households.state(), hidden: false, action: () => null });
    expect(bar(sora)).toContain('オーナーになれます');
    await umi.refresh();
    expect(bar(umi)).not.toContain('オーナー');
    await aoi.refresh();
    expect(bar(aoi)).toContain('そらさんの引き継ぎの申し出は、取りやめになりました');
    await aoi.notices();
    await aoi.households.markSeen();
    await aoi.refresh();
    expect(bar(aoi)).not.toContain('取りやめ');
  });
});
