import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { alias } from 'drizzle-orm/sqlite-core';
import { DETACHED_LIFETIME, FIRST_RECOVERY_KEY_VERSION } from '@torisetsu/domain/identity';
import type { AccountStore, Detachment, DeviceStore } from '../application/ports.ts';
import type { AllowedRegistration, PreparedRegistration } from '../application/register.ts';
import type { PreparedReset } from '../application/reset.ts';
import { emailTaken, kept, reachable } from './account-conditions.ts';
import { stillAllowed } from './allowed-people.ts';
import { codeAccepted } from './email-code-store.ts';
import { keyChange, limitedKeyChange, recordNotice } from './key-change.ts';
import { keyChangeCount } from './own-writes.ts';
import type { EndPushes } from './session-store.ts';
import { noResetPending, resetConfirmable, verifiedByEmail } from './reset-store.ts';
import {
  accounts,
  devices,
  emailCodes,
  notices,
  recoveryKeys,
  resets,
  sessions,
} from './schema.ts';

/** `accounts` の行と同じアドレスのアカウントが、最後に切り離された日時 */
const lastDetachedAt = sql<
  number | null
>`(SELECT max(latest.detached_at) FROM accounts AS latest WHERE latest.email_hmac = ${accounts.emailHmac})`;

/** `sessionStore` と同じ、エージェントを止める文 */
type EndAgents = (accountId: string, now: number, when: SQL) => BatchItem<'sqlite'>[];

export function accountStore(
  d1: D1Database,
  endAgents: EndAgents,
  endPushes: EndPushes,
  keyChangesPerDay: number,
): AccountStore {
  const db = drizzle(d1);
  return {
    async findByEmail(emailHmac, now) {
      const [account] = await db
        .select()
        .from(accounts)
        .where(and(eq(accounts.emailHmac, emailHmac), kept(now)))
        .orderBy(sql`${accounts.detachedAt} DESC NULLS FIRST`, accounts.id)
        .limit(1);
      return (
        account && {
          id: account.id,
          disabled: account.disabledAt !== null,
          detached: account.detachedAt !== null,
          registrationId: account.registrationId,
          authKeyHash: account.authKeyHash,
        }
      );
    },

    async findRecord(accountId, now) {
      const previous = alias(accounts, 'previous');
      const [found] = await db
        .select({
          reason: accounts.detachedBy,
          detachedAt: accounts.detachedAt,
          reset: resets,
          previousDetachedAt: sql<
            number | null
          >`(SELECT max(${previous.detachedAt}) FROM ${accounts} AS previous WHERE ${and(
            eq(previous.emailHmac, accounts.emailHmac),
            eq(previous.detachedBy, 'reset'),
            isNull(previous.disabledAt),
            gt(previous.detachedAt, now - DETACHED_LIFETIME),
          )})`,
          lastDetachedAt,
        })
        .from(accounts)
        .leftJoin(resets, eq(resets.accountId, accounts.id))
        .where(eq(accounts.id, accountId));
      return (
        found && {
          detachment: toDetachment(found),
          previousDetachedAt: found.previousDetachedAt,
          lastDetachedAt: found.lastDetachedAt,
          reset: found.reset ?? undefined,
        }
      );
    },

    async listOpenable({ accountId, verifiedBy }, now) {
      const found = await db
        .select({
          id: accounts.id,
          reason: accounts.detachedBy,
          detachedAt: accounts.detachedAt,
        })
        .from(accounts)
        .where(
          and(
            verifiedBy === 'email-code'
              ? sql`${accounts.emailHmac} = (SELECT email_hmac FROM accounts AS own WHERE own.id = ${accountId})`
              : eq(accounts.id, accountId),
            reachable(now),
            // 退会は、アドレスを持つアカウントがあると取り消せない。前のコードに戻していた間に登録されたとき
            sql`(${accounts.detachedBy} IS NOT 'withdrawal' OR NOT EXISTS (SELECT 1 FROM accounts AS attached WHERE attached.email_hmac = ${accounts.emailHmac} AND attached.detached_at IS NULL))`,
          ),
        )
        // 切り離していないものを先に、あとは新しく切り離した順
        .orderBy(sql`${accounts.detachedAt} DESC NULLS FIRST`, accounts.id);
      return found.map((account) => ({ id: account.id, detachment: toDetachment(account) }));
    },

    async restore(change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        // なくした端末のパスキーや、続いているセッションでアドレスを奪われないように、切り離した後に
        // メールのコードで入ったことも求める。作り直しを重ねていたら、最後の切り離しと比べる。
        // 入った日時が NULL なら、比べた結果も NULL で、通らない。
        // いまのアカウントを運営者が無効にしていたら、それを避ける道にしない
        sql`${sessions.emailVerifiedAt} > ${lastDetachedAt} AND ${accounts.detachedBy} = 'reset' AND NOT EXISTS (SELECT 1 FROM accounts AS attached WHERE attached.email_hmac = ${accounts.emailHmac} AND attached.detached_at IS NULL AND attached.disabled_at IS NOT NULL)`,
      );
      const sameEmail = sql`${accounts.emailHmac} = (SELECT email_hmac FROM accounts AS own WHERE own.id = ${accountId})`;
      const [noticed] = await db.batch([
        record,
        // 作り直しを重ねていたら、間のアカウントからも奪い返せないようにする。退会したものも、取り消させない
        db
          .update(accounts)
          .set({ detachedBy: 'restore' })
          .where(
            and(
              sameEmail,
              inArray(accounts.detachedBy, ['reset', 'withdrawal']),
              ne(accounts.id, accountId),
              sql`${accounts.createdAt} >= (SELECT detached_at FROM accounts AS own WHERE own.id = ${accountId})`,
              recorded,
            ),
          ),
        // アドレスは切り離していないものの中で一意なので、先に外す
        db
          .update(accounts)
          .set({ detachedAt: change.now, detachedBy: 'restore', counterpartId: accountId })
          .where(and(sameEmail, isNull(accounts.detachedAt), recorded)),
        db
          .update(accounts)
          .set({ detachedAt: null, detachedBy: null, counterpartId: null })
          .where(and(eq(accounts.id, accountId), recorded)),
      ]);
      return noticed.length === 1;
    },

    async findEmail(accountId) {
      const [account] = await db
        .select({
          ciphertext: accounts.emailCiphertext,
          keyVersion: accounts.emailKeyVersion,
          hmac: accounts.emailHmac,
        })
        .from(accounts)
        .where(eq(accounts.id, accountId));
      return account;
    },

    async changeEmail({ from, to, code }, change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        and(
          isNull(accounts.detachedAt),
          eq(accounts.emailHmac, from),
          noResetPending(accountId, change.now),
          sql`EXISTS (SELECT 1 FROM ${emailCodes} WHERE ${and(codeAccepted(code), eq(emailCodes.emailHmac, to.hmac))})`,
          sql`NOT ${emailTaken(to.hmac, change.now)}`,
          stillAllowed(to.hmac, to.allowedBy),
        ),
      );
      const previous = (column: 'email_ciphertext' | 'email_key_version') =>
        sql`(SELECT ${sql.identifier(column)} FROM accounts AS own WHERE own.id = ${accountId})`;
      const [noticed] = await db.batch([
        record,
        // 替える前に、まだ送れていない知らせの宛先を、前のアドレスに決める
        db
          .update(notices)
          .set({
            emailCiphertext: previous('email_ciphertext'),
            emailKeyVersion: previous('email_key_version'),
          })
          .where(and(eq(notices.accountId, accountId), isNull(notices.emailCiphertext), recorded)),
        db
          .update(accounts)
          .set({
            emailHmac: to.hmac,
            emailCiphertext: to.ciphertext,
            emailKeyVersion: to.keyVersion,
          })
          .where(and(eq(accounts.id, accountId), recorded)),
        db
          .update(emailCodes)
          .set({ used: true })
          .where(and(eq(emailCodes.cookieHash, code.cookieHash), recorded)),
        // 前のアドレスのコードで入った人に、作り直しを申し込ませない
        db
          .delete(sessions)
          .where(
            and(
              eq(sessions.accountId, accountId),
              eq(sessions.state, 'key-pending'),
              isNull(sessions.passkeyId),
              recorded,
            ),
          ),
      ]);
      return noticed.length === 1;
    },

    async isEmailTaken(emailHmac, now) {
      const [found] = await db.all<{ taken: number }>(
        sql`SELECT ${emailTaken(emailHmac, now)} AS taken`,
      );
      return found?.taken === 1;
    },

    async withdraw(change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        and(isNull(accounts.detachedAt), noResetPending(accountId, change.now)),
      );
      const [noticed] = await db.batch([
        record,
        db
          .update(accounts)
          .set({ detachedAt: change.now, detachedBy: 'withdrawal' })
          .where(and(eq(accounts.id, accountId), recorded)),
        // ほかの端末に「外された」と答え、置いた鍵を消させる
        db
          .update(devices)
          .set({ removedAt: change.now })
          .where(and(eq(devices.accountId, accountId), isNull(devices.removedAt), recorded)),
        db.delete(sessions).where(and(eq(sessions.accountId, accountId), recorded)),
        endPushes(
          sql`SELECT id FROM ${devices} WHERE ${devices.accountId} = ${accountId}`,
          recorded,
        ),
        ...endAgents(accountId, change.now, recorded),
      ]);
      return noticed.length === 1;
    },

    async findRecoveryKeyWrap(accountId) {
      const [latest] = await db
        .select({
          version: recoveryKeys.version,
          wrap: recoveryKeys.wrap,
          createdAt: recoveryKeys.createdAt,
        })
        .from(recoveryKeys)
        .where(eq(recoveryKeys.accountId, accountId))
        .orderBy(desc(recoveryKeys.version))
        .limit(1);
      return latest?.wrap ? { ...latest, wrap: latest.wrap } : undefined;
    },

    async replaceRecoveryKey({ version, wrap }, change) {
      const { accountId } = change.session;
      const { statements, recorded, outcomeOf } = limitedKeyChange(db, change, {
        when: sql`(SELECT max(version) FROM recovery_keys AS latest WHERE latest.account_id = ${accountId}) = ${version}`,
        daily: keyChangeCount(
          db,
          { kind: 'recovery-key', accountId, now: change.now },
          keyChangesPerDay,
        ),
      });
      const [decided, noticed] = await db.batch([
        ...statements,
        db
          .insert(recoveryKeys)
          .select(
            sql`SELECT ${accountId}, ${version + 1}, ${wrap}, ${change.now} WHERE ${recorded}`,
          ),
        db
          .update(recoveryKeys)
          .set({ wrap: null })
          .where(
            and(
              eq(recoveryKeys.accountId, accountId),
              lte(recoveryKeys.version, version),
              // もう消した版まで書き直すと、作り直すたびに書く行が増えていく
              isNotNull(recoveryKeys.wrap),
              recorded,
            ),
          ),
      ]);
      return outcomeOf(decided, noticed);
    },
  };
}

export function deviceStore(d1: D1Database, endPushes: EndPushes): DeviceStore {
  const db = drizzle(d1);
  return {
    async find(accountId, deviceId) {
      const [device] = await db
        .select({ publicKey: devices.publicKey, removedAt: devices.removedAt })
        .from(devices)
        .where(and(eq(devices.id, deviceId), eq(devices.accountId, accountId)));
      return device && { publicKey: device.publicKey, removed: device.removedAt !== null };
    },

    list: (accountId, now) =>
      db
        .select({
          id: devices.id,
          label: devices.label,
          lastUsedAt: devices.lastUsedAt,
          signedIn:
            sql`EXISTS (SELECT 1 FROM sessions AS own WHERE own.device_id = devices.id AND own.state = 'open' AND own.expires_at > ${now})`.mapWith(
              Boolean,
            ),
        })
        .from(devices)
        .where(and(eq(devices.accountId, accountId), isNull(devices.removedAt)))
        .orderBy(desc(devices.lastUsedAt), devices.id),

    async remove(deviceId, change) {
      const { accountId } = change.session;
      const { record, recorded } = keyChange(
        db,
        change,
        sql`EXISTS (SELECT 1 FROM devices AS own WHERE own.id = ${deviceId} AND own.account_id = ${accountId} AND own.removed_at IS NULL)`,
      );
      const [noticed] = await db.batch([
        record,
        // 外されたことを端末に答えられるように、行は残す
        db
          .update(devices)
          .set({ removedAt: change.now })
          .where(and(eq(devices.id, deviceId), eq(devices.accountId, accountId), recorded)),
        db.delete(sessions).where(and(eq(sessions.deviceId, deviceId), recorded)),
        endPushes(sql`SELECT ${deviceId}`, recorded),
      ]);
      return noticed.length === 1;
    },

    async hasAny(accountId) {
      const found = await db
        .select({ id: devices.id })
        .from(devices)
        .where(eq(devices.accountId, accountId))
        .limit(1);
      return found.length > 0;
    },
  };
}

type Statements = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]];

/**
 * 登録で identity の表に書く文。ほかのコンテキストの文と 1 つの batch で流す (docs/architecture.md)。
 * 登録用のセッションが切れているか、運営者が許可を外したか、退会などで切り離したアカウントがアドレスに残っていれば、
 * アカウントの行ができず、続く文が外部キーで失敗して、全体が戻る。
 */
export function registrationStatements(
  d1: D1Database,
  registration: AllowedRegistration,
): Statements {
  const { allowedBy, createdAt, emailHmac, verifiedBy } = registration;
  return newAccountStatements(
    drizzle(d1),
    registration,
    sql`EXISTS (SELECT 1 FROM ${sessions} WHERE ${and(
      eq(sessions.tokenHash, verifiedBy.tokenHash),
      eq(sessions.state, 'registration'),
      eq(sessions.emailHmac, emailHmac),
      gt(sessions.expiresAt, createdAt),
    )}) AND NOT ${emailTaken(emailHmac, createdAt)} AND ${stillAllowed(emailHmac, allowedBy)}`,
  );
}

/**
 * 作り直しの確定で identity の表に書く文。前のアカウントを切り離し、同じアドレスで登録する。
 * 申し込みが取り消されているか、日数の外なら、登録と同じように全体が戻る。
 */
export function resetStatements(
  d1: D1Database,
  { registration, notice }: PreparedReset,
): Statements {
  const db = drizzle(d1);
  const { accountId, createdAt, emailHmac, verifiedBy } = registration;
  const previousId = verifiedBy.accountId;
  const { record, recorded } = recordNotice(
    db,
    notice,
    sql`${sessions} JOIN ${accounts} ON ${accounts.id} = ${sessions.accountId} JOIN ${resets} ON ${resets.accountId} = ${accounts.id}`,
    and(
      verifiedByEmail(verifiedBy, createdAt),
      eq(accounts.emailHmac, emailHmac),
      isNull(accounts.disabledAt),
      isNull(accounts.detachedAt),
      resetConfirmable(createdAt),
    ),
  );
  return [
    record,
    db
      .update(accounts)
      .set({ detachedAt: createdAt, detachedBy: 'reset', counterpartId: accountId })
      .where(and(eq(accounts.id, previousId), recorded)),
    db.delete(resets).where(and(eq(resets.accountId, previousId), recorded)),
    ...newAccountStatements(db, registration, recorded),
  ];
}

/** @param allowed 成り立たなければアカウントの行ができず、続く文が外部キーで失敗する */
function newAccountStatements(
  db: ReturnType<typeof drizzle>,
  registration: PreparedRegistration,
  allowed: SQL,
): Statements {
  const { accountId, createdAt, device, email, issued } = registration;
  return [
    db
      .insert(accounts)
      .select(
        sql`SELECT ${accountId}, ${registration.emailHmac}, ${email.ciphertext}, ${email.keyVersion}, ${registration.authKeyHash}, ${registration.registrationId}, ${createdAt}, NULL, NULL, NULL, NULL WHERE ${allowed}`,
      ),
    db.insert(recoveryKeys).values({
      accountId,
      version: FIRST_RECOVERY_KEY_VERSION,
      wrap: registration.recoveryKeyWrap,
      createdAt,
    }),
    ...(device
      ? [db.insert(devices).values({ ...device, accountId, createdAt, lastUsedAt: createdAt })]
      : []),
    db.insert(sessions).values(issued.session),
  ];
}

function toDetachment({
  reason,
  detachedAt,
}: {
  reason: Detachment['reason'] | null;
  detachedAt: number | null;
}): Detachment | null {
  return reason === null || detachedAt === null ? null : { reason, detachedAt };
}
