import type { CurrentSignalsResponse } from '@torisetsu/contract/reminder';
import {
  canBeTargetOf,
  dateInJapan,
  isVisible,
  kindOf,
  nameWithTarget,
  oneLine,
  type Product,
  targetIdsOf,
} from '@torisetsu/domain/library';
import { latestRound, namesDueToday, readSignalSchedule } from '@torisetsu/domain/reminder';
import type { ProductState } from '../../contexts/library/application/ports.ts';
import {
  openRecord,
  recordVault,
  type RecordVault,
} from '../../contexts/library/application/records.ts';
import { signalKey, vaultOfKey } from '../../contexts/reminder/application/progress.ts';
import type { PushView } from '../../contexts/reminder/index.ts';
import type { OpenedVault } from '../../contexts/vault/index.ts';

// 通知の文を、この端末の控えから作る (docs/stage-8.md の「通知の文」)。
// サーバーの答えは、控えを探すためだけに使い、文にはしない。分からないことがあれば、文を出さない側に倒す

/** 1 度に開く記録の数。リマインダーと期限の、それぞれ */
const MAX_OPENED = 3;
const MAX_TEXT_LENGTH = 100;
/** 端末の時計が遅れていても、時刻の来た回だとみなす長さ */
const CLOCK_SKEW = 10 * 60_000;

/** 1 行目が題、残りが本文 */
export interface Notice {
  readonly title: string;
  readonly body: string;
}

/** 鍵を使ってよい端末 */
export interface OpenDevice {
  readonly accountId: string;
  readonly deviceId: string;
  /** 入っている保管庫。外した保管庫は入れない */
  readonly vaults: readonly OpenedVault[];
  /** 1 つ前の画面しか開いていなければ、ないことがある */
  readonly view: PushView | null;
}

export interface NoticePorts {
  /** 鍵がないか、ログアウトの途中か、使わない間に閉じていれば null */
  readonly device: () => Promise<OpenDevice | null>;
  /** いまの合図を、サーバーに聞く */
  readonly ask: () => Promise<CurrentSignalsResponse>;
  /** サーバーにある版の控え。ないか、送っていない変更があるか、読めていない版があれば null */
  readonly copy: (accountId: string, vaultId: string, id: string) => Promise<ProductState | null>;
  readonly now: () => number;
}

/** @returns 決まった文でよければ null。失敗は例外 */
export async function composeNotice(ports: NoticePorts): Promise<Notice | null> {
  const device = await ports.device();
  if (!device) return null;
  const answer = await ports.ask();
  if (!answer.enabled || answer.accountId !== device.accountId) return null;
  const usable = usableVaults(device, answer);
  const open = opener(ports, device, usable);
  const reminders = await reminderLines(ports, device, answer, open);
  const deadlines = answer.deadlines
    ? await deadlineLines(ports, device, usable, open, reminders.length === 0)
    : [];
  const [title, ...body] = [...reminders, ...deadlines];
  if (title === undefined) return null;
  // 開く間に、ログアウトしたか、鍵を閉じたかもしれない
  const still = await ports.device();
  if (still?.deviceId !== device.deviceId || still.accountId !== device.accountId) return null;
  // 保管庫か名前を切ったか、「やった」を押したかもしれない
  if (JSON.stringify(still.view) !== JSON.stringify(device.view)) return null;
  return { title, body: body.join('\n') };
}

type Open = (
  vaultId: string,
  id: string,
  options?: {
    /** 渡せば、この版のときだけ開く */
    readonly version?: number;
    /** 手放したものも開く。消したものは開かない */
    readonly disposed?: boolean;
  },
) => Promise<Product | null>;

type UsableVaults = ReadonlyMap<string, OpenedVault>;

/** 控えを開いてよい保管庫。サーバーが「いま開ける」と答え、鍵があり、切っていないものだけ */
const usableVaults = ({ vaults, view }: OpenDevice, answer: CurrentSignalsResponse): UsableVaults =>
  new Map(
    vaults
      .filter(
        ({ id }) =>
          view?.muted?.includes(id) === false && answer.vaults.some((one) => one.id === id),
      )
      .map((vault) => [vault.id, vault]),
  );

function opener(ports: NoticePorts, { accountId }: OpenDevice, usable: UsableVaults): Open {
  const keys = new Map<string, Promise<RecordVault>>();
  return async (vaultId, id, { version, disposed = false } = {}) => {
    const vault = usable.get(vaultId);
    if (!vault) return null;
    const state = await ports.copy(accountId, vaultId, id);
    if (!state || state.record === null || state.deletedAt !== null) return null;
    if (state.id !== id || (version !== undefined && state.version !== version)) return null;
    const key = keys.get(vaultId) ?? recordVault(vault);
    keys.set(vaultId, key);
    const opened = await openRecord(await key, id, state);
    if (opened?.status !== 'editable') return null;
    const { product } = opened;
    const isUsable = product.deletedAt === undefined;
    return isUsable && (disposed || product.disposedOn === undefined) ? product : null;
  };
}

async function reminderLines(
  { now }: NoticePorts,
  { accountId, view }: OpenDevice,
  answer: CurrentSignalsResponse,
  open: Open,
): Promise<string[]> {
  const isUnsent = (key: string) => view?.unsent[key] !== undefined;
  const ringing = answer.vaults
    .filter(({ id }) => !view?.muted?.includes(id))
    .flatMap(({ id: vaultId, signals }) =>
      signals.map(({ id, version }) => ({ vaultId, id, version, key: signalKey(vaultId, id) })),
    )
    // 「やった」を押したかもしれないものは、後で開く
    .sort((a, b) => Number(isUnsent(a.key)) - Number(isUnsent(b.key)));
  const texts: string[] = [];
  // 開かないもののうち、「やった」を押したものは、まだ済んでいないとは言えないので数えない
  let others = ringing.slice(MAX_OPENED).filter(({ key }) => !isUnsent(key)).length;
  for (const { vaultId, id, version, key } of ringing.slice(0, MAX_OPENED)) {
    const product = await open(vaultId, id, { version }).catch(() => null);
    const found = product && view ? readReminder(product, accountId, now()) : null;
    const done = Math.max(view?.done[key] ?? 0, view?.unsent[key] ?? 0);
    if (found && found.round <= done) continue;
    if (found?.text) texts.push(found.text);
    else others += 1;
  }
  if (texts.length === 0) return others > 0 ? ['リマインダーがあります'] : [];
  return [...texts, ...(others > 0 ? [`ほか ${String(others)} 件`] : [])];
}

/** 開いた記録が、いま自分に知らせてよいものか。サーバーの言うことだけでは、文を出さない */
function readReminder(product: Product, accountId: string, now: number) {
  if (kindOf(product) !== 'todo' || !product.schedule) return null;
  const schedule = readSignalSchedule(product.schedule);
  if (!schedule) return null;
  if (schedule.to !== 'all' && !schedule.to.includes(accountId)) return null;
  const round = latestRound(schedule, now + CLOCK_SKEW);
  if (round === undefined) return null;
  return { round, text: product.schedule.hidesText ? null : textOf(product.name) };
}

async function deadlineLines(
  { now }: NoticePorts,
  { view }: OpenDevice,
  usable: UsableVaults,
  open: Open,
  isAlone: boolean,
): Promise<string[]> {
  // 抜けた保管庫の ID が、並びに残っていることがある
  const keys = (view?.deadlines?.[dateInJapan(now())] ?? []).filter((key) =>
    usable.has(vaultOfKey(key)),
  );
  const names: string[] = [];
  let hasMore = keys.length > MAX_OPENED;
  for (const key of keys.slice(0, MAX_OPENED)) {
    const [vaultId = '', id = ''] = key.split(' ');
    const product = await open(vaultId, id).catch(() => null);
    const found = product ? namesDueToday(product, now()) : [];
    if (product && found.length > 0) {
      const owner = await ownerOf(product, (target) => open(vaultId, target, { disposed: true }));
      names.push(...found.flatMap((name) => nameLine(owner, textOf(name))));
    } else hasMore = true;
  }
  if (names.length === 0)
    return [isAlone ? '期限の近いものがあります' : '期限の近いものもあります'];
  hasMore ||= names.length > MAX_OPENED;
  return [
    ...names.slice(0, MAX_OPENED),
    ...(hasMore ? ['期限の近いものが、ほかにもあります'] : []),
  ];
}

/**
 * 期限のある記録の名前。契約と消耗品には、対象を添える。控えを開くのは、はじめの対象 1 つだけ。開けないか、
 * 消してあれば添えない。残りの対象は、開かずに数だけを数える
 */
async function ownerOf(
  product: Product,
  open: (targetId: string) => Promise<Product | null>,
): Promise<string | null> {
  const owner = textOf(product.nickname ?? product.name);
  const [first, ...others] = targetIdsOf(product);
  if (owner === null || first === undefined) return owner;
  const target = await open(first).catch(() => null);
  const name =
    target && canBeTargetOf(kindOf(product), target)
      ? textOf(target.nickname ?? target.name)
      : null;
  return name === null ? owner : nameWithTarget(owner, { name }, others.length);
}

const nameLine = (owner: string | null, name: string | null): string[] =>
  owner && name ? [`${owner}の${name}の期限が近づいています`] : [];

/** 1 行にして、長ければ切る。見える文字がなければ null */
function textOf(text: string): string | null {
  const line = oneLine(text).trim();
  if (!isVisible(line)) return null;
  const letters = Array.from(line);
  return letters.length <= MAX_TEXT_LENGTH
    ? line
    : `${letters.slice(0, MAX_TEXT_LENGTH - 1).join('')}…`;
}
