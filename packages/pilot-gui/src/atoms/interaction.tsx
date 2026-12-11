import { useEffect, useRef, useState } from "react";
import { bool, cx, list, str } from "../util.ts";
import { EmbeddedToolbar, parseTabGroup } from "./toolbar.tsx";
import type { AtomProps } from "./types.ts";

export function TextComposer({ spec, host }: AtomProps) {
  const [value, setValue] = useState(str(spec.props.value));
  return (
    <textarea
      className="pt-composer"
      value={value}
      placeholder={str(spec.props.placeholder, "写点什么……")}
      onChange={(e) => {
        setValue(e.target.value);
        host.onAction(spec.id, "compose", e.target.value);
      }}
    />
  );
}

export function FileDropzone({ spec, host }: AtomProps) {
  const input = useRef<HTMLInputElement | null>(null);
  const [names, setNames] = useState<string[]>([]);
  return (
    <>
      <button type="button" className="pt-drop" onClick={() => input.current?.click()}>
        <span className="pt-drop-plus" aria-hidden="true">+</span>
        <span>{str(spec.props.hint, "添加作业文件")}</span>
        {names.length > 0 && <span className="pt-stream-meta">{names.join("、")}</span>}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={str(spec.props.accept) || undefined}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []).map((f) => f.name);
          setNames(files);
          host.onAction(spec.id, "files", files);
        }}
      />
    </>
  );
}

export function OptionPills({ spec, host }: AtomProps) {
  const options = list<{ id?: unknown; label?: unknown }>(spec.props.options);
  const propValue = str(spec.props.value);
  const [value, setValue] = useState(propValue);
  useEffect(() => {
    if (typeof spec.props.value === "string") setValue(spec.props.value);
  }, [spec.props.value]);
  return (
    <div className="pt-pills">
      {options.map((o, i) => {
        const id = str(o.id, String(i));
        return (
          <button
            key={id}
            type="button"
            className="pt-pill"
            aria-pressed={value === id}
            onClick={() => {
              setValue(id);
              host.onAction(spec.id, "pill", id);
            }}
          >
            {str(o.label, id)}
          </button>
        );
      })}
    </div>
  );
}

export function QuickFilterInput({ spec, host }: AtomProps) {
  const propValue = str(spec.props.value);
  const [value, setValue] = useState(propValue);
  useEffect(() => {
    if (typeof spec.props.value === "string") setValue(spec.props.value);
  }, [spec.props.value]);
  return (
    <input
      className="pt-filter"
      value={value}
      placeholder={str(spec.props.placeholder, "筛选……")}
      onChange={(e) => {
        setValue(e.target.value);
        host.onAction(spec.id, "filter", e.target.value);
      }}
    />
  );
}

export function ActionButton({ spec, host }: AtomProps) {
  const quiet = str(spec.props.tone) === "quiet";
  return (
    <button
      type="button"
      className={cx("pt-btn", quiet && "pt-btn--quiet")}
      onClick={() => host.onAction(spec.id, str(spec.props.action, "action"))}
    >
      {str(spec.props.label, "执行")}
    </button>
  );
}

/**
 * 所有高危写操作的唯一入口：两步确认（点开 → 确认）。
 * 没有自动触发路径；模型与定时器都到不了这里。
 */
export function ConfirmGate({ spec, host }: AtomProps) {
  const p = spec.props;
  const [armed, setArmed] = useState(false);
  const danger = bool(p.danger);
  const choices = parseTabGroup(p.choices);
  const heading = str(p.heading);
  if (!armed) {
    return (
      <div className="pt-gate-box">
        {heading && <div className="pt-card-label">{heading}</div>}
        {choices && <EmbeddedToolbar tabs={choices} host={host} compact />}
        <div className="pt-gate">
          <button type="button" className={cx("pt-btn", danger && "pt-btn--danger")} onClick={() => setArmed(true)}>
            {str(p.label, "执行")}
          </button>
          {str(p.warning) && <div className="pt-gate-warn">{str(p.warning)}</div>}
        </div>
      </div>
    );
  }
  return (
    <div className="pt-gate-box">
      {heading && <div className="pt-card-label">{heading}</div>}
      <div className="pt-gate">
        <div className="pt-gate-warn">{str(p.confirmPrompt, "这一步会写入学校系统，确认继续？")}</div>
        <div className="pt-gate-row">
          <button
            type="button"
            className={cx("pt-btn", danger && "pt-btn--danger")}
            onClick={() => {
              setArmed(false);
              host.onMutation(spec.id, str(p.action, "mutation"), p.payload);
            }}
          >
            {str(p.confirmLabel, "确认")}
          </button>
          <button type="button" className="pt-btn pt-btn--quiet" onClick={() => setArmed(false)}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
