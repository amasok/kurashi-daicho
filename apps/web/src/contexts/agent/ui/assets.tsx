import {
  AGENT_ASSET_SCOPES,
  type AgentAssetScope,
  type AgentLoosening,
  widensAssets,
} from '@torisetsu/domain/agent';
import { useEffect, useId, useRef, useState } from 'react';
import type { Agents } from '../application/agents.ts';
import type { AgentErrorCode } from '../application/ports.ts';
import { ASSET_SCOPES, REST_PROBLEMS } from './messages.ts';
import { ProblemText } from './parts.tsx';

/** 一覧のカードに出す、資産を見せる範囲。狭めるのは押すだけ。広げるのは、鍵を開いてから */
export function AssetSetting({
  id,
  name,
  scope,
  agents,
  disabled,
  writable,
  onLoosen,
}: {
  id: string;
  name: string;
  /** null は、まだ選んでいない */
  scope: AgentAssetScope | null;
  agents: Agents;
  /** つながっていないなど */
  disabled: boolean;
  /** 付け戻しで切り離されたアカウントでは、狭めることだけができる */
  writable: boolean;
  /** 鍵を開いてもらう */
  onLoosen: (change: AgentLoosening) => void;
}) {
  /** undefined なら、選んでいる途中ではない */
  const [wanted, setWanted] = useState<AgentAssetScope>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AgentErrorCode | null>(null);
  const choices = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const isOpen = wanted !== undefined;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen) choices.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);
  const options = AGENT_ASSET_SCOPES.filter((each) => writable || !widensAssets(scope, each));
  if (!isOpen) {
    return (
      <>
        <p>
          資産：<strong>{ASSET_SCOPES[scope ?? 'none'].name}</strong>
        </p>
        {scope === null && writable && (
          <p className="note">
            資産は見えないようにしました。使うなら、見せる範囲を選んでください。
          </p>
        )}
        {(options.length > 1 || scope === null) && (
          <button
            ref={opener}
            type="button"
            className="button button-text"
            aria-label={`${name}に資産を見せる範囲を選ぶ`}
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) setWanted(scope ?? 'none');
            }}
          >
            資産を見せる範囲を選ぶ
          </button>
        )}
      </>
    );
  }
  const isWidening = widensAssets(scope, wanted);
  const close = () => {
    setProblem(null);
    setWanted(undefined);
  };
  return (
    <div className="stack" ref={choices}>
      <AssetScopeField value={wanted} options={options} onChange={setWanted} />
      <p className="aside">
        {isWidening ? '広げるときは、鍵を開いて確かめます。' : '狭めると、すぐに変わります。'}
      </p>
      <ProblemText problem={problem} texts={REST_PROBLEMS} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) close();
          }}
        >
          戻る
        </button>
        <button
          type="button"
          className="button"
          aria-busy={busy}
          aria-disabled={busy || disabled}
          onClick={() => {
            if (busy || disabled) return;
            const change = { change: 'assets', scope: wanted } as const;
            // いまと同じ範囲でも送る。ほかの端末で広げてあって、一覧が古いことがある
            if (wanted === scope && wanted === 'all') close();
            else if (isWidening) onLoosen(change);
            else {
              setBusy(true);
              setProblem(null);
              void agents.tighten(id, change).then((found) => {
                setBusy(false);
                if (found) setProblem(found);
                else close();
              });
            }
          }}
        >
          決める
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}

export function AssetScopeField({
  value,
  options = AGENT_ASSET_SCOPES,
  onChange,
}: {
  value: AgentAssetScope;
  options?: readonly AgentAssetScope[];
  onChange: (value: AgentAssetScope) => void;
}) {
  const id = useId();
  return (
    <fieldset className="permissions">
      <legend>資産（株・投資信託・債券・金・暗号資産・MMF・現金など）を見せる範囲</legend>
      {options.map((scope) => (
        <div className="choice" key={scope}>
          <input
            id={`${id}-${scope}`}
            type="radio"
            name={id}
            checked={value === scope}
            aria-describedby={`${id}-${scope}-note`}
            onChange={() => {
              onChange(scope);
            }}
          />
          <div>
            <label htmlFor={`${id}-${scope}`}>{ASSET_SCOPES[scope].name}</label>
            <p id={`${id}-${scope}-note`}>{ASSET_SCOPES[scope].note}</p>
          </div>
        </div>
      ))}
    </fieldset>
  );
}
