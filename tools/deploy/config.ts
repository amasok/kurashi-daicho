const DATABASE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

interface WranglerConfig {
  env?: Record<string, { d1_databases?: { binding: string; database_id?: string }[] }>;
}

const STRING = String.raw`"(?:\\.|[^"\\])*"`;
const COMMENT = new RegExp(String.raw`(${STRING})|//[^\n]*|/\*[\s\S]*?\*/`, 'g');
const TRAILING_COMMA = new RegExp(String.raw`(${STRING})|,(?=\s*[\]}])`, 'g');

/**
 * コメントと末尾のカンマを除いて読む。秘密の値を渡すジョブに入れるパッケージを減らすため、
 * ほかのパッケージを使わない
 */
export function parseJsonc(text: string): unknown {
  const keepStrings = (_match: string, string: string | undefined) => string ?? '';
  try {
    return JSON.parse(text.replace(COMMENT, keepStrings).replace(TRAILING_COMMA, keepStrings));
  } catch {
    throw new Error('wrangler.jsonc を読めません');
  }
}

/** wrangler.jsonc の中身に、出す環境の D1 の ID を足す。エラーに ID は入れない */
export function withDatabaseId(
  jsonc: string,
  environment: string | undefined,
  databaseId: string | undefined,
): WranglerConfig {
  const config = parseJsonc(jsonc) as WranglerConfig;
  if (!DATABASE_ID.test(databaseId ?? '')) throw new Error('D1_DATABASE_ID がないか、形が違います');
  const databases = config.env?.[environment ?? '']?.d1_databases;
  const [database] = databases ?? [];
  if (databases?.length !== 1 || !database) {
    throw new Error('出す環境か、その環境の D1 の設定が見つかりません');
  }
  database.database_id = databaseId ?? '';
  return config;
}
