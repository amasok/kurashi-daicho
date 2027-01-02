import { createContext, use } from 'react';

/** 対象の ID から、開いている記録と同じ保管庫の、対象の名前を引く。分からなければ undefined */
export type TargetNameOf = (id: string) => string | undefined;

const TargetNames = createContext<TargetNameOf>(() => undefined);
/** 変わった所と重なりの文に、対象の名前を出す。record-screens.tsx が渡す */
export const TargetNamesProvider = TargetNames.Provider;
export const useTargetName = (): TargetNameOf => use(TargetNames);
