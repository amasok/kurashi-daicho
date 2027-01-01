// オーナーの引き継ぎ (docs/takeover.md の「終わりの条件」)。名前は架空のもの
import { MAX_OWNED_HOUSEHOLDS, TAKEOVER } from '@torisetsu/domain/household';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { captureMail, count, dump, expectError } from './support/client.ts';
import { agree, newCompletion, sendCompletion } from './support/handover.ts';
import { admit, emailOf, invitesOf, Person, setUp, SHARED } from './support/household.ts';
import { Agent } from './support/mcp.ts';
import { REMINDER } from './support/reminder.ts';
import { newToken, TOKENS } from './support/agent.ts';
import { beforeBatch } from './support/interrupt.ts';
import { DAY, enter, runDaily, subjects, unlock } from './support/reset.ts';
import {
  choose,
  hostRow,
  makeReady,
  newChoice,
  newNamedRemoval,
  newNamedRoster,
  newOffer,
  newTakeover,
  noteSuccessor,
  offer,
  rosterOf,
  sendChoice,
  sendOffer,
  sendTakeover,
  setUpFamily,
  takeoverOf,
  witness,
} from './support/takeover.ts';

const REQUESTED = 'くらし台帳で、オーナーの引き継ぎの申し出がありました';
const TAKEN = 'くらし台帳で、オーナーが引き継がれました';
const NONE = { successor_id: null, takeover_id: null, takeover_at: null, takeover_ready_at: null };
const detach = (person: Person, at: number) =>
  env.DB.prepare("UPDATE accounts SET detached_at = ?2, detached_by = 'reset' WHERE id = ?1")
    .bind(person.id, at)
    .run();
/** 作り直してから 30 日たった、次の片付けで消えるアカウントにする */
const expire = (person: Person) => detach(person, 1);
const ownList = (person: Person) => person.browser.get(SHARED);
const requested = (sent: Parameters<typeof subjects>[0]) =>
  subjects(sent).filter((subject) => subject === REQUESTED).length;

describe('あとを頼む人を選ぶ', () => {
  it('全員が、選ばれた人を、オーナーの印のある名簿から読む', async () => {
    const { owner, heir, others, everyone } = await setUpFamily(4);
    expect(await hostRow(owner.vault)).toMatchObject({ ...NONE, successor_id: heir.id });
    for (const person of everyone) {
      const { successor, takeover } = await person.shared();
      expect({ successor, takeover }).toEqual({ successor: heir.id, takeover: null });
      const roster = await rosterOf(person);
      expect(roster.successor).toMatchObject({ account: heir.id, name: heir.name });
      expect(roster.members.map(({ name }) => name)).toEqual(everyone.map(({ name }) => name));
    }
    // 取り消すと、名簿からも消える。もう選んでいなければ、何も書かない
    await choose(owner, everyone);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
    expect((await rosterOf(others[0] as Person)).successor).toBeUndefined();
    const again = await newChoice(owner, everyone);
    const before = await dump();
    expect((await sendChoice(owner, again)).status).toBe(204);
    expect(await dump()).toBe(before);
  });

  it('選べるのはオーナーだけで、相手は、編集できるほかのメンバーだけ', async () => {
    const { server, owner, heir, others, everyone } = await setUpFamily(4);
    const [viewer, outsider] = [others[0] as Person, others[1] as Person];
    const lowering = await owner.newRole(viewer, 'view');
    expect((await owner.sendRole(viewer, lowering)).status).toBe(204);
    await owner.remove(outsider);
    const staying = [owner, heir, viewer];
    await choose(owner, staying, heir);
    const before = await dump();
    for (const person of [viewer, outsider]) {
      const body = await newChoice(owner, everyone, person);
      await expectError(await sendChoice(owner, body), 409, 'household_changed');
    }
    // 端末の関数が断る、オーナー自身も
    const body = await newChoice(owner, staying, heir);
    const own = { ...body, accountId: owner.id, roster: { ...body.roster, successor: owner.id } };
    await expectError(await sendChoice(owner, own), 409, 'household_changed');
    expect((await sendChoice(heir, { ...body, authKey: heir.authKey })).status).toBe(403);
    expect((await sendChoice(owner, { ...body, authKey: heir.authKey })).status).toBe(403);
    expect((await sendChoice(outsider, { ...body, authKey: outsider.authKey })).status).toBe(404);
    const older = { ...body, roster: { ...body.roster, version: body.roster.version - 1 } };
    await expectError(await sendChoice(owner, older), 409, 'household_changed');
    const keyVersion = body.keyVersion - 1;
    await expectError(await sendChoice(owner, { ...body, keyVersion }), 409, 'vault_key_changed');
    // スイッチを切っている間は、取り消しだけができる
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect((await sendChoice(owner, body)).status).toBe(404);
    expect(await dump()).toBe(before);
    expect((await sendChoice(owner, await newChoice(owner, staying))).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
  });

  it('人が増えても、外しても、オーナーが書き写せば続き、後から入った人も確かめられる', async () => {
    const { server, owner, heir, others, everyone } = await setUpFamily(3);
    const sent = captureMail();
    const late = await Person.register(server, sent, 7);
    const invite = await owner.invite();
    await late.join(invite);
    const now = [...everyone, late];
    const approval = await owner.newApproval(invite.id);
    const roster = await newNamedRoster(owner, now, heir);
    expect((await owner.sendApproval(invite.id, { ...approval, roster })).status).toBe(204);
    late.vault = owner.vault;
    expect((await rosterOf(late)).successor?.account).toBe(heir.id);

    const staying = [owner, heir, late];
    const removal = await newNamedRemoval(owner, staying, [others[0] as Person], heir);
    expect((await owner.sendRemoval(removal)).status).toBe(204);
    expect((await hostRow(owner.vault)).successor_id).toBe(heir.id);

    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(204);
    for (const person of staying) {
      expect((await witness(person)).manager).toMatchObject({ account: heir.id, name: heir.name });
    }
  });

  it('1 つ前の画面が名簿を書くか、名簿なしで鍵を入れ替えると、選んだことが消える', async () => {
    const { sent, server, owner, heir, everyone } = await setUpFamily(3);
    await offer(heir);
    // 前の画面は、選んだ人を書かない名簿と一緒に招く
    const visitor = await Person.register(server, sent, 7);
    await visitor.create();
    const invitation = await owner.newDirectInvite(visitor);
    expect(invitation.roster).not.toHaveProperty('successor');
    expect((await owner.sendDirectInvite(invitation)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
    await owner.endDirectInvite(owner.vault, invitation.id, { replaceKey: true });

    await choose(owner, everyone, heir);
    await owner.remove();
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
  });

  it('選ばれた人を下げる・外す・本人が抜けると消え、ほかの人が抜けても続く', async () => {
    const { owner, heir, others, everyone } = await setUpFamily(4);
    const [other, last] = others as [Person, Person];
    await offer(heir);
    expect((await last.leave(await last.newLeave())).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({
      successor_id: heir.id,
      takeover_id: expect.any(String) as string,
    });
    await owner.setRole(heir, 'view');
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
    await owner.setRole(heir, 'edit');
    await owner.remove();

    const staying = everyone.filter((person) => person !== last);
    await choose(owner, staying, heir);
    // 外す人を、名簿に残しても断る
    const kept = await newNamedRemoval(owner, staying, [heir], heir);
    expect((await owner.sendRemoval(kept)).status).toBe(400);
    const left = [owner, other];
    const removal = await newNamedRemoval(owner, left, [heir]);
    expect((await owner.sendRemoval(removal)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);

    await choose(owner, left, other);
    await offer(other);
    expect((await other.leave(await other.newLeave())).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
  });

  it('譲ると、選んだことも申し出も消える', async () => {
    const { owner, heir, others, everyone } = await setUpFamily(3);
    await offer(heir);
    const other = others[0] as Person;
    const completion = await newCompletion(owner, other, await agree(owner, other), everyone);
    expect((await sendCompletion(owner, completion)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: other.id, ...NONE });
  });

  it('確かめ直しの要る間は、選ぶことも、申し出ることも、替えることもできない', async () => {
    const { server, owner, heir, everyone } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const [takeover, again] = [await newTakeover(heir, id), await newOffer(heir)];
    await env.DB.prepare('UPDATE households SET check_due = 1').run();
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    await env.DB.prepare('UPDATE households SET takeover_id = NULL, takeover_at = NULL').run();
    expect((await sendOffer(heir, again)).status).toBe(404);
    expect((await sendChoice(owner, await newChoice(owner, everyone, heir))).status).toBe(409);
    // 確かめ直しの名簿に、書き写せない。書き写さなければ、消える
    const copied = await newNamedRemoval(owner, everyone, [], heir);
    expect((await owner.sendRemoval(copied)).status).toBe(409);
    const removal = await newNamedRemoval(owner, everyone, []);
    expect((await owner.sendRemoval(removal)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject(NONE);
    await choose(owner, everyone, heir);
  });
});

describe('申し出る', () => {
  it('選ばれた人が申し出ると、オーナーにメールが届き、送れた日から 30 日を数える', async () => {
    const { sent, server, owner, heir, others } = await setUpFamily(3);
    const body = await newOffer(heir);
    expect((await sendOffer(heir, body)).status).toBe(204);
    const ready = server.time + TAKEOVER.wait;
    expect(await hostRow(owner.vault)).toMatchObject({
      takeover_id: body.id,
      takeover_at: server.time,
      takeover_ready_at: ready,
    });
    expect(subjects(sent).at(-1)).toBe(REQUESTED);
    expect(sent.at(-1)?.to).toBe(emailOf(0));
    expect(await count('notices')).toBe(0);
    for (const person of [heir, others[0] as Person]) {
      const { takeover } = await person.shared();
      expect(takeover).toEqual({ id: body.id, requestedAt: server.time, readyAt: ready });
    }
    expect((await heir.events()).map(({ kind }) => kind)).toContain('takeover-requested');

    // 送り直しても、2 通めは送らない
    const before = await dump();
    expect((await sendOffer(heir, body)).status).toBe(204);
    expect((await sendOffer(heir, await newOffer(heir))).status).toBe(409);
    expect(await dump()).toBe(before);
    expect(requested(sent)).toBe(1);
  });

  it('選ばれていない人・選び直された人・違う authKey・外の人・スイッチを切った間は断る', async () => {
    const { sent, server, owner, heir, others, everyone } = await setUpFamily(4);
    const other = others[0] as Person;
    const outsider = await Person.register(server, sent, 8);
    const body = await newOffer(heir);
    const before = await dump();
    for (const person of [owner, other]) {
      expect((await sendOffer(person, await newOffer(person))).status).toBe(403);
    }
    const forged = { ...body, authKey: other.authKey };
    expect((await sendOffer(heir, forged)).status).toBe(403);
    const foreign = { ...body, authKey: outsider.authKey };
    expect((await sendOffer(outsider, foreign, owner.vault)).status).toBe(404);
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect((await sendOffer(heir, body)).status).toBe(404);
    server.env.HOUSEHOLD_ENABLED = 'true';
    expect(await dump()).toBe(before);
    await choose(owner, everyone, other);
    expect((await sendOffer(heir, body)).status).toBe(403);
    expect(requested(sent)).toBe(0);
  });

  it('1 つ前のコードが名簿を書き直していたら、残った successor_id では申し出られない', async () => {
    const { sent, owner, heir } = await setUpFamily(3);
    // 1 つ前のコードは、選んだ人を知らずに、名簿の列を書き替える
    await env.DB.prepare("UPDATE households SET roster = json_remove(roster, '$.successor')").run();
    expect((await hostRow(owner.vault)).successor_id).toBe(heir.id);
    expect((await sendOffer(heir, await newOffer(heir))).status).toBe(409);
    expect(requested(sent)).toBe(0);
  });

  it('権限を下げて消えた後に取り消すと、名簿からも消える', async () => {
    const { owner, heir, everyone } = await setUpFamily(3);
    await owner.setRole(heir, 'view');
    expect((await rosterOf(owner)).successor?.account).toBe(heir.id);
    await choose(owner, everyone);
    // オーナーの分の印は、選んでいる間だけ
    expect((await rosterOf(heir)).successor).toBeUndefined();
  });

  it('名簿が、いまの鍵の版のものでなければ断る', async () => {
    const { owner, heir } = await setUpFamily(3);
    const body = await newOffer(heir);
    await env.DB.prepare(
      "UPDATE households SET roster = json_set(roster, '$.keyVersion', 9) WHERE vault_id = ?",
    )
      .bind(owner.vault)
      .run();
    expect((await sendOffer(heir, body)).status).toBe(409);
    await env.DB.prepare(
      "UPDATE households SET roster = json_set(roster, '$.keyVersion', 1, '$.term', 9)",
    ).run();
    expect((await sendOffer(heir, body)).status).toBe(409);
  });

  it('メールを送れるまで待つ日数は始まらず、7 日送れなければ終わる', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    captureMail(() => new Response(null, { status: 500 }));
    const id = await offer(heir);
    const start = server.time;
    expect(await hostRow(owner.vault)).toMatchObject({ takeover_id: id, takeover_ready_at: null });
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(404);
    await runDaily(server, start + 3 * DAY);
    expect((await hostRow(owner.vault)).takeover_ready_at).toBeNull();
    // 送れた日から数える
    const sent = captureMail();
    await runDaily(server, start + 6 * DAY);
    expect(requested(sent)).toBe(1);
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(start + 36 * DAY);

    await env.DB.prepare('UPDATE households SET takeover_ready_at = NULL').run();
    await runDaily(server, start + 7 * DAY - 1);
    expect((await hostRow(owner.vault)).takeover_id).toBe(id);
    await runDaily(server, start + 7 * DAY);
    expect(await hostRow(owner.vault)).toMatchObject({ ...NONE, successor_id: heir.id });
  });

  it('使える人から外れたオーナーにも届く。ほかの知らせは送らない', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3);
    server.env.EMAIL_RECIPIENT_ALLOWLIST = [emailOf(1), emailOf(2)].join();
    await offer(heir);
    expect(subjects(sent).at(-1)).toBe(REQUESTED);
    expect(sent.at(-1)?.to).toBe(emailOf(0));
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(server.time + TAKEOVER.wait);
  });

  it('オーナーのアカウントがもうなければ、メールなしで、7 日待つ', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3);
    await expire(owner);
    await runDaily(server);
    expect(await hostRow(owner.vault)).toMatchObject({
      ...{ ...NONE, manager_id: null, successor_id: heir.id },
    });
    const id = await offer(heir);
    expect(requested(sent)).toBe(0);
    const ready = server.time + 7 * DAY;
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(ready);
    const takeover = await newTakeover(heir, id);
    server.time = ready - 1;
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    server.time = ready;
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect((await hostRow(owner.vault)).manager_id).toBe(heir.id);
    expect((await heir.shared()).needsNewKey).toBe(true);
  });

  it.each([
    ['待ち始めてすぐなら、消えた日から 7 日後', 0, 7],
    ['あと 3 日なら、はじめの日のまま', 27, 3],
  ])('待つ間にオーナーのアカウントが消えたとき: %s', async (_, waited, remaining) => {
    const { server, owner, heir } = await setUpFamily(3);
    await offer(heir);
    const now = server.time + waited * DAY;
    await expire(owner);
    await runDaily(server, now);
    expect(await hostRow(owner.vault)).toMatchObject({
      manager_id: null,
      takeover_ready_at: now + remaining * DAY,
    });
  });

  it('メールを送る前にオーナーのアカウントが消えても、7 日後に替えられる', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    captureMail(() => new Response(null, { status: 500 }));
    await offer(heir);
    await expire(owner);
    await runDaily(server);
    expect((await hostRow(owner.vault)).takeover_ready_at).toBe(server.time + 7 * DAY);
  });

  it('選ばれた人のアカウントが消えると、申し出も消える', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    await offer(heir);
    await expire(heir);
    await runDaily(server);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: owner.id, ...NONE });
  });
});

describe('オーナーが取りやめにする', () => {
  it('オーナーのエージェントと、通知の要求では消えない', async () => {
    const { owner, heir } = await setUpFamily(3);
    const { text, body } = await newToken(owner.account);
    expect((await owner.browser.post(TOKENS, body)).status).toBe(204);
    const id = await offer(heir);
    await new Agent(owner.browser.server, text).read('find_products', {});
    expect((await owner.browser.get(REMINDER)).status).toBe(200);
    expect((await hostRow(owner.vault)).takeover_id).toBe(id);
  });

  it('オーナーが開くと消え、7 日はもう一度申し出られない。伝言は 1 つもできていない', async () => {
    const { sent, server, owner, heir, others } = await setUpFamily(3);
    const id = await offer(heir);
    const start = server.time;
    // ほかの人が開いても、同じ申し出のまま
    for (const person of [heir, others[0] as Person]) await ownList(person);
    expect((await owner.browser.get(`${SHARED}/${owner.vault}/events`)).status).toBe(200);
    expect((await hostRow(owner.vault)).takeover_id).toBe(id);
    const takeover = await newTakeover(heir, id);

    expect((await owner.shared()).takeover).toEqual({
      ...{ id: null, requestedAt: start, readyAt: null },
    });
    expect(await hostRow(owner.vault)).toMatchObject({
      ...{ successor_id: heir.id, takeover_id: null, takeover_at: start, takeover_ready_at: null },
    });
    server.time = start + TAKEOVER.wait;
    await env.DB.prepare('UPDATE sessions SET expires_at = expires_at + 1e12').run();
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    expect(await count('household_handovers')).toBe(0);

    server.time = start + 7 * DAY - 1;
    expect((await sendOffer(heir, await newOffer(heir))).status).toBe(409);
    server.time = start + 7 * DAY;
    await offer(heir);
    expect(requested(sent)).toBe(2);
  });

  it('申し出がなければ、読むだけで 1 行も書かない', async () => {
    const { owner } = await setUpFamily(3);
    const before = await dump();
    await ownList(owner);
    expect(await dump()).toBe(before);
  });

  it('まだ送れていないメールの行も消え、後から送らない', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    captureMail(() => new Response(null, { status: 500 }));
    await offer(heir);
    expect(await count('notices')).toBe(1);
    await ownList(owner);
    expect(await count('notices')).toBe(0);
    const sent = captureMail();
    await runDaily(server);
    expect(requested(sent)).toBe(0);
  });

  it('作り直しで切り離したアカウントの、前の端末で開いても消える。応答は 403', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    await detach(owner, server.time);
    await offer(heir);
    await expectError(await ownList(owner), 403, 'forbidden');
    expect((await hostRow(owner.vault)).takeover_id).toBeNull();
  });

  it('メールのコードで入っただけの、鍵を開いていない端末では消えない', async () => {
    const { sent, server, owner, heir } = await setUpFamily(3);
    const id = await offer(heir);
    server.time += 10 * 60_000;
    const browser = await enter(server, sent, emailOf(0));
    expect((await browser.get(SHARED)).status).toBe(403);
    expect((await hostRow(owner.vault)).takeover_id).toBe(id);
    await unlock(browser, owner.account);
    expect((await browser.get(SHARED)).status).toBe(200);
    expect((await hostRow(owner.vault)).takeover_id).toBeNull();
  });

  it('読んでから消すまでに替わっていたら、読み直して返す', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const settle = beforeBatch(server, /^delete from "notices"/i, () =>
      sendTakeover(heir, takeover),
    );
    const { managerId, takeover: left } = await owner.shared();
    settle();
    expect({ managerId, left }).toEqual({ managerId: heir.id, left: null });
    expect((await witness(owner)).manager.account).toBe(heir.id);
  });

  it('替える要求を確かめている間に開いても、片方だけが効く', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const settle = beforeBatch(server, /insert into "household_handovers"/i, () => ownList(owner));
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    const after = settle();
    expect(await dump()).toBe(after);
    expect((await hostRow(owner.vault)).manager_id).toBe(owner.id);
  });

  it('開いたままの画面から、ほかの人の権限を下げても、選び直しても取りやめになる', async () => {
    const { owner, heir, others, everyone } = await setUpFamily(3);
    const other = others[0] as Person;
    // 端末は、要求を作るときにも一覧を読むので、先に作っておく
    const role = await owner.newRole(other, 'view');
    await offer(heir);
    expect((await owner.sendRole(other, role)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({
      successor_id: heir.id,
      takeover_id: null,
    });
    await owner.setRole(other, 'edit');
    await env.DB.prepare('UPDATE households SET takeover_at = NULL').run();
    const choice = await newChoice(owner, everyone, other);
    await offer(heir);
    expect((await sendChoice(owner, choice)).status).toBe(204);
    // 違う人に替えたら、その人を待たせない
    expect(await hostRow(owner.vault)).toMatchObject({ ...NONE, successor_id: other.id });
    await offer(other);
  });
});

/** 申し出て、いま替えられるところまで */
async function readyFamily(people = 3) {
  const family = await setUpFamily(people);
  const { server, owner, heir } = family;
  const id = await offer(heir);
  await makeReady(owner.vault, server.time);
  return { ...family, id, takeover: await newTakeover(heir, id) };
}

describe('替える', () => {
  it('全員が、前のオーナーの名簿で確かめて受け取り、鍵も招待も正しく続く', async () => {
    const { sent, owner, heir, everyone, id } = await readyFamily(4);
    await env.DB.prepare('UPDATE household_members SET agent_allowed = 1').run();
    const takeover = await newTakeover(heir, id);
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: heir.id, term: 2, ...NONE });
    expect(subjects(sent).at(-1)).toBe(TAKEN);
    expect(sent.at(-1)?.to).toBe(emailOf(0));
    expect(await count('notices')).toBe(0);
    for (const person of everyone) {
      const { manager, members } = await witness(person);
      expect(manager).toMatchObject({ account: heir.id, name: heir.name });
      expect(members?.map(({ account }) => account)).toEqual(
        person === heir ? everyone.map((one) => one.id) : undefined,
      );
      const shared = await person.shared();
      expect(shared).toMatchObject({ managerId: heir.id, successor: null, takeover: null });
      expect(shared.keyWrap).not.toBeNull();
      const before = shared.members.find(({ accountId }) => accountId === owner.id);
      expect(before).toMatchObject({ role: 'edit', agentAllowed: false });
    }
    expect((await heir.events()).map(({ kind }) => kind)).toContain('taken-over');

    // 送り直しても同じ。2 通めは送らない
    const after = await dump();
    const mails = sent.length;
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect([await dump(), sent.length]).toEqual([after, mails]);
  });

  it('招待と、譲る頼みは消える', async () => {
    const { server, owner, heir, others } = await setUpFamily(4);
    await owner.invite();
    await agree(owner, others[0] as Person);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(204);
    expect(await count('household_invites')).toBe(0);
    expect(await count('households', 'handover_id IS NOT NULL')).toBe(0);
  });

  it('替えた直後に名簿と鍵を替えても、後から開いた端末が確かめられる', async () => {
    const { owner, heir, others, everyone, takeover } = await readyFamily(4);
    const [gone, last] = others as [Person, Person];
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    expect((await heir.rewrap(await noteSuccessor(heir, everyone))).status).toBe(204);
    await heir.remove(gone);
    for (const person of [owner, last]) {
      expect((await person.shared()).keyVersion).toBe(2);
      expect((await witness(person)).manager.account).toBe(heir.id);
    }
  });

  it('日の直前と、期限の後では替えられない。期限が過ぎると、申し出も消える', async () => {
    const { server, owner, heir, takeover } = await readyFamily(3);
    const now = server.time;
    await makeReady(owner.vault, now + 1);
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    await makeReady(owner.vault, now - TAKEOVER.lifetime);
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: owner.id });
    await runDaily(server);
    expect(await hostRow(owner.vault)).toMatchObject({ ...NONE, successor_id: heir.id });
    const id = await offer(heir);
    await makeReady(owner.vault, now - TAKEOVER.lifetime + 1);
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(204);
  });

  it('権限・ID・authKey・代・鍵の版・人の並びのどれが違っても、何も書かない', async () => {
    const { server, owner, heir, others, takeover } = await readyFamily(4);
    const other = others[0] as Person;
    const before = await dump();
    const [first, ...rest] = takeover.messages;
    const stranger = { accountId: crypto.randomUUID(), content: first?.content };
    for (const [change, status] of [
      [{ authKey: owner.authKey }, 403],
      [{ id: crypto.randomUUID() }, 404],
      [{ term: takeover.term + 1 }, 409],
      [{ keyVersion: takeover.keyVersion + 1 }, 409],
      [{ messages: rest }, 409],
      [{ messages: [...takeover.messages, stranger] }, 409],
      [{ messages: [...rest, stranger] }, 409],
    ] as const) {
      expect((await sendTakeover(heir, { ...takeover, ...change })).status).toBe(status);
    }
    for (const person of [owner, other]) {
      const body = { ...takeover, authKey: person.authKey };
      expect((await sendTakeover(person, body)).status).toBe(person === owner ? 403 : 404);
    }
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    expect(await dump()).toBe(before);
  });

  it('切り離されたアカウントでは、申し出ることも、替えることもできない', async () => {
    const { server, owner, heir, takeover } = await readyFamily(3);
    await detach(heir, server.time);
    await expectError(await sendTakeover(heir, takeover), 403, 'forbidden');
    await ownList(owner);
    await env.DB.prepare('UPDATE households SET takeover_at = NULL').run();
    const body = { authKey: heir.authKey, id: crypto.randomUUID(), event: takeover.event };
    const offered = { ...body, event: { ...takeover.event, keyVersion: 1 } };
    await expectError(await sendOffer(heir, offered), 403, 'forbidden');
    expect((await hostRow(owner.vault)).successor_id).toBe(heir.id);
  });

  it('名簿に印のない人がいれば断る', async () => {
    const { owner, heir, others, takeover } = await readyFamily(3);
    await env.DB.prepare(
      "UPDATE households SET roster = json_remove(roster, '$.seals.' || json_quote(?2)) WHERE vault_id = ?1",
    )
      .bind(owner.vault, others[0]?.id)
      .run();
    await expectError(await sendTakeover(heir, takeover), 409, 'household_changed');
  });

  it('オーナーの保管庫が上限まであれば、替えられない', async () => {
    const { owner, heir, takeover } = await readyFamily(3);
    for (let index = 0; index < MAX_OWNED_HOUSEHOLDS; index += 1) {
      const vault = `owned-${String(index)}`;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(vault),
        env.DB.prepare(
          'INSERT INTO households (vault_id, manager_id, term, name, name_key_version, name_version, created_at) SELECT ?1, ?2, 1, name, 1, 1, 0 FROM households WHERE vault_id = ?3',
        ).bind(vault, heir.id, owner.vault),
        env.DB.prepare(
          "INSERT INTO household_members VALUES (?, ?, 'x', 1, 1, 'x', 1, 1, 0, NULL, 'edit', NULL, 0)",
        ).bind(vault, heir.id),
      ]);
    }
    expect((await sendTakeover(heir, takeover)).status).toBe(409);
    await env.DB.prepare("DELETE FROM household_members WHERE vault_id = 'owned-0'").run();
    await env.DB.prepare("DELETE FROM households WHERE vault_id = 'owned-0'").run();
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
  });

  it('確かめている間に、ほかの人が抜けたら断り、作り直せば替えられる', async () => {
    const { server, owner, heir, others, id, takeover } = await readyFamily(4);
    const other = others[0] as Person;
    const leave = await other.newLeave();
    const settle = beforeBatch(server, /insert into "household_handovers"/i, () =>
      other.leave(leave),
    );
    expect((await sendTakeover(heir, takeover)).status).toBe(409);
    expect(await dump()).toBe(settle());
    expect((await sendTakeover(heir, await newTakeover(heir, id))).status).toBe(204);
    expect(await hostRow(owner.vault)).toMatchObject({ manager_id: heir.id, term: 2 });
  });

  it('同じ要求と、譲るのを同時に流しても、オーナーはちょうど 1 人', async () => {
    const { server, owner, heir, others, everyone } = await setUpFamily(4);
    const other = others[0] as Person;
    const agreed = await agree(owner, other);
    const completion = await newCompletion(owner, other, agreed, everyone);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const statuses = await Promise.all([
      sendTakeover(heir, takeover),
      sendTakeover(heir, takeover),
      sendCompletion(owner, completion),
    ]).then((all) => all.map(({ status }) => status));
    const row = await hostRow(owner.vault);
    expect(row).toMatchObject({ term: 2, ...NONE });
    expect(statuses).toEqual(row.manager_id === heir.id ? [204, 204, 403] : [403, 403, 204]);
    expect(await count('household_handovers')).toBe(everyone.length);
  });

  it('替わった後、前のオーナーを残したまま鍵を入れ替え、もう一度選べる', async () => {
    const { owner, heir, others, everyone, takeover } = await readyFamily(3);
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    for (const person of everyone) {
      const body = await noteSuccessor(person, everyone);
      expect((await person.rewrap(body)).status).toBe(204);
    }
    const [other] = others as [Person];
    await heir.remove(other);
    await choose(
      heir,
      everyone.filter((person) => person !== other),
      owner,
    );
    expect(await hostRow(owner.vault)).toMatchObject({
      manager_id: heir.id,
      successor_id: owner.id,
    });
    expect((await rosterOf(owner)).successor?.account).toBe(owner.id);
  });
});

it('知らない保管庫や、形の違う ID は、どれも 404', async () => {
  const { owner, guest } = await setUp(2);
  await owner.create();
  await admit(owner, guest);
  for (const vault of ['x', crypto.randomUUID()]) {
    const body = await newOffer(guest);
    expect((await sendOffer(guest, body, vault)).status).toBe(404);
    expect((await guest.browser.post(`${takeoverOf(vault)}/complete`, {})).status).not.toBe(204);
  }
  expect((await guest.browser.post(invitesOf('x'), {})).status).toBe(404);
});
