import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { pushSignatures } from './schema.ts';
import { type VapidSettings, type VapidSigner, vapidSigner } from './vapid.ts';

/** 使い回す長さ。署名の期限 (12 時間) より短くする */
const REUSED_FOR = 8 * 60 * 60_000;
/** 置く数。登録できる宛先のホストには、名前の一部が自由なものがあるので、限る */
const MAX_SIGNATURES = 10;

/**
 * 署名を D1 に置いて、実行をまたいで使い回す。何度も作り直さないように求める通知のサービスがあるため
 * (docs/stage-8.md)
 * @throws 鍵がないか、組になっていない。使える署名が残っている間は、鍵を読まない
 */
export async function reusedSigner(
  d1: D1Database,
  settings: VapidSettings & { readonly publicKey: string },
  now: number,
): Promise<{
  readonly authorize: VapidSigner;
  /** 新しく作った署名を置く。送り終わってから呼ぶ */
  readonly keep: () => Promise<void>;
}> {
  const db = drizzle(d1);
  const { publicKey } = settings;
  const rows = await db
    .select({ origin: pushSignatures.origin, authorization: pushSignatures.authorization })
    .from(pushSignatures)
    .where(
      sql`${pushSignatures.usableUntil} > ${now} AND ${pushSignatures.publicKey} = ${publicKey}`,
    )
    // 読めなければ、その場で作る
    .catch(() => []);
  const kept = new Map(rows.map(({ origin, authorization }) => [origin, authorization]));
  const made = new Map<string, string>();
  let signer = kept.size > 0 ? undefined : vapidSigner(settings, now);
  await signer;

  return {
    async authorize(origin) {
      const found = kept.get(origin) ?? made.get(origin);
      if (found !== undefined) return found;
      signer ??= vapidSigner(settings, now);
      const authorization = await (await signer)(origin);
      made.set(origin, authorization);
      return authorization;
    },

    async keep() {
      const statements = [...made].slice(0, MAX_SIGNATURES).map(([origin, authorization]) =>
        db
          .insert(pushSignatures)
          .select(
            sql`SELECT ${origin}, ${publicKey}, ${authorization}, ${now + REUSED_FOR} WHERE (SELECT count(*) FROM push_signatures AS other WHERE other.origin <> ${origin}) < ${MAX_SIGNATURES}`,
          )
          .onConflictDoUpdate({
            target: pushSignatures.origin,
            set: {
              publicKey: sql`excluded.public_key`,
              authorization: sql`excluded.authorization`,
              usableUntil: sql`excluded.usable_until`,
            },
          }),
      );
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
    },
  };
}
