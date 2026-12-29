import {
  AGENT_IDLE_DAYS,
  type AgentIdleDays,
  type AgentLoosening,
  loosensIdle,
} from '@torisetsu/domain/agent';
import { useEffect, useId, useRef, useState } from 'react';
import type { Agents } from '../application/agents.ts';
import type { AgentErrorCode, AgentRest } from '../application/ports.ts';
import { idleText, lastUsedText, REST_PROBLEMS } from './messages.ts';
import { Icon, ProblemText } from './parts.tsx';

/** いま使えるか。色だけでなく、文字と印で見分ける */
export function RestState({ rest: { paused, triedOn, isOutdated } }: { rest: AgentRest }) {
  if (isOutdated) {
    return (
      <>
        <p className="agent-state" data-state="outdated">
          <Icon name="pause" />
          もう使えません
        </p>
        <p>保管庫の鍵が替わりました。つなぐのをやめて、作り直してください。</p>
      </>
    );
  }
  return (
    <>
      <p className="agent-state" data-state={paused ?? 'usable'}>
        <Icon name={paused ? 'pause' : 'check'} />
        {paused === null && '使えます'}
        {paused === 'person' && '一時停止中'}
        {paused === 'idle' && '使わなかったので、一時停止中'}
      </p>
      {triedOn !== null && (
        <p className="problem">
          一時停止している間に、使おうとされました（{lastUsedText(triedOn)}
          ）。心当たりがなければ、つなぐのをやめてください。
        </p>
      )}
    </>
  );
}

interface RestProps {
  readonly id: string;
  readonly name: string;
  readonly rest: AgentRest;
  readonly agents: Agents;
  /** つながっていないなど */
  readonly disabled: boolean;
  /** 付け戻しで切り離されたアカウントでは、止めることだけができる */
  readonly writable: boolean;
  /** 鍵を開いてもらう */
  readonly onLoosen: (change: AgentLoosening) => void;
}

/** 止めるのは 1 回押すだけ。再開は、鍵を開いてから */
export function PauseButton({ id, name, rest, agents, disabled, writable, onLoosen }: RestProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AgentErrorCode | null>(null);
  const isPaused = rest.paused !== null;
  if (rest.isOutdated || (isPaused && !writable)) return null;
  const label = isPaused ? '再開する' : '一時停止する';
  return (
    <div className="stack">
      <button
        type="button"
        className="button"
        aria-label={`${name}を${label}`}
        aria-busy={busy}
        aria-disabled={disabled || busy}
        onClick={() => {
          if (disabled || busy) return;
          setProblem(null);
          if (isPaused) {
            onLoosen({ change: 'resume' });
            return;
          }
          setBusy(true);
          void agents.tighten(id, { change: 'pause' }).then((found) => {
            setBusy(false);
            setProblem(found);
          });
        }}
      >
        <Icon name={isPaused ? 'play' : 'pause'} />
        {label}
      </button>
      <ProblemText problem={problem} texts={REST_PROBLEMS} />
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}

/** 何日使わなかったら止めるか。選んでから「決める」で変える */
export function IdleSetting({ id, name, rest, agents, disabled, writable, onLoosen }: RestProps) {
  const [wanted, setWanted] = useState<AgentIdleDays | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AgentErrorCode | null>(null);
  const choices = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const isOpen = wanted !== undefined;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen) choices.current?.querySelector('select')?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);
  if (rest.isOutdated) return null;
  if (!isOpen) {
    return (
      <>
        <p>使わないとき：{idleText(rest.idleDays)}</p>
        {writable && (
          <>
            {rest.idleDays === null && (
              <p className="aside">日数を選ぶと、使わない間は自動で止められます。</p>
            )}
            <button
              ref={opener}
              type="button"
              className="button button-text"
              aria-label={`${name}が止まるまでの日数を変える`}
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) setWanted(rest.idleDays);
              }}
            >
              日数を変える
            </button>
          </>
        )}
      </>
    );
  }
  const isLoosening = loosensIdle(rest.idleDays, wanted);
  const close = () => {
    setProblem(null);
    setWanted(undefined);
  };
  return (
    <div className="stack" ref={choices}>
      <IdleDaysField value={wanted} onChange={setWanted} />
      <p className="aside">
        {isLoosening
          ? '長くするときは、鍵を開いて確かめます。'
          : 'もうその日数だけ使っていなければ、すぐに止まります。'}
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
            const change = { change: 'idle', idleDays: wanted } as const;
            if (wanted === rest.idleDays) close();
            else if (isLoosening) onLoosen(change);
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

const NEVER = 'never';

export function IdleDaysField({
  value,
  onChange,
}: {
  value: AgentIdleDays;
  onChange: (value: AgentIdleDays) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>使わないとき</label>
      <select
        id={id}
        value={value ?? NEVER}
        onChange={({ target }) => {
          onChange(AGENT_IDLE_DAYS.find((days) => String(days) === target.value) ?? null);
        }}
      >
        {AGENT_IDLE_DAYS.map((days) => (
          <option key={days} value={days}>
            {idleText(days)}
          </option>
        ))}
        <option value={NEVER}>{idleText(null)}</option>
      </select>
    </div>
  );
}
