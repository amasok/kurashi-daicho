import { isPriceLost, type Product, withShownQuotes } from '@torisetsu/domain/library';
import type { Choices } from './outbox.ts';
import { applyInput, type ProductInput } from './product-input.ts';
import type { Overlap, WriteProblem } from './state.ts';

/** 選んでもらったもの。`seen` は、選ぶときに見せた Overlap のもの */
export interface Chosen {
  readonly choices: Choices;
  readonly seen: string;
}

export type SaveResult =
  /** 端末に置いた。つながっていれば、すぐに送る */
  | { readonly status: 'saved'; readonly id: string }
  /** 入力している間に、同じ所が別の値に変わっていた。残すほうを選んで、もう一度保存する */
  | { readonly status: 'overlapped'; readonly overlap: Overlap }
  /** 直している間に、完全に消えていた。もう一度保存すると、新しい製品として登録する */
  | { readonly status: 'gone' }
  | { readonly status: 'failed'; readonly problem: WriteProblem };

export interface ProductEditor {
  /** 直し始めたときの内容。新しい製品なら null */
  readonly start: Product | null;
  /** `start` に、見えている値段を合わせたもの。通貨や種類を替えてよいかを決めるのに使う */
  readonly shown: Product | null;
  /** @param vaultId 新しく登録する保管庫。なければ、自分だけの保管庫 */
  save(input: ProductInput, chosen?: Chosen, vaultId?: string): Promise<SaveResult>;
}

/**
 * 1 回の登録か編集。入力した画面が閉じるまで使う。
 * 続けて呼ばない。前の保存が終わるのを、画面が待つ。
 * @param existing.start 直し始めたときの内容
 * @param existing.shown それに、見えている値段を合わせたもの
 */
export function createEditor(
  ports: {
    readonly keep: (
      id: string,
      start: Product | null,
      product: Product,
      chosen?: Chosen,
      vaultId?: string,
    ) => Promise<SaveResult>;
    readonly now: () => number;
  },
  existing: { readonly id: string; readonly start: Product; readonly shown: Product } | null,
): ProductEditor {
  const start = existing?.start ?? null;
  let id = existing?.id ?? crypto.randomUUID();
  let base = start;
  let origin = start;
  return {
    start,
    shown: existing?.shown ?? null,
    async save(input, chosen, vaultId) {
      const from = base ?? origin;
      let product = applyInput(from, input, ports.now());
      // まとめて入れた値段しかないと、暗号資産の持ち方が替わって、値段が消えて見える。写してから替える
      if (existing && from && product && isPriceLost(from, product)) {
        product = applyInput(withShownQuotes(from, existing.shown), input, ports.now());
      }
      if (!product) return { status: 'failed', problem: 'invalid' };
      const result = await ports.keep(id, base, product, chosen, vaultId);
      if (result.status === 'saved') base = product;
      if (result.status === 'gone') {
        // 完全に消した製品と同じ ID では、登録し直せない
        id = crypto.randomUUID();
        base = null;
        // 値段の記録から引けなくなるので、見えていた値段を写す
        origin = existing && withShownQuotes(existing.start, existing.shown);
      }
      return result;
    },
  };
}
