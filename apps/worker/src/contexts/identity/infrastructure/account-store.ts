import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle } from 'drizzle-orm/d1';
import { FIRST_RECOVERY_KEY_VERSION } from '@torisetsu/domain/identity';
import type { AccountStore, DeviceStore } from '../application/ports.ts';
import type { PreparedRegistration } from '../application/register.ts';
import { keyChange } from './key-change.ts';
import { accounts, devices, recoveryKeys, sessions } from './schema.ts';

export function accountStore(d1: D1Database): AccountStore {
  const db = drizzle(d1);
  return {
    async findByEmail(emailHmac) {
      const [account] = await db.select().from(accounts).where(eq(accounts.emailHmac, emailHmac));
      return (
        account && {
          id: account.id,
          disabled: account.disabledAt !== null,
          registrationId: account.registrationId,
          authKeyHash: account.authKeyHash,
        }
      );
    },

    async findEmail(accountId) {
      const [account] = await db
        .select({ ciphertext: accounts.emailCiphertext, keyVersion: accounts.emailKeyVersion })
        .from(accounts)
        .where(eq(accounts.id, accountId));
      return account;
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
      const { record, recorded } = keyChange(
        db,
        change,
        sql`(SELECT max(version) FROM recovery_keys AS latest WHERE latest.account_id = ${accountId}) = ${version}`,
      );
      const [noticed] = await db.batch([
        record,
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
              recorded,
            ),
          ),
      ]);
      return noticed.length === 1;
    },
  };
}

export function deviceStore(d1: D1Database): DeviceStore {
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

/**
 * 登録で identity の表に書く文。ほかのコンテキストの文と 1 つの batch で流す (docs/architecture.md)。
 * 登録用のセッションが切れていればアカウントの行ができず、続く文が外部キーで失敗して、全体が戻る。
 */
export function registrationStatements(
  d1: D1Database,
  registration: PreparedRegistration,
): [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] {
  const db = drizzle(d1);
  const { accountId, createdAt, device, verifiedBy, issued } = registration;
  return [
    db
      .insert(accounts)
      .select(
        sql`SELECT ${accountId}, ${sessions.emailHmac}, ${registration.email.ciphertext}, ${registration.email.keyVersion}, ${registration.authKeyHash}, ${registration.registrationId}, ${createdAt}, NULL FROM ${sessions} WHERE ${and(
          eq(sessions.tokenHash, verifiedBy.tokenHash),
          eq(sessions.state, 'registration'),
          eq(sessions.emailHmac, registration.emailHmac),
          sql`${sessions.expiresAt} > ${createdAt}`,
        )}`,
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
