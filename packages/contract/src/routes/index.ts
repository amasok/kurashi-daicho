// API の道とメソッドの表。画面とサーバーの両方が、ここから道を作る。
// サーバーに登録したものと同じことは apps/worker/test/routes.test.ts が、画面が使う道とメソッドが
// あることは型が確かめる。`/mcp` は画面が呼ばないので、入れない

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route<M extends Method = Method, Pattern extends string = string> {
  readonly method: M;
  /** サーバーが、まとまりの中で登録する道 */
  readonly path: string;
  /** `/api` からの、全体の道 */
  readonly pattern: Pattern;
}

type Table = Readonly<Record<string, readonly [Method, `/${string}`]>>;
type Joined<Root extends string, Path extends string> = Path extends '/' ? Root : `${Root}${Path}`;
type Routes<Root extends string, T extends Table> = {
  readonly [Name in keyof T]: {
    readonly method: T[Name][0];
    readonly path: T[Name][1];
    readonly pattern: Joined<Root, T[Name][1]>;
  };
};

const under = <const Root extends string, const T extends Table>(root: Root, table: T) =>
  Object.fromEntries(
    Object.entries(table).map(([name, [method, path]]) => [
      name,
      { method, path, pattern: path === '/' ? root : `${root}${path}` },
    ]),
  ) as Routes<Root, T>;

/** まとまりを置く所 */
export const ROOTS = {
  identity: '/api/identity',
  registration: '/api/registration',
  vault: '/api/vault',
  library: '/api/library',
  agent: '/api/agent',
  shared: '/api/shared',
  household: '/api/household',
  reminder: '/api/reminder',
  rates: '/api/rates',
} as const;

export const SYSTEM_ROUTES = under('/api', { health: ['GET', '/health'] });

export const IDENTITY_ROUTES = under(ROOTS.identity, {
  requestEmailCode: ['POST', '/email-codes'],
  verifyEmailCode: ['POST', '/email-codes/verify'],
  session: ['GET', '/session'],
  account: ['GET', '/account'],
  logOut: ['POST', '/logout'],
  recoveryKey: ['GET', '/recovery-key'],
  replaceRecoveryKey: ['POST', '/recovery-key'],
  keyPair: ['GET', '/key-pair'],
  security: ['GET', '/security'],
  removeDevice: ['POST', '/devices/remove'],
  endOtherSessions: ['POST', '/sessions/end-others'],
  unlockChallenge: ['POST', '/unlock/challenges'],
  unlockWithDevice: ['POST', '/unlock/device'],
  unlockWithAuthKey: ['POST', '/unlock/auth-key'],
  deviceStatusChallenge: ['POST', '/device-status/challenges'],
  deviceStatus: ['POST', '/device-status'],
  withdraw: ['POST', '/withdraw'],
  requestEmailChangeCode: ['POST', '/email-change/codes'],
  verifyEmailChangeCode: ['POST', '/email-change/codes/verify'],
  changeEmail: ['POST', '/email-change'],
  passkeys: ['GET', '/passkeys'],
  addPasskey: ['POST', '/passkeys'],
  passkeyKeyWraps: ['GET', '/passkeys/key-wraps'],
  passkeyChallenge: ['POST', '/passkeys/challenges'],
  removePasskey: ['POST', '/passkeys/remove'],
  passkeyLoginChallenge: ['POST', '/passkeys/login/challenges'],
  logInWithPasskey: ['POST', '/passkeys/login'],
  people: ['GET', '/people'],
  addPerson: ['POST', '/people'],
  removePerson: ['POST', '/people/remove'],
  waitingPeople: ['GET', '/people/waitlist'],
  waitingCount: ['GET', '/people/waitlist/count'],
  approveWaiting: ['POST', '/people/waitlist/approve'],
  dismissWaiting: ['POST', '/people/waitlist/dismiss'],
  waitlistOpen: ['GET', '/waitlist'],
  joinWaitlist: ['POST', '/waitlist'],
  resetStatus: ['GET', '/reset'],
  requestReset: ['POST', '/reset'],
  accounts: ['GET', '/accounts'],
  selectAccount: ['POST', '/accounts/select'],
  standing: ['GET', '/standing'],
  restoreStatus: ['GET', '/restore'],
  restoreAccount: ['POST', '/restore'],
});

export const REGISTRATION_ROUTES = under(ROOTS.registration, {
  register: ['POST', '/'],
  confirmReset: ['POST', '/reset'],
});

export const VAULT_ROUTES = under(ROOTS.vault, { keyWraps: ['GET', '/key-wraps'] });

export const LIBRARY_ROUTES = under(ROOTS.library, {
  products: ['GET', '/vaults/:vault/products'],
  putProduct: ['PUT', '/vaults/:vault/products/:product'],
  purgeProduct: ['POST', '/vaults/:vault/products/:product/purge'],
  moveProduct: ['POST', '/vaults/:vault/products/:product/move'],
  registerFile: ['POST', '/vaults/:vault/files'],
  fileStatus: ['GET', '/files/:file'],
  removeFile: ['DELETE', '/files/:file'],
  putChunk: ['PUT', '/files/:file/chunks/:number'],
  chunk: ['GET', '/files/:file/chunks/:number'],
  fetchManual: ['POST', '/manuals'],
  findSiteImages: ['POST', '/site-images'],
  fetchSiteImage: ['POST', '/site-images/fetch'],
  usage: ['GET', '/usage'],
});

export const AGENT_ROUTES = under(ROOTS.agent, {
  tokens: ['GET', '/tokens'],
  createToken: ['POST', '/tokens'],
  tokenUses: ['GET', '/tokens/:id/uses'],
  stopToken: ['DELETE', '/tokens/:id'],
  changeToken: ['PUT', '/tokens/:id'],
  vault: ['GET', '/vault'],
  setVault: ['PUT', '/vault'],
});

export const SHARED_ROUTES = under(ROOTS.shared, {
  setVaultAgents: ['PUT', '/:vault/agents'],
  setMemberAgents: ['PUT', '/:vault/members/:member/agents'],
  list: ['GET', '/'],
  create: ['POST', '/'],
  openInvite: ['POST', '/invites/open'],
  requestToJoin: ['POST', '/invites/:invite/request'],
  events: ['GET', '/:vault/events'],
  rewrap: ['PUT', '/:vault/wrap'],
  removeMembers: ['POST', '/:vault/remove'],
  leave: ['POST', '/:vault/leave'],
  renameSelf: ['PATCH', '/:vault/members/me'],
  changeRole: ['PATCH', '/:vault/members/:member'],
  rename: ['PATCH', '/:vault'],
  disband: ['DELETE', '/:vault'],
  invite: ['POST', '/:vault/invites'],
  cancelInvite: ['DELETE', '/:vault/invites/:invite'],
  approve: ['POST', '/:vault/invites/:invite/approve'],
  inviteDirectly: ['POST', '/:vault/direct-invites'],
  endDirectInvite: ['DELETE', '/:vault/direct-invites/:invite'],
  acceptDirectInvite: ['POST', '/:vault/direct-invites/:invite/accept'],
  askHandover: ['POST', '/:vault/handover'],
  cancelHandover: ['DELETE', '/:vault/handover'],
  acceptHandover: ['POST', '/:vault/handover/accept'],
  completeHandover: ['POST', '/:vault/handover/complete'],
  chooseSuccessor: ['PUT', '/:vault/successor'],
  requestTakeover: ['POST', '/:vault/takeover'],
  completeTakeover: ['POST', '/:vault/takeover/complete'],
});

/** 1 つ前の画面のために残す。いまの画面は呼ばない */
export const HOUSEHOLD_ROUTES = under(ROOTS.household, { single: ['GET', '/'] });

export const REMINDER_ROUTES = under(ROOTS.reminder, {
  status: ['GET', '/'],
  putSubscription: ['PUT', '/subscription'],
  removeSubscription: ['DELETE', '/subscription'],
  putDays: ['PUT', '/vaults/:vault/days'],
  signals: ['GET', '/signals'],
  completeSignal: ['POST', '/signals/:vault/:record/done'],
});

export const RATES_ROUTES = under(ROOTS.rates, { list: ['GET', '/'] });

export const ALL_ROUTES: readonly Route[] = [
  SYSTEM_ROUTES,
  IDENTITY_ROUTES,
  REGISTRATION_ROUTES,
  VAULT_ROUTES,
  LIBRARY_ROUTES,
  AGENT_ROUTES,
  SHARED_ROUTES,
  HOUSEHOLD_ROUTES,
  REMINDER_ROUTES,
  RATES_ROUTES,
].flatMap((routes) => Object.values<Route>(routes));

declare const METHOD: unique symbol;
/** そのメソッドで呼べる URL。`urlOf` だけが作る */
export type Url<M extends Method> = string & { readonly [METHOD]: M };

type ParameterOf<Pattern extends string> = Pattern extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParameterOf<`/${Rest}`>
  : Pattern extends `${string}:${infer Name}`
    ? Name
    : never;
type Query = Readonly<Record<string, string | number>>;

/** @param values 道の `:名前` に入れるもの。なければ `{}` */
export function urlOf<M extends Method, Pattern extends string>(
  route: Route<M, Pattern>,
  ...[values, query]: [ParameterOf<Pattern>] extends [never]
    ? [values?: Readonly<Record<string, never>>, query?: Query]
    : [values: Readonly<Record<ParameterOf<Pattern>, string | number>>, query?: Query]
): Url<M> {
  const given: Readonly<Record<string, string | number>> = values ?? {};
  const path = route.pattern.replace(/:([a-z]+)/g, (_, name: string) => {
    const value = given[name];
    if (value === undefined || value === '') throw new Error(`${name} がない`);
    // ブラウザが道をまとめて、別の API に届いてしまう。符号にしても同じに読まれる
    if (value === '.' || value === '..') throw new Error(`${name} を道に入れられない`);
    return encodeURIComponent(value);
  });
  const search = Object.entries(query ?? {})
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  return (search === '' ? path : `${path}?${search}`) as Url<M>;
}
