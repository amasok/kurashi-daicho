import type { Product } from '@torisetsu/domain/library';
import { type Attempt, type Base, isConflict, mayHaveWritten } from './attempt.ts';
import type { LibraryErrorCode } from './ports.ts';
import { applyInput, differences, type ProductInput } from './product-input.ts';
import type { ProductEntry, WriteProblem } from './state.ts';

export type SaveResult =
  | { readonly status: 'saved'; readonly id: string }
  /**
   * ほかの端末で変わっていた。次に保存すると、この内容に入力を重ねる。
   * `latest` がなければ完全に消えていて、次は新しい製品として登録する
   */
  | { readonly status: 'changed'; readonly latest: Product | null }
  | { readonly status: 'failed'; readonly problem: WriteProblem };

interface EditorPorts {
  readonly find: (id: string) => ProductEntry | null;
  readonly prepare: (
    id: string,
    base: Base | null,
    product: Product,
  ) => Promise<Attempt | WriteProblem>;
  readonly send: (attempt: Attempt) => Promise<LibraryErrorCode | null>;
  readonly sync: () => Promise<LibraryErrorCode | null>;
  readonly now: () => number;
}

export interface ProductEditor {
  /** 直し始めたときの内容。新しい製品なら null */
  readonly start: Product | null;
  save(input: ProductInput): Promise<SaveResult>;
}

/**
 * 1 回の登録か編集。入力した画面が閉じるまで使う。
 * 続けて呼ばない。前の保存が終わるのを、画面が待つ。
 */
export function createEditor(ports: EditorPorts, existing?: string): ProductEditor {
  let id = existing ?? crypto.randomUUID();
  let base = existing === undefined ? null : editable(ports.find(existing));
  /** 応答が届いていない保存 */
  let unanswered: { readonly attempt: Attempt; readonly input: string } | null = null;

  /** @returns 書けたら null */
  async function send(attempt: Attempt, input: string): Promise<LibraryErrorCode | null> {
    unanswered = { attempt, input };
    const problem = await ports.send(attempt);
    if (problem === null) {
      const { baseVersion, generation } = attempt.write;
      base = { version: baseVersion + 1, generation, product: attempt.product };
    }
    if (problem === null || !mayHaveWritten(problem)) unanswered = null;
    return problem;
  }

  async function write(input: ProductInput, retried: boolean): Promise<SaveResult> {
    const product = applyInput(base?.product ?? null, input, ports.now());
    if (!product) return { status: 'failed', problem: 'invalid' };
    const attempt = await ports.prepare(id, base, product);
    if (attempt === 'generation-changed') return rebase(input, product, retried);
    if (typeof attempt === 'string') return { status: 'failed', problem: attempt };
    const problem = await send(attempt, JSON.stringify(input));
    if (problem === null) return { status: 'saved', id };
    return isConflict(problem)
      ? rebase(input, attempt.product, retried)
      : { status: 'failed', problem };
  }

  /** 新しい内容を受け取り、それを元にする */
  async function rebase(input: ProductInput, sent: Product, retried: boolean): Promise<SaveResult> {
    const problem = await ports.sync();
    if (problem) return { status: 'failed', problem };
    const entry = ports.find(id);
    const latest = editable(entry);
    if (entry && !latest) return { status: 'failed', problem: 'locked' };
    // 前に送ったものが、書けていた
    if (latest && same(latest.product, sent)) {
      base = latest;
      const done = differences(input, latest.product).length === 0;
      return done ? { status: 'saved', id } : write(input, true);
    }
    const unchanged = latest && base ? same(latest.product, base.product) : latest === base;
    base = latest;
    // 版の番号だけが変わっていた。人に聞くことはない
    if (unchanged && !retried) return write(input, true);
    // 完全に消した製品と同じ ID では、登録し直せない
    if (!latest) id = crypto.randomUUID();
    return { status: 'changed', latest: latest?.product ?? null };
  }

  return {
    start: base?.product ?? null,
    async save(input) {
      if (unanswered) {
        const { attempt, input: sent } = unanswered;
        const problem = await send(attempt, sent);
        if (problem === null && sent === JSON.stringify(input)) return { status: 'saved', id };
        if (problem !== null && isConflict(problem)) {
          return rebase(input, attempt.product, false);
        }
        // 書けていないと分かったときと、書けた後に入力を直していたときは、いまの入力を送る
        if (problem !== null && mayHaveWritten(problem)) return { status: 'failed', problem };
      }
      return write(input, false);
    },
  };
}

function editable(entry: ProductEntry | null): (Base & { product: Product }) | null {
  if (!entry || entry.locked) return null;
  const { version, generation } = entry;
  return { version, generation, product: entry.product as Product };
}

const same = (a: Product, b: Product) => JSON.stringify(a) === JSON.stringify(b);
