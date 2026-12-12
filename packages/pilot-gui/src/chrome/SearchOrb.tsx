import { ui } from "../i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cx, isImeKey } from "../util.ts";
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
  /** 模型请求期间显示在 IFGO 标识旁的状态。 */
  status?: string | null;
  onPick: (id: string) => void;
  actionPanel?: ReactNode;
  searchSummary?: ReactNode;
  actionBusy?: boolean;
  voice?: { phase: "idle" | "starting" | "listening" | "finishing"; begin: () => void; finish: (cancelled?: boolean) => void };
}

/** 底部搜索，上方显示 IF 建议或搜索结果。 */
export function SearchOrb({ value, onChange, active, leaving, onActiveChange, suggestions, results, status, onPick, voice, actionPanel, searchSummary, actionBusy }: SearchOrbProps) {
  const typed = value.trim().length > 0;
  const panelVisible = active || leaving;
  const { visible, viewport, sentinel } = useIfgoFeed(suggestions, panelVisible && !typed);
  const list = typed ? results : visible;
  const listId = useId();
  const hintId = useId();
  const showHint = !value && (!voice || voice.phase === "idle");
  const [cursor, setCursor] = useState<{ id: string; index: number } | null>(null);
  const [keyboardCursor, setKeyboardCursor] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionScroll = useRef<HTMLDivElement>(null);
  const hasActionPanel = Boolean(actionPanel);
  const endPress = useRef<((cancelled: boolean) => void) | null>(null);
  const composing = useRef(false);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  useEffect(() => () => endPress.current?.(true), []);
  useEffect(() => {
    if (actionBusy || !voice) endPress.current?.(true);
  }, [actionBusy, voice]);

  const startPress = (e: PointerEvent<HTMLDivElement>) => {
    if (!voice || voice.phase !== "idle" || actionBusy || composing.current || !e.isPrimary ||
        e.button !== 0 || endPress.current || (e.target as Element).closest(".pt-orb-clear")) return;
    const box = e.currentTarget;
    const { pointerId, clientX, clientY } = e;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let recording: typeof voice | undefined;
    const finish = (cancelled: boolean) => {
      window.clearTimeout(timer);
      listeners.abort();
      endPress.current = null;
      if (box.hasPointerCapture(pointerId)) box.releasePointerCapture(pointerId);
      recording?.finish(cancelled);
    };
    const timer = window.setTimeout(() => {
      const currentVoice = voiceRef.current;
      if (!currentVoice || currentVoice.phase !== "idle") { finish(true); return; }
      try { box.setPointerCapture(pointerId); } catch { finish(true); return; }
      recording = currentVoice;
      inputRef.current?.focus();
      recording.begin();
    }, 440);
    endPress.current = finish;
    window.addEventListener("pointerup", event => {
      if (event.pointerId === pointerId) finish(false);
    }, options);
    window.addEventListener("pointercancel", event => {
      if (event.pointerId === pointerId) finish(true);
    }, options);
    window.addEventListener("pointermove", event => {
      if (event.pointerId === pointerId && !recording &&
          Math.hypot(event.clientX - clientX, event.clientY - clientY) > 10) finish(true);
    }, options);
    window.addEventListener("blur", () => finish(true), { signal: listeners.signal });
    box.addEventListener("lostpointercapture", event => {
      if (event instanceof window.PointerEvent && event.target === box && event.pointerId === pointerId) finish(true);
    }, options);
  };

  useLayoutEffect(() => {
    setCursor(null);
    setKeyboardCursor(false);
  }, [value, active]);

  const activeIndex = !cursor ? -1 : list[cursor.index]?.id === cursor.id
    ? cursor.index : list.findIndex(item => item.id === cursor.id);
  const pickIndex = cursor ? activeIndex : list.length ? 0 : -1;
  useLayoutEffect(() => {
    if (!active || !keyboardCursor || activeIndex < 0) return;
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [active, activeIndex, keyboardCursor, listId]);

  useLayoutEffect(() => {
    if (active && hasActionPanel && actionScroll.current) actionScroll.current.scrollTop = 0;
  }, [active, value, hasActionPanel]);

  return (
    <div className={cx("pt-orb", active && "is-active")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && (!actionPanel || e.relatedTarget !== null)) onActiveChange(false);
      }}
      onKeyDown={(e) => {
        if (e.target === inputRef.current) endPress.current?.(true);
        if (e.key !== "Escape" || actionBusy || composing.current || isImeKey(e.nativeEvent)) return;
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
        <div className={cx("pt-intents", !typed && "pt-intents--if", leaving && "is-leaving")}
          inert={leaving || undefined} aria-hidden={leaving || undefined}
          role={hasActionPanel ? "region" : undefined} aria-label={hasActionPanel ? "IFGO" : undefined}
          onMouseDown={e => {
            if (hasActionPanel) return;
            const control = (e.target as Element).closest("button, a, input, select, textarea");
            if (!control || control.getAttribute("role") === "option") e.preventDefault();
          }}>
          <div className="pt-intents-head">
            <div className="pt-intents-brand">
              <span className="pilot-ifgo-wordmark">IFGO</span>
              {status && <span className="pt-intents-status" role="status">{status}</span>}
            </div>
          </div>
          {actionPanel ? <div key="action" ref={actionScroll} className="pt-intents-scroll pt-intents-scroll--action">{actionPanel}{searchSummary}</div> : <div key={typed ? "results" : "suggestions"} className={typed ? "pt-intents-scroll" : "pilot-ifgo-feed"}
            ref={typed ? undefined : viewport} data-short={!typed && list.length < 2 || undefined}>
            {searchSummary}
            {!list.length && !status && <div className="pt-intents-empty" role="status">{typed ? ui("没有匹配项") : ui("暂无建议")}</div>}
            <div id={listId} role="listbox" aria-label={typed ? ui("搜索结果") : ui("IFGO 建议")}>
              {list.map((item, idx) => (
                <button
                  key={`${item.id}:${idx}`}
                  id={`${listId}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  data-keyboard-active={keyboardCursor && idx === activeIndex || undefined}
                  className={cx("pt-intent", typed ? idx === activeIndex && "is-selected" : "pilot-ifgo-line")}
                  onPointerMove={event => {
                    if (event.pointerType !== "mouse") return;
                    if (idx !== activeIndex) setCursor({ id: item.id, index: idx });
                    setKeyboardCursor(false);
                  }}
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
              ))}
            </div>
            {!typed && <span ref={sentinel} className="pilot-ifgo-sentinel" aria-hidden="true" />}
          </div>}
        </div>
      )}
      <div className={cx("pt-orb-box", voice && voice.phase !== "idle" && "pt-orb-recording")}
        role="search" onPointerDown={startPress}
        onClick={e => { if (e.target === e.currentTarget) inputRef.current?.focus(); }}
        onContextMenu={e => { if (endPress.current && voice?.phase !== "idle") e.preventDefault(); }}>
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
            role={hasActionPanel ? undefined : "combobox"}
            aria-expanded={hasActionPanel ? undefined : active}
            aria-controls={active && !hasActionPanel ? listId : undefined}
            aria-activedescendant={active && !hasActionPanel && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
            aria-autocomplete={hasActionPanel ? undefined : "list"}
            value={value}
            readOnly={actionBusy}
            placeholder={voice?.phase === "listening" ? ui("正在听，松手结束…") : voice?.phase === "starting" ? ui("正在开启麦克风…") : ui("我想……")}
            onChange={e => {
              voice?.finish(true);
              onChange(e.target.value);
            }}
            onFocus={() => onActiveChange(true)}
            onBlur={() => { composing.current = false; }}
            onClick={() => { if (!active) onActiveChange(true); }}
            onCompositionStart={() => {
              composing.current = true;
              endPress.current?.(true);
            }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(e) => {
              if (!active || hasActionPanel || composing.current || isImeKey(e.nativeEvent)) return;
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && list.length > 0) {
                e.preventDefault();
                const direction = e.key === "ArrowDown" ? 1 : -1;
                const index = activeIndex >= 0 ? (activeIndex + direction + list.length) % list.length
                  : direction === 1 ? 0 : list.length - 1;
                setKeyboardCursor(true);
                setCursor({ id: list[index]!.id, index });
              } else if (e.key === "Enter" && pickIndex >= 0) {
                e.preventDefault();
                onPick(list[pickIndex]!.id);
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
