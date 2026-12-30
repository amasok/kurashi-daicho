import { idSchema } from '@torisetsu/contract/encoding';
import {
  completeSignalRequestSchema,
  type CurrentSignalsResponse,
  putReminderDaysRequestSchema,
  putSubscriptionRequestSchema,
  removeSubscriptionRequestSchema,
  type ReminderResponse,
  signalsQuerySchema,
  type SignalsResponse,
} from '@torisetsu/contract/reminder';
import { REMINDER_ROUTES } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { CalendarDate } from '@torisetsu/domain/library';
import { isDoable, isReminderRange } from '@torisetsu/domain/reminder';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import { hasState, type OpenSession, type Session } from '../../identity/index.ts';
import type { DeviceSession, Refusal, ReminderDependencies } from '../application/ports.ts';

/** app/ のミドルウェアが、要求ごとに入れておくもの */
export interface ReminderVariables {
  reminder: ReminderDependencies;
  session: Session | undefined;
}

interface ReminderEnv {
  Variables: ReminderVariables & { opened: OpenSession };
}

const REFUSALS = {
  unauthenticated: [401, 'unauthenticated'],
  'read-only': [403, 'forbidden'],
  'not-found': [404, 'not_found'],
  'view-only': [403, 'view_only'],
  'generation-changed': [409, 'generation_changed'],
  'version-conflict': [409, 'version_conflict'],
  'not-wanted': [409, 'reminder_not_wanted'],
  'daily-limit': [429, 'daily_limit_reached'],
  invalid: [400, 'invalid_request'],
  unavailable: [503, 'reminder_unavailable'],
  'signal-unavailable': [503, 'signal_unavailable'],
} as const satisfies Record<
  Refusal | 'generation-changed' | 'invalid' | 'unavailable' | 'signal-unavailable',
  readonly [number, ErrorResponse['error']]
>;

function refuse(c: Context<ReminderEnv>, refusal: keyof typeof REFUSALS) {
  const [status, error] = REFUSALS[refusal];
  return c.json<ErrorResponse>({ error }, status);
}

const respond = (c: Context<ReminderEnv>, outcome: Refusal | 'done') =>
  outcome === 'done' ? c.body(null, 204) : refuse(c, outcome);

/** 書くことは、機能を止めている間と、送るための鍵がない間は断る */
const whenAvailable: MiddlewareHandler<ReminderEnv> = async (c, next) =>
  (await c.var.reminder.publicKey()) === null ? refuse(c, 'unavailable') : next();

/** `/api/reminder` の下に置く。どれも、開いたセッションが要る */
export function reminderRoutes() {
  const routes = new Hono<ReminderEnv>();

  routes.use(async (c, next) => {
    const { session } = c.var;
    if (!session) return refuse(c, 'unauthenticated');
    if (!hasState(session, 'open')) return refuse(c, 'read-only');
    c.set('opened', session);
    return next();
  });

  routes.get(REMINDER_ROUTES.status.path, async (c) => {
    const { reminder, opened } = c.var;
    const { store } = reminder;
    const now = reminder.now();
    const publicKey = await reminder.publicKey();
    const muted = onDevice(opened) ? await store.findMuted(opened, now) : undefined;
    return c.json<ReminderResponse>({
      enabled: publicKey !== null,
      publicKey,
      subscription: muted ? { mutedVaultIds: muted } : null,
      vaults: publicKey === null ? [] : await store.listVaults(opened, now),
    });
  });

  routes.put(REMINDER_ROUTES.putSubscription.path, whenAvailable, async (c) => {
    const { reminder, opened } = c.var;
    // 「覚えない」端末には、宛先を結び付ける端末の行がない
    if (!onDevice(opened)) return refuse(c, 'read-only');
    const body = await readJson(c, putSubscriptionRequestSchema);
    if (!body) return refuse(c, 'invalid');
    const endpoint = await reminder.protector.seal(body.endpoint, opened.deviceId);
    const subscription = {
      endpoint,
      mutedVaultIds: body.mutedVaultIds,
      signals: body.signals === true,
    };
    return respond(c, await reminder.store.putSubscription(opened, subscription, reminder.now()));
  });

  // 止めた後でも、通知を切れるように、スイッチを見ない
  routes.delete(REMINDER_ROUTES.removeSubscription.path, async (c) => {
    const { reminder, opened } = c.var;
    if (!(await readJson(c, removeSubscriptionRequestSchema))) return refuse(c, 'invalid');
    if (onDevice(opened)) await reminder.store.removeSubscription(opened, reminder.now());
    return c.body(null, 204);
  });

  routes.put(REMINDER_ROUTES.putDays.path, whenAvailable, async (c) => {
    const { reminder, opened } = c.var;
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    if (vaultId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, putReminderDaysRequestSchema);
    const now = reminder.now();
    // 暦にある日だけなのは、形を確かめたときに見ている
    const days = body?.days as CalendarDate[] | undefined;
    if (!body || !days || !isReminderRange(days, now)) return refuse(c, 'invalid');
    const { generation, change } = body;
    if (generation !== reminder.generation) return refuse(c, 'generation-changed');
    const written = { vaultId, generation, change, days };
    return respond(c, await reminder.store.putDays(opened, written, now));
  });

  // 止めている間も「使えない」と答える。画面は、これを見て種類を隠す
  routes.get(REMINDER_ROUTES.signals.path, async (c) => {
    const { reminder, opened } = c.var;
    const query = signalsQuerySchema.safeParse(c.req.query()).data;
    if (!query) return refuse(c, 'invalid');
    const { signals } = reminder;
    const { accountId } = opened;
    const enabled = signals !== null;
    const now = reminder.now();
    if (query.now === '1') {
      const found = (await signals?.ringing(opened, now)) ?? { vaults: [], deadlines: false };
      return c.json({ enabled, accountId, ...found } satisfies Shown<CurrentSignalsResponse>);
    }
    const vaults = (await signals?.list(opened, now)) ?? [];
    // 鍵が使えなければ届かないので、画面には使えないと答える
    const usable = enabled && (await reminder.publicKey()) !== null;
    return c.json({
      enabled: usable,
      accountId,
      vaults: usable ? vaults : [],
    } satisfies Shown<SignalsResponse>);
  });

  routes.post(REMINDER_ROUTES.completeSignal.path, async (c) => {
    const { reminder, opened } = c.var;
    if (!reminder.signals) return refuse(c, 'signal-unavailable');
    const vaultId = idSchema.safeParse(c.req.param('vault')).data;
    const recordId = idSchema.safeParse(c.req.param('record')).data;
    if (vaultId === undefined || recordId === undefined) return refuse(c, 'not-found');
    const body = await readJson(c, completeSignalRequestSchema);
    const now = reminder.now();
    if (!body || !isDoable(body.through, now)) return refuse(c, 'invalid');
    const signal = { vaultId, recordId, through: body.through };
    return respond(c, await reminder.signals.complete(opened, signal, now));
  });

  return routes;
}

/** 応答の形。書き換えないので、並びは読むだけでよい */
type Shown<T> = T extends readonly (infer Item)[]
  ? readonly Shown<Item>[]
  : T extends object
    ? { readonly [Name in keyof T]: Shown<T[Name]> }
    : T;

const onDevice = (session: OpenSession): session is DeviceSession => session.deviceId !== null;

/** 要求の本文を確かめて読む。形が違えば undefined で、どこが違うかは持たない */
async function readJson<Schema extends z.ZodType>(
  c: Context<ReminderEnv>,
  schema: Schema,
): Promise<z.output<Schema> | undefined> {
  try {
    return schema.safeParse(JSON.parse(await c.req.text())).data;
  } catch {
    return undefined;
  }
}
