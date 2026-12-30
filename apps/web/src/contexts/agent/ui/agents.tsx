import { type AgentLoosening, MAX_AGENT_TOKENS } from '@torisetsu/domain/agent';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Connection } from '../../identity/index.ts';
import type { Agent, Agents, AgentsState } from '../application/agents.ts';
import type { AgentErrorCode, AgentRest } from '../application/ports.ts';
import type { AgentVault } from './agent-screens.tsx';
import { AssetSetting } from './assets.tsx';
import { BLOCKED, expiryText, lastUsedText, REST_PROBLEMS } from './messages.ts';
import { BackBar, Heading, Icon, ProblemText } from './parts.tsx';
import { isPlaceChange, PlaceSummary } from './places.tsx';
import { IdleSetting, PauseButton, RestState } from './rest.tsx';

/** つないでいるエージェントの一覧 */
export function AgentsScreen({
  agents,
  state,
  vaults,
  connection,
  writable,
  busy,
  onBack,
  onConnect,
  onLoosen,
  onOpenPlaces,
}: {
  agents: Agents;
  state: AgentsState;
  vaults: readonly AgentVault[];
  connection: Connection;
  /** 付け戻しで切り離されたアカウントでは、止めることだけができる */
  writable: boolean;
  /** 鍵を開く画面へ移っている */
  busy: boolean;
  onBack: () => void;
  onConnect: () => void;
  onLoosen: (id: string, name: string, change: AgentLoosening) => void;
  onOpenPlaces: (id: string) => void;
}) {
  const { list } = state;
  const blocked = BLOCKED[connection];
  const known = typeof list === 'object' ? list : null;
  const full = (known?.agents.length ?? 0) >= MAX_AGENT_TOKENS;
  return (
    <>
      <BackBar title={<Heading>AI のエージェント</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">AI のアプリなどのエージェントから、製品の登録や調べものができます。</p>
        <div role="status">
          {state.abandoned !== null && (
            <p className="note">
              「{state.abandoned}
              」をつなげたかどうかを、確かめていません。下に出ていたら、つなぐのをやめて、作り直してください。
            </p>
          )}
        </div>
        {blocked && <p className="note">{blocked}</p>}
        {known ? (
          <AgentCards
            agents={agents}
            list={known.agents}
            vaults={vaults}
            disabled={blocked !== null || busy}
            writable={writable}
            loosenProblem={state.loosenProblem}
            onLoosen={onLoosen}
            onOpenPlaces={onOpenPlaces}
          />
        ) : (
          !blocked && (
            <p className="text">
              {list === 'failed' ? 'いまは確かめられません。' : '確かめています。'}
            </p>
          )
        )}
        {known?.creatable &&
          writable &&
          (full ? (
            <p className="text">
              つなげるのは {MAX_AGENT_TOKENS}{' '}
              つまでです。新しくつなぐには、使わないものをやめてください。
            </p>
          ) : (
            <button
              type="button"
              className="button button-main"
              aria-disabled={blocked !== null}
              onClick={() => {
                if (!blocked) onConnect();
              }}
            >
              <Icon name="add" />
              エージェントをつなぐ
            </button>
          ))}
        <p className="aside push-down">
          エージェントが使っている間だけ、サーバーで中身を開きます。終わるとすぐに閉じ、保存はしません。
        </p>
      </main>
    </>
  );
}

function AgentCards({
  agents,
  list,
  vaults,
  disabled,
  writable,
  loosenProblem,
  onLoosen,
  onOpenPlaces,
}: {
  agents: Agents;
  list: readonly Agent[];
  vaults: readonly AgentVault[];
  disabled: boolean;
  writable: boolean;
  loosenProblem: AgentsState['loosenProblem'];
  onLoosen: (id: string, name: string, change: AgentLoosening) => void;
  onOpenPlaces: (id: string) => void;
}) {
  if (list.length === 0) return <p className="text">つないでいるエージェントは、ありません。</p>;
  const restOf = (agent: Agent, rest: AgentRest) => ({
    ...{ id: agent.id, name: nameOf(agent), rest, agents, disabled, writable },
    onLoosen: (change: AgentLoosening) => {
      onLoosen(agent.id, nameOf(agent), change);
    },
  });
  return (
    <ul className="agents">
      {list.map((agent) => (
        <li key={agent.id}>
          <h2>
            <Icon name="agent" size={28} />
            <span>{nameOf(agent)}</span>
          </h2>
          {agent.rest && (
            <>
              <RestState rest={agent.rest} />
              <PauseButton {...restOf(agent, agent.rest)} />
              <ProblemText
                problem={
                  loosenProblem?.id === agent.id && !isPlaceChange(loosenProblem.change)
                    ? loosenProblem.problem
                    : null
                }
                texts={REST_PROBLEMS}
              />
            </>
          )}
          <p>
            できること：<strong>{permissionsOf(agent)}</strong>
          </p>
          {agent.assetScope !== undefined && agent.rest?.isOutdated !== true && (
            <AssetSetting
              {...{ id: agent.id, name: nameOf(agent), agents, disabled, writable }}
              scope={agent.assetScope}
              onLoosen={(change) => {
                onLoosen(agent.id, nameOf(agent), change);
              }}
            />
          )}
          {agent.sharedVaultIds.length > 0 && (
            <p>使う保管庫：{vaultsOf(agent, vaults).join('、')}</p>
          )}
          <p>最後に使った日：{lastUsedText(agent.lastUsedOn)}</p>
          <p>期限：{expiryText(agent.expiresAt)}</p>
          {agent.places && (
            <PlaceSummary
              name={nameOf(agent)}
              places={agent.places}
              onOpen={() => {
                onOpenPlaces(agent.id);
              }}
            />
          )}
          {agent.rest && <IdleSetting {...restOf(agent, agent.rest)} />}
          <StopButton
            name={nameOf(agent)}
            disabled={disabled}
            action={() => agents.stop(agent.id)}
          />
        </li>
      ))}
    </ul>
  );
}

/** 押したら、その場で確かめてから止める */
function StopButton({
  name,
  disabled,
  action,
}: {
  name: string;
  disabled: boolean;
  action: () => Promise<AgentErrorCode | null>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AgentErrorCode | null>(null);
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (asking) question.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        type="button"
        className="button button-stop"
        aria-label={`${name}をつなぐのをやめる`}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) setAsking(true);
        }}
      >
        つなぐのをやめる
      </button>
    );
  }
  return (
    <div className="stack">
      <p ref={question} tabIndex={-1}>
        すぐに使えなくなります。もう一度つなぐには、文字列を作り直します。
      </p>
      <ProblemText problem={problem} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) setAsking(false);
          }}
        >
          戻る
        </button>
        <button
          type="button"
          className="button button-stop"
          aria-disabled={busy || disabled}
          onClick={() => {
            if (busy || disabled) return;
            setBusy(true);
            setProblem(null);
            void action().then((found) => {
              setBusy(false);
              setProblem(found);
            });
          }}
        >
          やめる
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}

/** 鍵を変えた後の画面に出す、つないでいるエージェントの案内。1 つもなければ出さない */
export function StillConnected({ state, action }: { state: AgentsState; action: ReactNode }) {
  const { list } = state;
  if (typeof list !== 'object' || list.agents.length === 0) return null;
  return (
    <div className="note stack">
      <p>
        AI のエージェントを <strong>{list.agents.length} つ</strong>
        つないでいます。いまの変更では止まらず、つながったままです。心当たりのないものがあれば、止めてください。
      </p>
      {action}
    </div>
  );
}

/** 許されていないものには、そう添える */
const vaultsOf = ({ sharedVaultIds }: Agent, vaults: readonly AgentVault[]): string[] => [
  '自分',
  ...sharedVaultIds.map((id) => {
    const vault = vaults.find((known) => known.id === id);
    if (!vault) return '共有の保管庫';
    return vault.isAllowed ? vault.name : `${vault.name}（いまは許されていません）`;
  }),
];

export const nameOf = ({ name }: Agent): string => name ?? '名前を開けないエージェント';

const permissionsOf = ({ canAdd, canDelete }: Agent): string =>
  ['閲覧', canAdd && '追加', canDelete && '削除'].filter(Boolean).join('、');
