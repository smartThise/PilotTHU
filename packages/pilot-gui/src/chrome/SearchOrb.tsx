import { ui } from "../i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cx } from "../util.ts";
import { useIfgoFeed } from "./ifgoFeed.ts";
import { DeadlineTime, type DeadlineLabel } from "./DeadlineTime.tsx";

export interface OrbItem {
  id: string;
  label: string;
  hint?: string;
  deadline?: DeadlineLabel;
  /** 仅在需消歧时显示的简短归属名 */
  path?: string;
}

export interface SearchOrbProps {
  value: string;
  onChange: (value: string) => void;
  active: boolean;
  leaving?: boolean;
  onActiveChange: (active: boolean) => void;
  suggestions: OrbItem[];
  results: OrbItem[];
  /** 意图面板右上角的轻状态字（如「意图理解」「模型重排」「语义理解中……」） */
  status?: string | null;
  onPick: (id: string) => void;
  actionPanel?: ReactNode;
  actionBusy?: boolean;
  voice?: { phase: "idle" | "starting" | "listening" | "finishing"; begin: () => void; finish: (cancelled?: boolean) => void };
}

/** 底部搜索，上方显示 IF 建议或搜索结果。 */
export function SearchOrb({ value, onChange, active, leaving, onActiveChange, suggestions, results, status, onPick, voice, actionPanel, actionBusy }: SearchOrbProps) {
  const typed = value.trim().length > 0;
  const panelVisible = active || leaving;
  const { visible, viewport, sentinel } = useIfgoFeed(suggestions, panelVisible && !typed);
  const list = typed ? results : visible;
  const listId = useId();
  const hintId = useId();
  const showHint = !value && (!voice || voice.phase === "idle");
  const [cursor, setCursor] = useState(0);
  const [keyboardCursor, setKeyboardCursor] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionScroll = useRef<HTMLDivElement>(null);
  const hasActionPanel = Boolean(actionPanel);
  const press = useRef<{ id: number; x: number; y: number; timer: number; started: boolean } | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  const clearPress = (cancelled = false) => {
    const current = press.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    press.current = null;
    if (current.started) voice?.finish(cancelled);
  };

  useEffect(() => () => {
    if (press.current) {
      window.clearTimeout(press.current.timer);
      if (press.current.started) voiceRef.current?.finish(true);
    }
    press.current = null;
  }, []);

  const startPress = (e: PointerEvent<HTMLDivElement>) => {
    if (!voice || voice.phase !== "idle" || e.button !== 0 || press.current || (e.target as Element).closest(".pt-orb-clear")) return;
    const element = e.target as Element;
    const current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: 0, started: false };
    press.current = current;
    element.setPointerCapture(e.pointerId);
    current.timer = window.setTimeout(() => {
      current.started = true;
      inputRef.current?.focus();
      voice.begin();
    }, 440);
  };

  useEffect(() => {
    setCursor(0);
    setKeyboardCursor(false);
  }, [value, active]);

  const safeCursor = list.length > 0 ? Math.min(cursor, list.length - 1) : -1;
  useLayoutEffect(() => {
    if (!active || !keyboardCursor || safeCursor < 0) return;
    document.getElementById(`${listId}-${safeCursor}`)?.scrollIntoView({ block: "nearest" });
  }, [active, keyboardCursor, listId, safeCursor]);

  useLayoutEffect(() => {
    if (active && hasActionPanel && actionScroll.current) actionScroll.current.scrollTop = 0;
  }, [active, value, hasActionPanel]);

  return (
    <div className={cx("pt-orb", active && "is-active")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && (!actionPanel || e.relatedTarget !== null)) onActiveChange(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || actionBusy) return;
        if (value) {
          onChange("");
          inputRef.current?.focus();
        } else {
          onActiveChange(false);
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }
      }}
    >
      {panelVisible && (
        <div id={listId} className={cx("pt-intents", !typed && "pt-intents--if", leaving && "is-leaving")}
          inert={leaving || undefined} aria-hidden={leaving || undefined}
          role={actionPanel ? "region" : "listbox"} aria-label={actionPanel ? "IFGO" : typed ? ui("搜索结果") : ui("IFGO 建议")}
          onMouseDown={e => {
            if (!actionPanel || (e.target as Element).closest("button")) e.preventDefault();
          }}>
          <div className="pt-intents-head">
            <span className={typed && !actionPanel ? "pt-intents-title" : "pilot-ifgo-wordmark"}>{typed && !actionPanel ? ui("搜索结果") : "IFGO"}</span>
            {typed && !actionPanel && status && <span key={status} className="pt-intents-status">{status}</span>}
          </div>
          {actionPanel ? <div key="action" ref={actionScroll} className="pt-intents-scroll pt-intents-scroll--action">{actionPanel}</div> : <div key={typed ? "results" : "suggestions"} className={typed ? "pt-intents-scroll" : "pilot-ifgo-feed"}
            ref={typed ? undefined : viewport} data-short={!typed && list.length < 2 || undefined}>
            {list.length === 0 ? (
              <div className="pt-intents-empty">{typed ? ui("没有匹配项") : ui("暂无建议")}</div>
            ) : (
              list.map((item, idx) => (
                <button
                  key={`${item.id}:${idx}`}
                  id={`${listId}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === safeCursor}
                  data-keyboard-active={keyboardCursor && idx === safeCursor || undefined}
                  className={cx("pt-intent", typed ? idx === safeCursor && "is-selected" : "pilot-ifgo-line")}
                  onPointerMove={() => { setCursor(idx); setKeyboardCursor(false); }}
                  onClick={() => onPick(item.id)}
                >
                  <span className="pt-intent-main">
                    <span className="pt-intent-label">{item.label}</span>
                    {(item.path || item.hint || item.deadline) && (
                      <span className="pt-intent-context">
                        {item.path && <span className="pt-intent-path">{item.path}</span>}
                        {item.deadline ? <DeadlineTime deadline={item.deadline} /> :
                          item.hint && item.hint !== item.path && item.hint !== item.label && <span className="pt-intent-hint">{item.hint}</span>}
                      </span>
                    )}
                  </span>
                </button>
              ))
            )}
            {!typed && <span ref={sentinel} className="pilot-ifgo-sentinel" aria-hidden="true" />}
          </div>}
        </div>
      )}
      <div className={cx("pt-orb-box", voice && voice.phase !== "idle" && "pt-orb-recording")}
        role="search" onPointerDown={startPress} onPointerUp={() => clearPress()}
        onPointerCancel={() => clearPress(true)} onLostPointerCapture={() => clearPress(true)}
        onPointerMove={e => {
          const current = press.current;
          if (current && e.pointerId === current.id && !current.started && Math.hypot(e.clientX - current.x, e.clientY - current.y) > 10) clearPress(true);
        }}
        onContextMenu={e => { if (press.current?.started) e.preventDefault(); }}>
        <span className="pt-orb-icon" aria-hidden="true" onClick={() => inputRef.current?.focus()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.6-3.6" />
          </svg>
        </span>
        <label className="pt-orb-field">
          <input
            ref={inputRef}
            className="pt-orb-input"
            aria-label={ui("搜索校园功能")}
            aria-describedby={showHint ? hintId : undefined}
            role="combobox"
            aria-expanded={active}
            aria-controls={active ? listId : undefined}
            aria-activedescendant={active && !actionPanel && safeCursor >= 0 ? `${listId}-${safeCursor}` : undefined}
            aria-autocomplete={actionPanel ? "none" : "list"}
            value={value}
            readOnly={actionBusy}
            placeholder={voice?.phase === "listening" ? ui("正在听，松手结束…") : voice?.phase === "starting" ? ui("正在开启麦克风…") : ui("我想……")}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => onActiveChange(true)}
            onClick={() => { if (!active) onActiveChange(true); }}
            onKeyDown={(e) => {
              if (actionPanel || e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" && list.length > 0) {
                e.preventDefault();
                setKeyboardCursor(true);
                setCursor((c) => (c + 1) % list.length);
              } else if (e.key === "ArrowUp" && list.length > 0) {
                e.preventDefault();
                setKeyboardCursor(true);
                setCursor((c) => (c - 1 + list.length) % list.length);
              } else if (e.key === "Enter" && safeCursor >= 0 && list[safeCursor]) {
                e.preventDefault();
                onPick(list[safeCursor]!.id);
                inputRef.current?.blur();
              }
            }}
          />
          {showHint && <span id={hintId} className="pt-orb-hint">{ui("搜索或描述你的需求")}</span>}
        </label>
        {voice && !actionBusy && (
          <button type="button" className="pt-orb-voice" aria-label={ui("按住说话")} title={ui("按住说话")}
            onMouseDown={e => e.preventDefault()}
            onClick={e => {
              if (e.detail !== 0) return;
              if (voice.phase === "idle") voice.begin();
              else voice.finish();
            }}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3" />
            </svg>
          </button>
        )}
        {value && (
          <button
            type="button"
            className="pt-orb-clear"
            aria-label={ui("清空搜索")}
            disabled={actionBusy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              inputRef.current?.focus();
            }}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
