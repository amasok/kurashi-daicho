import { expect, it } from 'vitest';
import { AGENT_ASSET_SCOPES, widensAssets } from './index.ts';

it('広げるのは、見せない・値段の更新だけ・全部の順に進むときだけ。選んでいなければ「見せない」と同じ', () => {
  const widened = [null, ...AGENT_ASSET_SCOPES].map((from) =>
    AGENT_ASSET_SCOPES.filter((to) => widensAssets(from, to)),
  );
  expect(widened).toEqual([['prices', 'all'], ['prices', 'all'], ['all'], []]);
});
