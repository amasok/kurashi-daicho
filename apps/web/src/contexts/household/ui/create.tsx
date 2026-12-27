import { parseHouseholdName } from '@torisetsu/domain/household';
import { useState } from 'react';
import type { ScreenProps } from './household-screens.tsx';
import { BackBar, Heading, NameField, ProblemText } from './parts.tsx';

/** 家族の名前と、自分の名前を入れて作る */
export function NewHouseholdScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
}: ScreenProps) {
  const [{ name, memberName }, setInput] = useState(households.draft);
  const [checked, setChecked] = useState(false);
  const parsed = { name: parseHouseholdName(name), memberName: parseHouseholdName(memberName) };
  return (
    <>
      <BackBar title={<Heading>家族を作る</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">作った人が管理者になり、ほかの人を招けます。</p>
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
            label="家族の名前"
            note="「みどり家」のように、だれが見ても分かる名前にします。"
            value={name}
            invalid={checked && !parsed.name}
            onChange={(value) => {
              setInput((before) => ({ ...before, name: value }));
            }}
          />
          <NameField
            label="あなたの名前"
            note="家族に見せる名前です。家族のほかには見えません。"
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
              aria-disabled={busy || blocked !== null}
            >
              家族を作る
            </button>
          </div>
        </form>
      </main>
    </>
  );
}
