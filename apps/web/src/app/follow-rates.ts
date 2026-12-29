import type { Identity } from '../contexts/identity/index.ts';
import type { Rates } from '../contexts/rates/index.ts';

/**
 * アカウントが開いていてつながっていれば、1 日 1 回ドル円を受け取る。資産があるかどうかは見ない。
 * ドル建ての資産がある人だけが受け取ると、持っていることがサーバーに伝わるため
 */
export function followRates(identity: Identity, rates: Pick<Rates, 'refresh'>): void {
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
  };
  identity.subscribe(follow);
  follow();
}
