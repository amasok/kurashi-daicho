import { expect, type Page } from '@playwright/test';
import { readEmailCode } from './email.ts';

export const ENTRY = '家のものの説明書を';
/** 製品が 1 つもない一覧。端末の控えを置き終わってから出る */
export const HOME = '最近買ったものから入れてみましょう';
export const PASSKEY = '次から、指紋や顔で';

/** 見出しは途中で折り返しているので、空白を無視して探す */
export const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name: new RegExp(Array.from(name).join('\\s*')) });
export const press = (page: Page, name: string) => page.getByRole('button', { name }).click();

/** 入口でアドレスを入れ、メールのコードで進む。使ったコードを返す */
export async function enterByEmail(page: Page, email: string, previous?: string): Promise<string> {
  await page.getByLabel('メールアドレス').fill(email);
  await press(page, 'ログイン用のコードを送る');
  await expect(heading(page, 'メールのコードを')).toBeVisible();
  const code = await readEmailCode(email, previous);
  await page.getByLabel('6 桁のコード').fill(code);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  return code;
}

/** 控えを確かめて登録し、勧められたパスキーは作らずに中身まで進む */
export async function register(page: Page): Promise<void> {
  await press(page, '登録する');
  await skipPasskey(page);
}

export async function skipPasskey(page: Page): Promise<void> {
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'あとで作る');
  await expect(heading(page, HOME)).toBeVisible();
}

/** 復旧キーを控え、最後の 4 文字を入れるところまで進む */
export async function noteRecoveryKey(
  page: Page,
  { remember = true }: { remember?: boolean } = {},
): Promise<string> {
  await expect(heading(page, '復旧キーを控えてください')).toBeVisible();
  const recoveryKey = (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  await press(page, '控えました');
  await page.getByLabel('復旧キーの最後の 4 文字').fill(recoveryKey.slice(-4));
  await page.getByLabel('この端末を覚える').setChecked(remember);
  return recoveryKey;
}

export async function signUp(
  page: Page,
  email: string,
  options?: { remember?: boolean },
): Promise<{ recoveryKey: string; code: string }> {
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page, options);
  await register(page);
  return { recoveryKey, code };
}

export async function unlockWithRecoveryKey(
  page: Page,
  recoveryKey: string,
  { remember = true }: { remember?: boolean } = {},
): Promise<void> {
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await page.getByLabel('この端末を覚える').setChecked(remember);
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('link', { name: '設定' }).click();
  await press(page, 'ログアウト');
  await expect(heading(page, ENTRY)).toBeVisible();
}

interface StoredKey {
  extractable: boolean;
  algorithm: string;
  usages: string[];
}

/** 端末の IndexedDB に置いてあるものを、すべて読む */
export function storedOnDevice(page: Page): Promise<{
  slots: string[];
  accounts: string[];
  devices: string[];
  keys: StoredKey[];
  flags: string[];
  text: string;
}> {
  return page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const databases = (await indexedDB.databases()).map(({ name }) => name);
    // 製品の控えは、e2e/library.spec.ts で確かめる
    if (databases.some((name) => name !== 'torisetsu' && name !== 'torisetsu-library')) {
      throw new Error('知らない DB がある');
    }
    const database = await done(indexedDB.open('torisetsu'));
    const transaction = database.transaction(['devices', 'flags']);
    const devices = transaction.objectStore('devices');
    const [slots, rows, flags] = await Promise.all([
      done(devices.getAllKeys()),
      done(devices.getAll()) as Promise<{ device: { accountId: string; deviceId: string } }[]>,
      done(transaction.objectStore('flags').getAllKeys()),
    ]);
    database.close();
    const keys: { extractable: boolean; algorithm: string; usages: string[] }[] = [];
    const text = JSON.stringify(rows, (_name, value: unknown) => {
      if (value instanceof CryptoKey) {
        const { extractable, algorithm, usages } = value;
        keys.push({ extractable, algorithm: algorithm.name, usages });
        return '(鍵)';
      }
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        throw new Error('ただのバイト列がある');
      }
      return value;
    });
    return {
      slots: slots.map(String),
      accounts: rows.map(({ device }) => device.accountId),
      devices: rows.map(({ device }) => device.deviceId),
      keys,
      flags: flags.map(String),
      text,
    };
  });
}

/** Service Worker の下に置き、電波を切っても起動できるようにする */
export async function readyForOffline(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
}

/** 仮想の認証器を付ける */
export async function addAuthenticator(page: Page, { prf = true }: { prf?: boolean } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      hasPrf: prf,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/**
 * パスキーだけが同期された、別の端末にする。仮想の認証器は PRF の秘密を写せないので、
 * 同じページのまま、端末に置いたものと Cookie をすべて消す。
 */
export async function becomeNewDevice(page: Page) {
  await page.context().clearCookies();
  await page.goto('/icon.svg');
  await page.evaluate(async () => {
    for (const name of ['torisetsu', 'torisetsu-library']) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = reject;
        request.onblocked = reject;
      });
    }
  });
  await page.goto('/');
  await expect(heading(page, ENTRY)).toBeVisible();
}

/** 設定の「ログインと鍵」を開く */
export async function openSecurity(page: Page) {
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: /ログインと鍵/ }).click();
}

/** 横にはみ出さない */
export const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
};
