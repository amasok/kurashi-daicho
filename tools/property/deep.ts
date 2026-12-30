// 毎回違う種で、たくさん試す。落ちたら、出てきた seed と path で同じものを再現できる
import * as fc from 'fast-check';

fc.configureGlobal({ defaultSizeToMaxWhenMaxSpecified: true, numRuns: 20_000 });
