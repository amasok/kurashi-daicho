declare const normalized: unique symbol;

/** 前後の空白を除き、小文字にそろえたメールアドレス */
export type EmailAddress = string & { readonly [normalized]: true };

// 送信サービスに渡しても、別の宛先や名前として読まれる文字 (コンマ、<>、空白など) を含まない形だけを通す
const PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const MAX_LENGTH = 254;

export function parseEmailAddress(input: string): EmailAddress | undefined {
  const address = input.trim().toLowerCase();
  return address.length <= MAX_LENGTH && PATTERN.test(address)
    ? (address as EmailAddress)
    : undefined;
}

/** カンマ区切りの許可リストを読む。値がない・空・形のおかしいものは、だれも許さないほうに倒す */
export function parseAllowlist(text: string | undefined): EmailAddress[] {
  return (text ?? '')
    .split(',')
    .map(parseEmailAddress)
    .filter((address) => address !== undefined);
}
