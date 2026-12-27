import type { Review } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { ROLE_NAMES, timeText } from './messages.ts';
import { BackBar, ConfirmButton, Heading } from './parts.tsx';

/** 申し込んだ人の名前を見て、認めるか断る */
export function ReviewScreen({
  households,
  blocked,
  onBack,
  review: { household, inviteId, role, requestedAt, name },
}: ScreenProps & { review: Review }) {
  return (
    <>
      <BackBar title={<Heading>参加の申し込み</Heading>} onBack={onBack} />
      <main className="column screen">
        {name === null ? (
          <p className="note">
            この申し込みは、招待のリンクを持つ人からのものと確かめられません。認めずに断って、招き直してください。
          </p>
        ) : (
          <>
            <dl className="facts">
              <div>
                <dt>名前</dt>
                <dd>{name}</dd>
              </div>
              <div>
                <dt>申し込んだ日時</dt>
                <dd>{timeText(requestedAt)}</dd>
              </div>
              <div>
                <dt>できること</dt>
                <dd>{ROLE_NAMES[role]}</dd>
              </div>
            </dl>
            <p className="caution">
              {name}
              さん本人が申し込んだか、会うか電話で確かめてください。認めると、この保管庫のものが、これまでの分もすべて
              {role === 'edit' ? '見えて、直したり消したりもできます。' : '見えます。'}
            </p>
          </>
        )}
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          {name !== null && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={blocked !== null}
              onClick={() => {
                if (!blocked) void households.approve();
              }}
            >
              参加を認める
            </button>
          )}
          <ConfirmButton
            label="断る"
            name="申し込みを断る"
            question="このリンクは使えなくなります。招くには、新しいリンクを作ります。"
            confirm="断る"
            disabled={blocked !== null}
            action={() => households.cancel(household, inviteId)}
          />
        </div>
      </main>
    </>
  );
}
