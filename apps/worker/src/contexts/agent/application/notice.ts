import { encryptRecord, type RecordKey } from '@torisetsu/crypto';
import { type AgentEventKind, MAX_HOUSEHOLD_NAME_LENGTH } from '@torisetsu/domain/household';
import { kindOf, oneLine } from '@torisetsu/domain/library';
import { toBase64Url } from './encoding.ts';
import type { AgentNotice, AgentSession } from './ports.ts';
import type { AnyProduct } from './records.ts';

const KINDS = {
  add: 'agent-added',
  edit: 'agent-edited',
  empty: 'agent-edited',
  delete: 'agent-deleted',
} as const satisfies Record<string, AgentEventKind>;

/** エージェントが共有のものを書いたことを、全員に知らせる (docs/stage-5.md)。自分だけの保管庫なら、何も残さない */
export async function sealNotice(
  { vaultId, keyVersion, isShared }: AgentSession,
  key: RecordKey,
  action: keyof typeof KINDS,
  agent: string,
  product: AnyProduct,
): Promise<AgentNotice | undefined> {
  if (!isShared) return undefined;
  const id = crypto.randomUUID();
  // 「人」の名前は、「人」を許す前からいる人の画面にも出るので、残さない
  const name = kindOf(product) === 'person' ? undefined : shortened(product.name);
  const plaintext = new TextEncoder().encode(
    JSON.stringify({ format: 1, agent: agent.toWellFormed(), name }),
  );
  try {
    const context = { vault: vaultId, keyVersion, type: 'household-event', id, version: 1 };
    const content = toBase64Url(await encryptRecord(key, context, plaintext));
    return { kind: KINDS[action], id, content };
  } finally {
    plaintext.fill(0);
  }
}

/** 画面が名前を切る長さに収める。知らせの平文の上限にも収まる */
function shortened(text: string): string {
  const name = oneLine(text).toWellFormed();
  if (name.length <= MAX_HOUSEHOLD_NAME_LENGTH) return name;
  // 長さで切ると、文字が途中で割れることがある
  return `${name.slice(0, MAX_HOUSEHOLD_NAME_LENGTH - 1).replace(/\p{Surrogate}/gu, '')}…`;
}
