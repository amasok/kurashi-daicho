import {
  AGENT_USE_DAYS,
  type AgentLoosening,
  type AgentTightening,
  countryName,
  isCountry,
  MAX_AGENT_COUNTRIES,
} from '@torisetsu/domain/agent';
import { type ReactNode, useEffect, useState } from 'react';
import type { Connection } from '../../identity/index.ts';
import type { Agent, Agents, AgentsState } from '../application/agents.ts';
import type { AgentErrorCode, AgentPlaces, AgentUse } from '../application/ports.ts';
import {
  BLOCKED_SETTING,
  clockText,
  lastUsedText,
  momentText,
  PLACE_PROBLEMS,
} from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';

/** 使える国を変えるもの。失敗を、一覧ではなくこの画面に出す */
export const isPlaceChange = ({ change }: AgentLoosening): boolean =>
  change === 'allow-country' || change === 'anywhere';

/** 一覧に出す、使える国 */
function countriesText({ anywhere, countries }: AgentPlaces): string {
  if (anywhere) return 'どの国からでも';
  if (countries === null) return 'はじめて使った国を覚えます';
  return countries.length === 0 ? 'ありません' : countries.map(countryName).join('、');
}

/** 一覧のカードに入れる、使える国と、違う国を断ったこと */
export function PlaceSummary({
  name,
  places,
  onOpen,
}: {
  name: string;
  places: AgentPlaces;
  onOpen: () => void;
}) {
  const [latest, ...others] = places.blocked;
  return (
    <>
      {latest && (
        <p className="problem">
          いつもと違う国（{countryName(latest.country)}
          {others.length > 0 && ` など ${String(places.blocked.length)} つ`}
          ）から使われたので、止めました（{momentText(latest.at)}
          ）。心当たりがなければ、つなぐのをやめてください。
        </p>
      )}
      <p>使える国：{countriesText(places)}</p>
      <button
        type="button"
        className="button button-text"
        aria-label={`${name}の使った記録と国を見る`}
        onClick={onOpen}
      >
        使った記録と国を見る
      </button>
    </>
  );
}

/** 1 つのエージェントの、使える国と、使った記録 */
export function PlacesScreen({
  agents,
  agent,
  name,
  state,
  connection,
  writable,
  busy,
  onBack,
  onLoosen,
}: {
  agents: Agents;
  agent: Agent & { readonly places: AgentPlaces };
  name: string;
  state: AgentsState;
  connection: Connection;
  /** 付け戻しで切り離されたアカウントでは、使える国を減らすことだけができる */
  writable: boolean;
  /** 鍵を開く画面へ移っている */
  busy: boolean;
  onBack: () => void;
  /** 鍵を開いてもらう */
  onLoosen: (change: AgentLoosening) => void;
}) {
  const { id, places } = agent;
  const { loosenProblem, uses } = state;
  const blocked = BLOCKED_SETTING[connection];
  const online = connection === 'online';
  useEffect(() => {
    if (online) void agents.askUses(id);
  }, [agents, id, online]);
  const failed =
    loosenProblem?.id === id && isPlaceChange(loosenProblem.change) ? loosenProblem.problem : null;
  return (
    <>
      <BackBar title={<Heading>使った記録と国</Heading>} onBack={onBack} />
      <main className="column screen agent-places">
        <p className="text">{name}</p>
        {blocked && <p className="note">{blocked}</p>}
        <Countries
          places={places}
          disabled={!online || busy}
          writable={writable && agent.rest?.isOutdated !== true}
          failed={failed}
          tighten={(change) => agents.tighten(id, change)}
          onLoosen={onLoosen}
        />
        <section className="section">
          <h2>使った記録</h2>
          <p className="aside">
            直近 {AGENT_USE_DAYS}{' '}
            日の分です。日付と時刻は日本時間です。何を見たか、何を書いたかは残しません。
          </p>
          <Uses list={uses?.id === id ? uses.list : 'loading'} online={online} />
        </section>
      </main>
    </>
  );
}

function Countries({
  places: { anywhere, countries, blocked },
  disabled,
  writable,
  failed,
  tighten,
  onLoosen,
}: {
  places: AgentPlaces;
  disabled: boolean;
  writable: boolean;
  /** 鍵を開いた後に、できなかった理由 */
  failed: AgentErrorCode | null;
  tighten: (change: AgentTightening) => Promise<AgentErrorCode | null>;
  onLoosen: (change: AgentLoosening) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AgentErrorCode | null>(null);
  const isFull = (countries?.length ?? 0) >= MAX_AGENT_COUNTRIES;
  const act = (change: AgentTightening) => () => {
    setBusy(true);
    setProblem(null);
    void tighten(change).then((found) => {
      setBusy(false);
      setProblem(found);
    });
  };
  const allow = (change: AgentLoosening) => () => {
    setProblem(null);
    onLoosen(change);
  };
  const actionProps = { disabled: disabled || busy };
  return (
    <section className="section">
      <h2>使える国</h2>
      {anywhere ? (
        <>
          <p>どの国からでも使えます。文字列が漏れると、ほかの国の人にも使われます。</p>
          {countries !== null && (
            <p>
              覚えているいつもの国：
              {countries.length === 0 ? 'ありません' : countries.map(countryName).join('、')}
            </p>
          )}
          <Action {...actionProps} onClick={act({ change: 'usual-countries' })}>
            いつもの国だけに戻す
          </Action>
        </>
      ) : (
        <>
          {countries === null && (
            <p>
              まだ覚えていません。はじめて使った国を、いつもの国として覚え、ほかの国からは使えないようにします。
            </p>
          )}
          {countries?.length === 0 && (
            <p>すべて外したので、どの国からも使えません。もう一度使われた国を、下で許せます。</p>
          )}
          {countries !== null && countries.length > 0 && (
            <ul className="agent-countries">
              {countries.map((country) => (
                <li key={country}>
                  <strong>{countryName(country)}</strong>
                  <Action
                    {...actionProps}
                    label={`${countryName(country)}を外す`}
                    onClick={act({ change: 'forbid-country', country })}
                  >
                    外す
                  </Action>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {blocked.length > 0 && (
        <>
          <h3>止めた国</h3>
          <p>
            心当たりがなければ、文字列が漏れたおそれがあります。前の画面で「つなぐのをやめる」を押してください。
          </p>
          <ul className="agent-countries">
            {blocked.map(({ country, at }) => (
              <li key={country}>
                <span>
                  <strong>{countryName(country)}</strong>
                  <br />
                  {momentText(at)}
                </span>
                {writable && isCountry(country) && !isFull && (
                  <Action
                    {...actionProps}
                    label={`${countryName(country)}からも使えるようにする`}
                    onClick={allow({ change: 'allow-country', country })}
                  >
                    この国からも使えるようにする
                  </Action>
                )}
              </li>
            ))}
          </ul>
          {isFull && <p className="aside">{PLACE_PROBLEMS['too-many-countries']}</p>}
        </>
      )}
      <ProblemText problem={problem ?? failed} texts={PLACE_PROBLEMS} />
      {writable && !anywhere && (
        <>
          <Action {...actionProps} onClick={allow({ change: 'anywhere' })}>
            どの国からでも使えるようにする
          </Action>
          <p className="aside">国を増やすときは、鍵を開いて確かめます。</p>
        </>
      )}
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </section>
  );
}

function Action({
  disabled,
  label,
  onClick,
  children,
}: {
  disabled: boolean;
  label?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="button"
      aria-label={label}
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      {children}
    </button>
  );
}

function Uses({
  list,
  online,
}: {
  list: readonly AgentUse[] | 'loading' | 'failed';
  online: boolean;
}) {
  if (typeof list === 'string') {
    return <p>{list === 'failed' || !online ? 'いまは確かめられません。' : '確かめています。'}</p>;
  }
  if (list.length === 0) return <p>まだありません。</p>;
  return (
    <ol className="agent-uses">
      {[...new Set(list.map(({ day }) => day))].map((day) => (
        <li key={day}>
          <h3>{lastUsedText(day)}</h3>
          <ul>
            {list
              .filter((use) => use.day === day)
              .map((use) => (
                <li key={`${use.place?.country ?? ''} ${String(use.place?.asn ?? 0)}`}>
                  <p>
                    <strong>{use.place ? countryName(use.place.country) : 'そのほか'}</strong>
                    {use.place?.isNew && <span className="agent-new">はじめて</span>}
                  </p>
                  <p>
                    {use.place ? networkText(use.place) : 'ほかの国やネットワークをまとめたもの'}
                  </p>
                  <p>
                    {countsText(use)}・最後は {clockText(use.lastAt)}
                  </p>
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function networkText({ network, asn }: NonNullable<AgentUse['place']>): string {
  if (asn === 0) return network === '' ? '分からないネットワーク' : network;
  return network === '' ? `AS${String(asn)}` : `${network}（AS${String(asn)}）`;
}

const countsText = ({ reads, writes, deletes }: AgentUse): string =>
  [
    reads > 0 && `読む ${String(reads)} 回`,
    writes > 0 && `足す・直す ${String(writes)} 回`,
    deletes > 0 && `消す ${String(deletes)} 回`,
  ]
    .filter(Boolean)
    .join('、');
