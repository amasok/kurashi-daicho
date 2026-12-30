import { MAX_QUOTES, type Product, type Quote } from './product.ts';

// 値段は、数の上限を超えたら間引く (docs/assets.md)。外したことは、記録に残さない

type WithQuotes = Pick<Product, 'quotes'>;

/** 間引くときに、そのまま残す、新しいものの数 */
const RECENT = 10;

const monthOf = ({ on }: Quote): string => on.slice(0, 7);

/**
 * 上限に収める。超えていれば、直近の 10 個のほかは、月ごとの最後の 1 個だけを残し、それでも超えれば、
 * 古いものから外す。新しい画面が上限を上げていて、どれかの記録がもう超えていれば、その数までは残す。
 * 入っているものだけで決まるので、どの端末でも同じものが残る
 * @returns 日付の順
 */
export function quotesWithin(
  quotes: readonly Quote[],
  ...versions: readonly WithQuotes[]
): readonly Quote[] {
  const limit = Math.max(MAX_QUOTES, ...versions.map((version) => version.quotes?.length ?? 0));
  const sorted = [...quotes].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  if (sorted.length <= limit) return sorted;
  return sorted
    .filter((quote, index) => {
      const next = sorted[index + 1];
      return index >= sorted.length - RECENT || !next || monthOf(next) !== monthOf(quote);
    })
    .slice(-limit);
}

/** 間引かれたもの。書く前のものを全部戻しても、また外れるもの。戻せば残るものは、人かエージェントが消した */
export function droppedQuotes(before: WithQuotes, after: WithQuotes): Quote[] {
  const { quotes: left = [] } = after;
  const days = new Set(left.map(({ on }) => on));
  const gone = (before.quotes ?? []).filter(({ on }) => !days.has(on));
  const kept = quotesWithin([...left, ...gone], before);
  return gone.filter((quote) => !kept.includes(quote));
}

/** 確かめた時刻まで同じなら、値段の大きいほう。どの端末でも同じものにするため */
export function newerQuote(mine: Quote | undefined, theirs: Quote | undefined): Quote | undefined {
  if (!mine || !theirs) return mine ?? theirs;
  const later = mine.checkedAt - theirs.checkedAt || mine.price - theirs.price;
  return later > 0 ? mine : theirs;
}
