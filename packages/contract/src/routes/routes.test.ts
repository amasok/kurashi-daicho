import { describe, expect, it } from 'vitest';
import {
  ALL_ROUTES,
  IDENTITY_ROUTES,
  LIBRARY_ROUTES,
  SHARED_ROUTES,
  urlOf,
  VAULT_ROUTES,
} from './index.ts';

/**
 * 公開した版の画面が呼ぶ道。表を直すと、画面とサーバーが一緒に変わってしまうので、文字のまま置く。
 * 消したり書き換えたりするのは、呼ぶ画面がなくなってから (docs/release.md)
 */
const PUBLISHED = `
GET /api/health
POST /api/identity/email-codes
POST /api/identity/email-codes/verify
GET /api/identity/session
GET /api/identity/account
POST /api/identity/logout
GET /api/identity/recovery-key
POST /api/identity/recovery-key
GET /api/identity/key-pair
GET /api/identity/security
POST /api/identity/devices/remove
POST /api/identity/sessions/end-others
POST /api/identity/unlock/challenges
POST /api/identity/unlock/device
POST /api/identity/unlock/auth-key
POST /api/identity/device-status/challenges
POST /api/identity/device-status
POST /api/identity/withdraw
POST /api/identity/email-change/codes
POST /api/identity/email-change/codes/verify
POST /api/identity/email-change
GET /api/identity/passkeys
POST /api/identity/passkeys
GET /api/identity/passkeys/key-wraps
POST /api/identity/passkeys/challenges
POST /api/identity/passkeys/remove
POST /api/identity/passkeys/login/challenges
POST /api/identity/passkeys/login
GET /api/identity/people
POST /api/identity/people
POST /api/identity/people/remove
GET /api/identity/people/waitlist
GET /api/identity/people/waitlist/count
POST /api/identity/people/waitlist/approve
POST /api/identity/people/waitlist/dismiss
GET /api/identity/waitlist
POST /api/identity/waitlist
GET /api/identity/reset
POST /api/identity/reset
GET /api/identity/accounts
POST /api/identity/accounts/select
GET /api/identity/standing
GET /api/identity/restore
POST /api/identity/restore
POST /api/registration
POST /api/registration/reset
GET /api/vault/key-wraps
GET /api/library/vaults/:vault/products
PUT /api/library/vaults/:vault/products/:product
POST /api/library/vaults/:vault/products/:product/purge
POST /api/library/vaults/:vault/products/:product/move
POST /api/library/vaults/:vault/files
GET /api/library/files/:file
DELETE /api/library/files/:file
PUT /api/library/files/:file/chunks/:number
GET /api/library/files/:file/chunks/:number
POST /api/library/manuals
POST /api/library/site-images
POST /api/library/site-images/fetch
GET /api/library/usage
GET /api/agent/tokens
POST /api/agent/tokens
GET /api/agent/tokens/:id/uses
DELETE /api/agent/tokens/:id
PUT /api/agent/tokens/:id
GET /api/agent/vault
PUT /api/agent/vault
PUT /api/shared/:vault/agents
PUT /api/shared/:vault/members/:member/agents
GET /api/shared
POST /api/shared
POST /api/shared/invites/open
POST /api/shared/invites/:invite/request
GET /api/shared/:vault/events
PUT /api/shared/:vault/wrap
POST /api/shared/:vault/remove
POST /api/shared/:vault/leave
PATCH /api/shared/:vault/members/me
PATCH /api/shared/:vault/members/:member
PATCH /api/shared/:vault
DELETE /api/shared/:vault
POST /api/shared/:vault/invites
DELETE /api/shared/:vault/invites/:invite
POST /api/shared/:vault/invites/:invite/approve
POST /api/shared/:vault/direct-invites
DELETE /api/shared/:vault/direct-invites/:invite
POST /api/shared/:vault/direct-invites/:invite/accept
POST /api/shared/:vault/handover
DELETE /api/shared/:vault/handover
POST /api/shared/:vault/handover/accept
POST /api/shared/:vault/handover/complete
PUT /api/shared/:vault/successor
POST /api/shared/:vault/takeover
POST /api/shared/:vault/takeover/complete
GET /api/household
GET /api/reminder
PUT /api/reminder/subscription
DELETE /api/reminder/subscription
PUT /api/reminder/vaults/:vault/days
GET /api/reminder/signals
POST /api/reminder/signals/:vault/:record/done
GET /api/rates
`
  .trim()
  .split('\n');

const listed = ALL_ROUTES.map(({ method, pattern }) => `${method} ${pattern}`);

it('公開した版の画面が呼ぶ道は、どれも残っている', () => {
  expect(PUBLISHED.filter((route) => !listed.includes(route))).toEqual([]);
});

it('同じ道とメソッドを、2 つの名前で載せない', () => {
  expect(new Set(listed).size).toBe(listed.length);
});

describe('URL を作る', () => {
  it('名前のところに値を入れ、聞く値を後ろに付ける', () => {
    expect(urlOf(VAULT_ROUTES.keyWraps)).toBe('/api/vault/key-wraps');
    expect(urlOf(SHARED_ROUTES.list)).toBe('/api/shared');
    expect(urlOf(IDENTITY_ROUTES.account, {}, { with: 'operator' })).toBe(
      '/api/identity/account?with=operator',
    );
    expect(urlOf(LIBRARY_ROUTES.products, { vault: 'v' }, { after: 0, moves: 1 })).toBe(
      '/api/library/vaults/v/products?after=0&moves=1',
    );
    expect(urlOf(LIBRARY_ROUTES.chunk, { file: 'f', number: 0 })).toBe(
      '/api/library/files/f/chunks/0',
    );
    expect(urlOf(SHARED_ROUTES.events, { vault: 'v' }, {})).toBe('/api/shared/v/events');
  });

  it('値の中の記号で、別の道や別の問い合わせにならない', () => {
    expect(urlOf(LIBRARY_ROUTES.removeFile, { file: '../usage?a=1#b' })).toBe(
      '/api/library/files/..%2Fusage%3Fa%3D1%23b',
    );
    expect(urlOf(LIBRARY_ROUTES.products, { vault: 'v' }, { after: '0&moves=1' })).toBe(
      '/api/library/vaults/v/products?after=0%26moves%3D1',
    );
  });

  // `/members/../agents` は、ブラウザが `/agents` にまとめ、保管庫の設定に届く
  it.each(['', '.', '..'])('道の値が %j なら、別の道に届かないように断る', (member) => {
    expect(() => urlOf(SHARED_ROUTES.setMemberAgents, { vault: 'x', member })).toThrow('member');
  });

  it('足りない値と、違うメソッドは、型で断る', () => {
    // @ts-expect-error 道の `:vault` に入れるものがない
    expect(() => urlOf(SHARED_ROUTES.events, {})).toThrow('vault がない');
    const get = (url: ReturnType<typeof urlOf<'GET', string>>) => url;
    // @ts-expect-error GET のところに POST の道を渡した
    get(urlOf(IDENTITY_ROUTES.logOut));
    // @ts-expect-error 表を通さずに書いた文字列は渡せない
    get('/api/identity/session');
    expect(get(urlOf(IDENTITY_ROUTES.session))).toBe('/api/identity/session');
  });
});
