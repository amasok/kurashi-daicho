// PR の CI では種を固定する。関係のない PR が、たまたま見つかった不具合で落ちないように。新しい種は `npm run test:deep` で試す
import * as fc from 'fast-check';

// 配列は、書いた `maxLength` まで長くする。既定では 10 個ほどで止まり、上限の先を試せない
fc.configureGlobal({ defaultSizeToMaxWhenMaxSpecified: true, seed: 20_261_230, numRuns: 300 });
