import {
  type Bytes,
  decryptRecord,
  encryptRecord,
  type RecordKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import { AGENT_VAULT_SETTINGS, type AgentVaultSetting } from '@torisetsu/domain/agent';
import { MEMBER_ROLES, type MemberRole, shownHouseholdName } from '@torisetsu/domain/household';
import type { OpenedVault } from '../../vault/index.ts';
import type { KeyedEvent, NewEvent, StoredEvent, StoredName } from './ports.ts';

// 共有の VK で暗号化する、名前と知らせ

type NameType = 'household' | 'household-member';
type SealedType = NameType | 'household-event';

const EVENT_FORMAT = 1;

/** 保管庫の名前か名札を暗号化する。`id` は、保管庫か、その人のアカウントの ID */
export const sealName = (
  vault: OpenedVault,
  type: NameType,
  id: string,
  version: number,
  name: string,
): Promise<Bytes> => sealText(vault, type, id, version, name);

/** 知らせに入れるもの。種類ごとに、使うものだけを入れる */
interface EventDetail {
  readonly name?: string;
  /** 権限を変えたとき */
  readonly role?: MemberRole;
  /** エージェントに使わせるかを変えたとき */
  readonly setting?: AgentVaultSetting;
  readonly allowed?: boolean;
  /** 外へ移した記録の名前 */
  readonly title?: string;
}

/** 開いた知らせ。入っていないか、開けないものは null */
export interface OpenedEvent {
  readonly name: string | null;
  readonly role: MemberRole | null;
  readonly setting: AgentVaultSetting | null;
  readonly allowed: boolean | null;
  /** 外へ移した記録の名前 */
  readonly title: string | null;
  /** エージェントの名前。エージェントが書いたときだけ */
  readonly agent: string | null;
}

export const UNKNOWN_EVENT: OpenedEvent = {
  ...{ name: null, role: null, title: null },
  ...{ setting: null, allowed: null, agent: null },
};

/** 知らせ。名札は抜けると見えなくなるので、名前も入れる */
export async function newEvent(vault: OpenedVault, detail: EventDetail): Promise<KeyedEvent> {
  const id = crypto.randomUUID();
  const text = JSON.stringify({ format: EVENT_FORMAT, ...detail });
  const content = await sealText(vault, 'household-event', id, 1, text);
  return { id, keyVersion: vault.keyVersion, content };
}

/** 鍵の版を、要求のほかのところで伝える知らせ */
export async function unkeyedEvent(vault: OpenedVault, name: string): Promise<NewEvent> {
  const { id, content } = await newEvent(vault, { name });
  return { id, content };
}

/**
 * 記録を外へ移した知らせ。library が、移す要求と一緒に送る
 * @param name 移した人の名前。開けなければ null
 * @param title 記録の名前。長ければ、名前と同じ長さで切る
 */
export const movedOutEvent = (
  vault: OpenedVault,
  name: string | null,
  title: string,
): Promise<KeyedEvent> =>
  newEvent(vault, { name: name ?? '', title: shownHouseholdName(title) ?? '' });

/**
 * 画面に出せる形の名前。ほかの人の端末が書いたものなので、決まりに合わせてから返す
 * @returns 開けないか、出せる文字がなければ null
 */
export async function openName(
  vault: OpenedVault,
  type: NameType,
  id: string,
  { keyVersion, version, content }: StoredName,
): Promise<string | null> {
  const text = await openText(vault, { keyVersion, type, id, version }, content);
  return text === null ? null : (shownHouseholdName(text) ?? null);
}

/** 知らせの中身。開けない所は null */
export async function openEvent(
  vault: OpenedVault,
  { id, keyVersion, content }: StoredEvent,
): Promise<OpenedEvent> {
  const context = { keyVersion, type: 'household-event', id, version: 1 } as const;
  const text = await openText(vault, context, content);
  if (text === null) return UNKNOWN_EVENT;
  try {
    const event = JSON.parse(text) as Record<string, unknown> | null;
    if (event?.format !== EVENT_FORMAT) return UNKNOWN_EVENT;
    const shown = (text: unknown) =>
      typeof text === 'string' ? (shownHouseholdName(text) ?? null) : null;
    return {
      name: shown(event.name),
      title: shown(event.title),
      role: MEMBER_ROLES.find((role) => role === event.role) ?? null,
      setting: AGENT_VAULT_SETTINGS.find((setting) => setting === event.setting) ?? null,
      allowed: typeof event.allowed === 'boolean' ? event.allowed : null,
      agent: shown(event.agent),
    };
  } catch {
    return UNKNOWN_EVENT;
  }
}

async function sealText(
  vault: OpenedVault,
  type: SealedType,
  id: string,
  version: number,
  text: string,
): Promise<Bytes> {
  const context = { vault: vault.id, keyVersion: vault.keyVersion, type, id, version };
  const key = await recordKeyFromVaultKey(vault.key);
  return encryptRecord(key, context, new TextEncoder().encode(text));
}

async function openText(
  { id: vault, keyVersion, key, previous = [] }: OpenedVault,
  context: { keyVersion: number; type: SealedType; id: string; version: number },
  content: Bytes,
): Promise<string | null> {
  const held = [{ keyVersion, key }, ...previous].find(
    (found) => found.keyVersion === context.keyVersion,
  );
  if (!held) return null;
  try {
    const recordKey: RecordKey = await recordKeyFromVaultKey(held.key);
    const plaintext = await decryptRecord(recordKey, { vault, ...context }, content);
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } catch {
    return null;
  }
}
