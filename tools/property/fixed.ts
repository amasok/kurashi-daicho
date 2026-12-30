// PR の CI では種を固定する。関係のない PR が、たまたま見つかった不具合で落ちないように。新しい種は `npm run test:deep` で試す
import * as fc from 'fast-check';

fc.configureGlobal({ seed: 20_261_230, numRuns: 300 });
