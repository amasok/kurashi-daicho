import type { Identity } from '../contexts/identity/index.ts';
import type { Rates } from '../contexts/rates/index.ts';

/**
 * アカウントが開いていてつながっていれば、1 日 1 回ドル円を受け取る。資産があるかどうかは見ない。
 * ドル建ての資産がある人だけが受け取ると、持っていることがサーバーに伝わるため。過去の分のファイルも、Service Worker が
 * 端末の控えから返せない間は、同じ理由で全員が読む
 */
export function followRates(
  identity: Identity,
  rates: Pick<Rates, 'refresh' | 'all'>,
  isCached: () => boolean,
): void {
  let asked = -1;
  const follow = () => {
    const { view, checks } = identity.state();
    if (view.screen !== 'open' || view.connection !== 'online') {
      asked = -1;
      return;
    }
    if (checks === asked) return;
    asked = checks;
    void rates.refresh();
    if (!isCached()) void rates.all().catch(() => undefined);
  };
  identity.subscribe(follow);
  follow();
}
