import { parseHouseholdName } from '@torisetsu/domain/household';
import { useState } from 'react';
import type { ScreenProps } from './household-screens.tsx';
import { ownName } from './messages.ts';
import { BackBar, Heading, NameField, ProblemText } from './parts.tsx';

/** 保管庫の名前と、自分の名前を入れて作る */
export function NewHouseholdScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
}: ScreenProps) {
  const [{ name, memberName }, setInput] = useState(() => {
    const draft = households.draft();
    return { ...draft, memberName: draft.memberName || ownName(state) };
  });
  const [checked, setChecked] = useState(false);
  const parsed = { name: parseHouseholdName(name), memberName: parseHouseholdName(memberName) };
  return (
    <>
      <BackBar title={<Heading>保管庫を作る</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">作った人がオーナーになります。作ったあとに、人を招けます。</p>
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setChecked(true);
            if (!parsed.name || !parsed.memberName || busy || blocked) return;
            const input = { name: parsed.name, memberName: parsed.memberName };
            households.prepare(input);
            onSubmit({ kind: 'create', ...input });
          }}
        >
          <NameField
            label="保管庫の名前"
            placeholder="キャンプ、実家 など"
            value={name}
            invalid={checked && !parsed.name}
            onChange={(value) => {
              setInput((before) => ({ ...before, name: value }));
            }}
          />
          <NameField
            label="あなたの名前"
            note="この保管庫の人に見せる名前です。ほかの人には見えません。"
            value={memberName}
            invalid={checked && !parsed.memberName}
            onChange={(value) => {
              setInput((before) => ({ ...before, memberName: value }));
            }}
          />
          <div className="stack push-down">
            {blocked && <p className="note">{blocked}</p>}
            <ProblemText problem={state.problem} />
            <button
              type="submit"
              className="button button-main"
              aria-busy={busy}
              aria-disabled={busy || blocked !== null}
            >
              作る
            </button>
          </div>
        </form>
      </main>
    </>
  );
}
