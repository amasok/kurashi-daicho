import { type SQL, sql } from 'drizzle-orm';
import { agentTokens } from './schema.ts';

// いつもの国の条件 (docs/stage-4.md の「使える国と、使った記録」)。どれも `agent_tokens` の行を見る。
// `countries` は 2 文字の符号を「,」で並べたもので、符号が区切りをまたいで見つかることはない

const { countries, anyCountry } = agentTokens;

/** その国を、いつもの国として覚えているか */
export const hasCountry = (country: string | SQL): SQL =>
  sql`instr(coalesce(${countries}, ''), ${country}) > 0`;

/**
 * その国からは使えないか。まだ覚えていないなら、国が分からないときと Tor だけを断る
 * @param isKnown 国として分かるか (`isCountry`)
 */
export const isAway = (country: string | SQL, isKnown: boolean): SQL =>
  isKnown
    ? sql`(${anyCountry} = 0 AND ${countries} IS NOT NULL AND NOT ${hasCountry(country)})`
    : sql`(${anyCountry} = 0)`;

/**
 * 使えた国を覚えた後の `countries`。もう覚えていれば変えない
 * @param country 国として分からなければ NULL
 */
export const learned = (country: SQL): SQL => sql`coalesce(${countries}, ${country})`;
