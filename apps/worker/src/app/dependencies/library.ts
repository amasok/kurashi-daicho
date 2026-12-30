import {
  editorOf,
  eraserOf,
  memberOf,
  moverOf,
} from '../../contexts/household/infrastructure/conditions.ts';
import { addMovedOutEvent } from '../../contexts/household/infrastructure/events.ts';
import { sessionConditions } from '../../contexts/identity/infrastructure/account-conditions.ts';
import type { LibraryDependencies } from '../../contexts/library/application/ports.ts';
import { fileStore } from '../../contexts/library/infrastructure/file-store.ts';
import { manualFetchCounter } from '../../contexts/library/infrastructure/manual-fetches.ts';
import { manualSource } from '../../contexts/library/infrastructure/manual-source.ts';
import { outside } from '../../contexts/library/infrastructure/outside.ts';
import { productMover } from '../../contexts/library/infrastructure/product-mover.ts';
import { productStore } from '../../contexts/library/infrastructure/product-store.ts';
import { fileBucket } from '../../contexts/library/infrastructure/r2.ts';
import { siteSource } from '../../contexts/library/infrastructure/site-source.ts';
import {
  recordSignals,
  signalValues,
} from '../../contexts/reminder/infrastructure/signal-store.ts';
import {
  vaultErasable,
  vaultMovable,
  vaultOpenable,
  vaultShared,
  vaultWritable,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import {
  readAgentSettings,
  readFileSettings,
  readLibrarySettings,
  readManualLimit,
  readOwnDomains,
  readSignalLimits,
  todoEnabled,
} from '../settings.ts';

/** library のポートに実装をつなぐ。だれが保管庫を開けるかの条件は、identity・vault・household が組み立てる */
export function libraryDependencies(env: Env, now: () => number): LibraryDependencies {
  const { generation, writesPerDay } = readLibrarySettings(env);
  const access = {
    ...sessionConditions,
    vaultOpenable: vaultOpenable(memberOf),
    vaultWritable: vaultWritable(editorOf),
    vaultErasable: vaultErasable(eraserOf),
    vaultMovable: vaultMovable(moverOf),
    vaultShared,
  };
  const { creatable } = readAgentSettings(env);
  const signals = signalValues(readSignalLimits(env).writesPerDay);
  const visits = outside(readOwnDomains(env));
  return {
    // エージェントが渡した URL しか取りに行かないので、つなぐ機能と一緒に止める
    manuals: creatable ? manualSource(visits) : null,
    // 人が入れた公式サイトにも行くので、エージェントとは関わりなく使える
    site: siteSource(visits),
    fetches: manualFetchCounter(env.DB, access, readManualLimit(env)),
    products: productStore(env.DB, access, writesPerDay, recordSignals, signals),
    mover: productMover(env.DB, { ...access, addMovedOutEvent }, writesPerDay, recordSignals),
    files: fileStore(env.DB, access, fileBucket(env), readFileSettings(env)),
    acceptsSignals: todoEnabled(env),
    generation,
    now,
  };
}
