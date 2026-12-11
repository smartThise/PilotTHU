import { useCallback, useEffect, useRef, useState } from "react";
import { ui } from "@pilotthu/gui";
import type { PilotBrain } from "@pilotthu/brain";
import { requestPilotJson } from "./diagnostics.ts";
import { NS_LABEL, type DaemonOperation } from "./opRunner.tsx";

interface CommandStatus {
  supported: boolean;
  enabled?: boolean;
  traceEnabled?: boolean;
  endpoint?: string;
  token?: string | null;
}
interface Response<T> { ok?: boolean; value?: T }
interface TraceState { scope?: string; enabled: boolean; contribution?: unknown }
interface Installed { pilotthu: string; onethu: string; bin: string; onPath: boolean }
const traceEndpoint = "/__pilot/command/trace";
const settingsEndpoint = "/__pilot/command/settings";
const json = (method: "POST" | "PUT", body: object) => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export function useCommandTrace(brain: PilotBrain, owner: string | null, revision: number) {
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration(value => value + 1), []);
  const scope = useRef<string | null>(null);
  const lastSent = useRef("");
  useEffect(() => {
    if (!owner) return;
    let alive = true;
    void requestPilotJson<Response<TraceState>>(traceEndpoint).then(({ value }) => {
      if (!alive || !value?.enabled || !value.scope) return;
      brain.setLearningCollection(true, value.contribution, "debug");
      scope.current = value.scope;
      lastSent.current = JSON.stringify(brain.learningContribution("debug"));
    }).catch(() => undefined);
    return () => {
      alive = false;
      scope.current = null;
      brain.setLearningCollection(false, undefined, "debug");
    };
  }, [brain, owner, generation]);

  useEffect(() => {
    if (!owner) return;
    const save = (keepalive = false) => {
      const current = scope.current;
      const contribution = brain.learningContribution("debug");
      const text = JSON.stringify(contribution);
      if (!current || !contribution || lastSent.current === text) return;
      lastSent.current = text;
      void requestPilotJson<Response<unknown>>(traceEndpoint, {
        ...json("PUT", { scope: current, contribution }), keepalive,
      }).then(({ ok }) => {
        if (!ok && scope.current === current && lastSent.current === text) lastSent.current = "";
      }).catch(() => {
        if (scope.current === current && lastSent.current === text) lastSent.current = "";
      });
    };
    const timer = window.setTimeout(() => save(), 300);
    const onPageHide = () => save(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [brain, revision, owner, generation]);
  return refresh;
}

const ALIAS_PREFIX = /^(?:\/|op:\s*|(?:onethu|pilotthu)\s+(?:call\s+|schema\s+)?)/i;
const DOTTED_OPERATION = /^[a-z][a-z\d]*\.[a-z][a-z\w.-]*$/i;
export function commandSearchText(query: string) {
  const clean = query.trim();
  if (clean.toLowerCase() === "learn_trace") return "pilotthu.learn_trace";
  if (!ALIAS_PREFIX.test(clean)) return DOTTED_OPERATION.test(clean) ? clean : null;
  const command = clean.replace(ALIAS_PREFIX, "").trim();
  return command === "learn_trace" ? "pilotthu.learn_trace" : command.replace(/^(\w+)\s+([\w-]+)$/, "$1.$2");
}

export function CommandAccessPanel({ operations, openOperation, signedIn, refreshTrace }: {
  operations: DaemonOperation[];
  openOperation: (name: string) => void;
  signedIn: boolean;
  refreshTrace: () => void;
}) {
  const [status, setStatus] = useState<CommandStatus | null>(null);
  const [installed, setInstalled] = useState<Installed | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  useEffect(() => {
    let alive = true;
    void requestPilotJson<Response<CommandStatus>>(settingsEndpoint)
      .then(({ value }) => { if (alive && value) setStatus(value); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [signedIn]);

  async function configure(change: Pick<CommandStatus, "enabled" | "traceEnabled">) {
    const starting = change.enabled === true || change.traceEnabled === true;
    if (starting && !window.confirm(ui(change.traceEnabled ? "允许本机命令查看此账号今后的学习轨迹？" :
      "允许本机命令和 Agent 使用当前 PilotTHU 会话？"))) return;
    setBusy(true);
    try {
      const { value } = await requestPilotJson<Response<CommandStatus>>(settingsEndpoint, json("POST", {
        action: "configure", ...change, confirm: true,
      }));
      if (value) {
        setStatus(value);
        if (change.traceEnabled !== undefined) refreshTrace();
      }
    } catch { /* Diagnostics captures request errors. */ }
    finally { setBusy(false); }
  }

  async function install() {
    setBusy(true);
    try {
      const { value } = await requestPilotJson<Response<Installed>>(settingsEndpoint,
        json("POST", { action: "install", confirm: true }));
      if (value) setInstalled(value);
    } catch { /* Diagnostics captures request errors. */ }
    finally { setBusy(false); }
  }

  const term = (commandSearchText(search) ?? search.trim()).toLowerCase();
  const found = term ? operations.filter(op => {
    const namespace = op.name.split(".")[0] ?? "";
    const label = NS_LABEL[namespace] ?? "";
    return `${op.name} ${op.description} ${label} ${ui(label)}`.toLowerCase().includes(term);
  }) : [];
  return (
    <section className="pilot-pref-group" aria-labelledby="pilot-command-heading">
      <h2 id="pilot-command-heading">{ui("命令兼容")}</h2>
      {status?.supported && <>
        <label className="pilot-pref-row">
          <span><strong>{ui("终端与 Agent 访问")}</strong><small>{ui("允许本机命令复用当前会话。终端写入需要 --confirm。")}</small></span>
          <input type="checkbox" role="switch" checked={status.enabled === true} disabled={busy}
            onChange={event => void configure({ enabled: event.target.checked })} />
        </label>
        <label className="pilot-pref-row">
          <span><strong>{ui("学习轨迹调试")}</strong><small>{ui("允许 learn_trace 查看授权后的 IFGO 选择和偏好权重。")}</small></span>
          <input type="checkbox" role="switch" checked={status.traceEnabled === true} disabled={busy || !signedIn}
            onChange={event => void configure({ traceEnabled: event.target.checked })} />
        </label>
        {status.endpoint ? <div className="pilot-pref-row">
          <div><strong>{ui("本机请求地址")}</strong><small><code>{status.endpoint}</code></small></div>
          {status.token && <button type="button" className="pilot-tool" onClick={() => {
            void navigator.clipboard?.writeText("Authorization: Bearer " + status.token).catch(() => undefined);
          }}>{ui("复制访问令牌")}</button>}
        </div> : <div className="pilot-pref-row">
          <div><strong>{ui("安装终端入口")}</strong><small>{ui("安装 pilotthu，未检测到 OneTHU 时也安装 onethu。")}</small></div>
          <button type="button" className="pilot-tool" disabled={busy} onClick={() => void install()}>{ui("安装")}</button>
        </div>}
        {installed && <div role="status">
          <p><code>pilotthu</code> · {ui(installed.pilotthu === "installed" ? "可用" : "保留已有入口")}</p>
          <p><code>onethu</code> · {ui(installed.onethu === "installed" ? "可用" : "保留已有入口")}</p>
          {!installed.onPath && <p>{ui("终端 PATH 需包含")} <code>{installed.bin}</code></p>}
        </div>}
      </>}
      <div className="pt-command-search">
        <label htmlFor="pilot-command-search">{ui("搜索兼容命令")}</label>
        <input id="pilot-command-search" type="search" placeholder="onethu learn courses" value={search}
          onChange={event => setSearch(event.target.value)} />
        {term && (found.length ? <div className="pt-command-matches">
          {found.map(op => <button type="button" key={op.name} onClick={() => openOperation(op.name)}>
            <code>{op.name}</code><small>{ui(op.mutation ? "写入" : "只读")}</small>
          </button>)}
        </div> : <p>{ui("没有匹配的命令")}</p>)}
      </div>
    </section>
  );
}
