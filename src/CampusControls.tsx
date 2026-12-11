import { ui } from "@pilotthu/gui";
import { useEffect, useState, type ReactNode } from "react";
import { requestPilotJson } from "./diagnostics.ts";
import { isTauriRuntime, openCampusExternal } from "./runtimeBridge.ts";

type Reply<T> = { ok: true; value: T } | { ok: false; code?: string };
export type CampusQuery<T> = { state: "idle" | "loading" } | { state: "error"; code?: string } | { state: "ready"; value: T };

export function campusCall<T>(method: string, args: unknown[], options?: { signal?: AbortSignal; confirm?: true; includeSelf?: true }) {
  return requestPilotJson<Reply<T>>("/__pilot/real/call", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ method, args, confirm: options?.confirm, includeSelf: options?.includeSelf }),
    signal: options?.signal,
  }, method);
}

export function useCampusQuery<T>(method: string, args: unknown[] | null, revision: number): CampusQuery<T> {
  const argKey = args === null ? null : JSON.stringify(args);
  const [result, setResult] = useState<{ key: string; query: CampusQuery<T> }>();
  const key = JSON.stringify([method, argKey, revision]);
  useEffect(() => {
    if (argKey === null) return;
    const controller = new AbortController();
    const finish = (query: CampusQuery<T>) => {
      if (!controller.signal.aborted) setResult({ key, query });
    };
    void campusCall<T>(method, JSON.parse(argKey), { signal: controller.signal })
      .then(reply => finish(reply.ok ? { state: "ready", value: reply.value } : { state: "error", code: reply.code }))
      .catch(() => finish({ state: "error" }));
    return () => controller.abort();
  }, [method, argKey, key]);
  if (argKey === null) return { state: "idle" };
  return result?.key === key ? result.query : { state: "loading" };
}

export type PickOption = { value: string | number; label: string; disabled?: boolean };
export function Picker({ label, value, options, onChange }: {
  label: string; value: string | number; options: PickOption[]; onChange: (value: string) => void;
}) {
  return <label className="pr-field">
    <span>{ui(label)}</span>
    <select value={value} onChange={event => onChange(event.target.value)} disabled={!options.some(option => !option.disabled)}>
      <option value="" disabled>{ui("请选择")}</option>
      {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
    </select>
  </label>;
}

export function QueryStatus({ query, empty, onRetry, loading = "正在读取预约信息…", error = "暂时无法读取预约信息" }: {
  query: CampusQuery<unknown>; empty?: string; onRetry: () => void; loading?: string; error?: string;
}) {
  if (query.state === "loading") return <p className="pr-note" role="status">{ui(loading)}</p>;
  if (query.state === "error") return <p className="pr-note" role="status">
    {ui(error)} <button className="pilot-tool" onClick={onRetry}>{ui("重试")}</button>
  </p>;
  return empty && query.state === "ready" ? <p className="pr-note">{ui(empty)}</p> : null;
}

export function AllowCampusWrite({ onAllow, scope = "action" }: { onAllow: () => void; scope?: "action" | "page" }) {
  return <p className="pr-note">
    {ui("全局写入已暂停。")}{" "}
    <button type="button" className="pilot-tool" onClick={onAllow}>{ui(scope === "page" ? "允许在此页操作" : "仅允许本次操作")}</button>
  </p>;
}

export function campusUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password &&
      (url.hostname === "tsinghua.edu.cn" || url.hostname.endsWith(".tsinghua.edu.cn"))) return url.href;
  } catch { /* Some directory rows have no published link. */ }
  return undefined;
}

export function CampusLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  const href = campusUrl(url);
  if (!href) return null;
  return <a href={href} className={className} target="_blank" rel="noopener noreferrer" onClick={event => {
    if (!isTauriRuntime()) return;
    event.preventDefault();
    void openCampusExternal(href).catch(() => window.location.assign(href));
  }}>{children}</a>;
}
