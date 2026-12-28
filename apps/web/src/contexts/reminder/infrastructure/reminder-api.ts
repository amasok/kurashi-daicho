import {
  type CompleteSignalRequest,
  MAX_MUTED_VAULTS,
  type PutReminderDaysRequest,
  type PutSubscriptionRequest,
  reminderResponseSchema,
  signalsResponseSchema,
} from '@torisetsu/contract/reminder';
import type { ErrorResponse } from '@torisetsu/contract/system';
import {
  type ReminderApi,
  ReminderError,
  type ReminderErrorCode,
  type SignalsApi,
} from '../application/ports.ts';

const CODES: Partial<
  Record<ErrorResponse['error'] | 'unreachable' | 'unexpected_response', ReminderErrorCode>
> = {
  unreachable: 'unreachable',
  too_many_requests: 'too-many-requests',
  daily_limit_reached: 'daily-limit',
  unauthenticated: 'unauthenticated',
  not_found: 'closed',
  reminder_unavailable: 'closed',
  forbidden: 'read-only',
  view_only: 'read-only',
  generation_changed: 'outdated',
  version_conflict: 'outdated',
  reminder_not_wanted: 'outdated',
  signal_unavailable: 'signals-off',
  invalid_request: 'rejected',
};

/** 失敗の理由を、ReminderError にする */
export const reminderError = (failure: keyof typeof CODES): ReminderError =>
  new ReminderError(CODES[failure] ?? 'trouble');

interface Http {
  readonly get: (path: string) => Promise<unknown>;
  readonly put: (path: string, body: object) => Promise<unknown>;
  readonly delete: (path: string) => Promise<unknown>;
}

const REMINDER = '/api/reminder';

/** @param http 自分の API を呼ぶ。失敗は `reminderError` で作った例外になる */
export function reminderApi(http: Http): ReminderApi {
  return {
    async load() {
      const { data } = reminderResponseSchema.safeParse(await http.get(REMINDER));
      if (!data) throw reminderError('unexpected_response');
      const { enabled, publicKey, subscription, vaults } = data;
      return { publicKey: enabled ? publicKey : null, subscription, vaults };
    },
    async putSubscription(endpoint, mutedVaultIds, signals) {
      await http.put(`${REMINDER}/subscription`, {
        endpoint,
        // 後ろほど新しい。あふれるのは、抜けた保管庫が溜まったときだけ
        mutedVaultIds: mutedVaultIds.slice(-MAX_MUTED_VAULTS),
        // 1 つ前の Worker は、知らない項目を断る
        ...(signals && { signals }),
      } satisfies PutSubscriptionRequest);
    },
    async removeSubscription() {
      await http.delete(`${REMINDER}/subscription`);
    },
    async putDays(vaultId, { generation, change }, days) {
      await http.put(`${REMINDER}/vaults/${vaultId}/days`, {
        generation,
        change,
        days: [...days],
      } satisfies PutReminderDaysRequest);
    },
  };
}

/** @param http 自分の API を呼ぶ。失敗は `reminderError` で作った例外になる */
export function signalsApi(
  http: Pick<Http, 'get'> & { readonly post: (path: string, body: object) => Promise<unknown> },
): SignalsApi {
  return {
    async load() {
      const { data } = signalsResponseSchema.safeParse(await http.get(`${REMINDER}/signals`));
      if (!data) throw reminderError('unexpected_response');
      return data;
    },
    async complete(vaultId, recordId, through) {
      await http.post(`${REMINDER}/signals/${vaultId}/${recordId}/done`, {
        through,
      } satisfies CompleteSignalRequest);
    },
  };
}
