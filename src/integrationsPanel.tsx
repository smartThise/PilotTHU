import { ui } from "@pilotthu/gui";
import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { reportPilotError, requestPilotJson } from "./diagnostics.ts";
import { isTauriRuntime, pilotServiceWeb } from "./runtimeBridge.ts";

export interface IntegrationsSummary {
  ok: boolean;
  authenticated: boolean;
  cloud: { configured: boolean; account: string | null };
  mail: { configured: boolean; email: string | null };
  exthw: { configured: boolean; sources: string[] };
}

const JUDGES = [
  { id: "tuoj", label: "TUOJ AI", campus: true },
  { id: "tuojClassic", label: "经典版 OJ", campus: true },
  { id: "dsa", label: "数据结构 OJ", campus: false },
  { id: "tyche", label: "Tyche", campus: false },
] as const;

export type IntegrationPanel = "cloud" | "mail" | "yuketang" | "oj";
type WebService = "cloud" | "yuketang";
type LoginMethod = "campus" | "password" | "cookie" | "qr" | "web";
type Reply = { ok: boolean; code?: string };
const HEADERS = { "Content-Type": "application/json", Accept: "application/json" };
const WEB_LOGIN: Record<WebService, string> = {
  cloud: "https://cloud.tsinghua.edu.cn/profile/",
  yuketang: "https://pro.yuketang.cn/web",
};

function confirmedOp(method: string, args: unknown[] = []) {
  return requestPilotJson<Reply>("/__pilot/real/call", {
    method: "POST", headers: HEADERS, body: JSON.stringify({ method, args, confirm: true }),
  }, method);
}

function loginRequest<T extends Reply>(
  source: string, action: string, values: Record<string, unknown> = {}, signal?: AbortSignal,
) {
  return requestPilotJson<T>("/__pilot/real/integrations/login", {
    method: "POST", headers: HEADERS, body: JSON.stringify({ source, action, confirm: true, ...values }), signal,
  }, `integrations.${source}.${action}`);
}

function RainQr({ onConnected, onFailure }: { onConnected: () => void; onFailure?: () => void }) {
  const [qr, setQr] = useState<{ id: string; qrContent: string; expires: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const failure = useRef(onFailure);
  failure.current = onFailure;
  useEffect(() => {
    if (!qr) return;
    const controller = new AbortController();
    let retry = 0;
    const check = async () => {
      if (Date.now() >= qr.expires) { setQr(null); failure.current?.(); return; }
      try {
        const result = await loginRequest<Reply & { state?: string }>("yuketang", "qr-poll", { id: qr.id }, controller.signal);
        if (controller.signal.aborted) return;
        if (result.state === "ready") { setQr(null); onConnectedRef.current(); return; }
        if (!result.ok || result.state === "expired") { setQr(null); failure.current?.(); return; }
      } catch {
        if (controller.signal.aborted) return;
      }
      retry = window.setTimeout(check, 1400);
    };
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      void loginRequest("yuketang", "qr-cancel", { id: qr.id }).catch(() => undefined);
    };
  }, [qr]);

  const start = async () => {
    setLoading(true);
    try {
      const result = await loginRequest<Reply & { id?: string; qrContent?: string; expires?: number }>("yuketang", "qr-start");
      if (result.ok && result.id && result.qrContent && result.expires) {
        setQr({ id: result.id, qrContent: result.qrContent, expires: result.expires });
      } else onFailure?.();
    } catch { onFailure?.(); }
    finally { setLoading(false); }
  };
  return qr ? (
    <div className="pilot-integration-qr">
      <QRCodeSVG value={qr.qrContent} size={148} marginSize={3} title={ui("荷塘雨课堂登录二维码")} />
      <span>{ui("用微信或雨豆扫描，并在手机上确认")}</span>
      <button type="button" className="pilot-tool" onClick={() => setQr(null)}>{ui("取消扫码")}</button>
    </div>
  ) : <button type="button" className="pt-pill pt-pill--sm" disabled={loading} onClick={() => void start()}>
    {loading ? ui("正在获取二维码…") : ui("获取登录二维码")}
  </button>;
}

function WebLogin({ service, onConnected, onFailure }: { service: WebService; onConnected: () => void; onFailure?: () => void }) {
  const canCaptureWebLogin = isTauriRuntime() && !/iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => () => {
    if (opened) void pilotServiceWeb(service, "close").catch(() => undefined);
  }, [opened, service]);
  if (!canCaptureWebLogin) {
    return <a className="pilot-tool" href={WEB_LOGIN[service]} target="_blank" rel="noreferrer">{ui("打开官方网页登录")}</a>;
  }
  const open = async () => {
    setBusy(true);
    try {
      await pilotServiceWeb(service, "open");
      if (mounted.current) setOpened(true);
      else await pilotServiceWeb(service, "close");
    } catch (error) {
      reportPilotError(`integrations.${service}.open`, error);
      onFailure?.();
    }
    finally { setBusy(false); }
  };
  const transfer = async () => {
    setBusy(true);
    try {
      const cookie = await pilotServiceWeb(service, "read");
      if (!cookie) {
        reportPilotError(`integrations.${service}.web`, "SERVICE_WEB_SESSION_REQUIRED");
        onFailure?.();
        return;
      }
      if (!mounted.current) return;
      const result = await loginRequest(service, "web", { cookie });
      if (result.ok) { setOpened(false); onConnected(); }
      else onFailure?.();
    } catch (error) {
      onFailure?.();
      if (typeof error === "string") reportPilotError(`integrations.${service}.web`, error);
    } finally { setBusy(false); }
  };
  return <div className="pilot-int-actions">
    <button type="button" className="pilot-tool" disabled={busy} onClick={() => void open()}>{ui("打开官方网页登录")}</button>
    {opened && <button type="button" className="pt-pill pt-pill--sm" disabled={busy} onClick={() => void transfer()}>{ui("我已登录，连接 PilotTHU")}</button>}
  </div>;
}

function CookieLogin({ source, connected, busy, onAction }: {
  source: string; connected: boolean; busy: boolean;
  onAction: (request: () => Promise<Reply>) => void;
}) {
  const [cookie, setCookie] = useState("");
  const label = ui(source === "cloud" ? "云盘 API 令牌" : "登录 Cookie");
  return <form className="pilot-int-form" onSubmit={event => {
    event.preventDefault();
    const value = cookie.trim();
    if (!value || busy) return;
    setCookie("");
    onAction(() => source === "cloud" ? confirmedOp("cloud.configure", [value]) : confirmedOp("exthw.configure", [source, { cookie: value }]));
  }}>
    <input className="pilot-int-input" aria-label={label} placeholder={label} type="password" autoComplete="off"
      value={cookie} onChange={e => setCookie(e.target.value)} />
    <button type="submit" className="pt-pill pt-pill--sm" disabled={busy || !cookie.trim()}>{connected ? ui("更新授权") : ui("连接")}</button>
  </form>;
}

export function ThirdPartyAuthPanel({ mode, refreshKey, initialPanel, onlyPanel, onConnectionState, onChanged, onFeedback }: {
  mode: "mock" | "real";
  refreshKey?: number;
  initialPanel?: IntegrationPanel;
  onlyPanel?: WebService;
  onConnectionState?: (configured: boolean) => void;
  onChanged?: () => void;
  onFeedback: (msg: string) => void;
}) {
  const [summary, setSummary] = useState<IntegrationsSummary | null>(null);
  const [open, setOpen] = useState<IntegrationPanel | null>(onlyPanel ?? initialPanel ?? null);
  const [method, setMethod] = useState<LoginMethod>((onlyPanel ?? initialPanel) === "yuketang" ? "qr" : "campus");
  const [judgeId, setJudgeId] = useState<string>("tuoj");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [mailAddr, setMailAddr] = useState("");
  const [mailCode, setMailCode] = useState("");
  const [busy, setBusy] = useState(false);
  const judge = JUDGES.find(item => item.id === judgeId) ?? JUDGES[0];
  const sources = summary?.exthw.sources ?? [];
  const collegeCloud = summary?.cloud.configured === true;
  const rain = sources.includes("yuketang");
  const configured = onlyPanel === "cloud" ? collegeCloud : rain;
  const judgeConnected = sources.includes(judge.id);

  const load = useCallback(async () => {
    if (mode !== "real") return;
    try {
      const next = await requestPilotJson<IntegrationsSummary>("/__pilot/real/integrations");
      if (next.ok && next.cloud && next.mail && Array.isArray(next.exthw?.sources)) setSummary(next);
      else if (next.ok) reportPilotError("settings.integrations", "INTEGRATION_STATUS_INCOMPLETE");
    } catch { /* Captured by the request client. */ }
  }, [mode]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => {
    if (onlyPanel && summary) onConnectionState?.(configured);
  }, [onlyPanel, summary, onConnectionState, configured]);

  const completed = useCallback((label: string, refresh: "cloud" | "homework" | null = null) => {
    onFeedback(ui("{service}已连接", { service: ui(label) }));
    void load();
    if (refresh === "cloud") onChanged?.();
    if (refresh === "homework") void confirmedOp("exthw.refresh").then(() => onChanged?.()).catch(() => undefined);
  }, [load, onFeedback, onChanged]);
  const rainConnected = useCallback(() => completed("荷塘雨课堂", "homework"), [completed]);
  const cloudConnected = useCallback(() => completed("清华云盘", "cloud"), [completed]);

  const failed = onlyPanel ? () => onFeedback(ui("连接暂未完成，可以重试或稍后设置。")) : undefined;
  const run = async (request: () => Promise<Reply>, done: () => void) => {
    setBusy(true);
    try { (await request()).ok ? done() : failed?.(); }
    catch { failed?.(); }
    finally { setBusy(false); }
  };
  const chooseMethod = (value: LoginMethod) => { setPassword(""); setMethod(value); };
  const toggle = (panel: IntegrationPanel) => {
    setOpen(value => value === panel ? null : panel);
    setUsername("");
    chooseMethod(panel === "yuketang" ? "qr" : panel === "oj" && !judge.campus ? "password" : "campus");
  };
  const tabs = (items: ReadonlyArray<readonly [LoginMethod, string]>) => (
    <div className="pt-pills">
      {items.map(([key, label]) => <button type="button" key={key} className="pt-pill pt-pill--sm"
        aria-pressed={method === key} onClick={() => chooseMethod(key)}>{ui(label)}</button>)}
    </div>
  );
  const row = (panel: IntegrationPanel, label: string, status: string) => (
    <div className="pilot-settings-row">
      <strong>{ui(label)}</strong>
      <div className="pilot-settings-right">
        <span className="pilot-settings-value">{ui(status)}</span>
        <button type="button" className="pilot-tool" aria-label={ui("管理{service}", { service: ui(label) })} aria-expanded={open === panel} onClick={() => toggle(panel)}>
          {open === panel ? ui("收起") : ui("管理")}
        </button>
      </div>
    </div>
  );
  const disconnect = (label: string, operation: string, args: unknown[], onDone?: () => void) => {
    if (!window.confirm(ui("断开{service}的授权？", { service: ui(label) }))) return;
    void run(() => confirmedOp(operation, args), () => { onFeedback(ui("已断开{service}", { service: ui(label) })); void load(); onDone?.(); });
  };

  if (mode !== "real") return null;
  const cloudForm = <div className="pilot-int-form">
      {tabs([["campus", ui("自动连接")], ["web", ui("官方网页登录")], ["cookie", ui("API 令牌")]])}
      {method === "campus" && <button type="button" className="pt-pill pt-pill--sm" disabled={busy}
        onClick={() => void run(() => requestPilotJson<Reply>("/__pilot/cloud/auto-connect", { method: "POST" }), cloudConnected)}>
        {collegeCloud ? ui("重新自动连接") : ui("使用清华会话连接")}
      </button>}
      {method === "web" && <WebLogin service="cloud" onConnected={cloudConnected} onFailure={failed} />}
      {method === "cookie" && <CookieLogin source="cloud" connected={collegeCloud} busy={busy} onAction={request => void run(request, cloudConnected)} />}
      {!onlyPanel && collegeCloud && <button type="button" className="pilot-tool" disabled={busy}
        onClick={() => disconnect("清华云盘", "cloud.disconnect", [], onChanged)}>{ui("断开云盘")}</button>}
    </div>;
  const rainForm = <div className="pilot-int-form">
      {tabs([["qr", ui("微信 / 雨豆扫码")], ["web", ui("官方网页登录")], ["cookie", ui("导入 Cookie")]])}
      {method === "qr" && <RainQr onConnected={rainConnected} onFailure={failed} />}
      {method === "web" && <WebLogin service="yuketang" onConnected={rainConnected} onFailure={failed} />}
      {method === "cookie" && <CookieLogin source="yuketang" connected={rain} busy={busy} onAction={request => void run(request, rainConnected)} />}
      {!onlyPanel && rain && <button type="button" className="pilot-tool" disabled={busy} onClick={() => disconnect("荷塘雨课堂", "exthw.disconnect", ["yuketang"], onChanged)}>{ui("断开雨课堂")}</button>}
    </div>;
  if (onlyPanel) {
    return <div className="pilot-int-group">
      {configured && <p className="pilot-event-note" role="status">{ui("已连接")}</p>}
      {onlyPanel === "cloud" ? cloudForm : rainForm}
    </div>;
  }

  return <div className="pilot-int-group">
    {row("cloud", ui("清华云盘"), collegeCloud ? summary?.cloud.account || "已连接" : ui("未连接"))}
    {open === "cloud" && cloudForm}
    {row("yuketang", ui("荷塘雨课堂"), rain ? ui("已连接") : ui("未连接"))}
    {open === "yuketang" && rainForm}

    {row("oj", "OJ", ui("{done} / {total} 已连接", { done: JUDGES.filter(item => sources.includes(item.id)).length, total: JUDGES.length }))}
    {open === "oj" && <div className="pilot-int-form">
      <label className="pilot-pref-row">{ui("平台")} <select className="pv-select" value={judge.id} onChange={event => {
        const value = JUDGES.find(item => item.id === event.target.value);
        if (value) { setJudgeId(value.id); setUsername(""); chooseMethod(value.campus ? "campus" : "password"); }
      }}>
        {JUDGES.map(item => <option key={item.id} value={item.id}>{ui(item.label)}</option>)}
      </select></label>
      {tabs([...(judge.campus ? [["campus", ui("清华统一认证")] as const] : []), ["password", ui("账号密码")], ["cookie", ui("导入 Cookie")]])}
      {method === "campus" && <button type="button" className="pt-pill pt-pill--sm" disabled={busy}
        onClick={() => void run(() => loginRequest(judge.id, "campus"), () => completed(judge.label, "homework"))}>{ui("使用清华会话登录")}</button>}
      {method === "password" && <form className="pilot-int-form" onSubmit={e => {
        e.preventDefault();
        if (!username.trim() || !password || busy) return;
        const credentials = { username: username.trim(), password };
        setPassword("");
        void run(() => loginRequest(judge.id, "password", credentials), () => completed(judge.label, "homework"));
      }}>
        <input className="pilot-int-input" aria-label={judge.id === "dsa" ? ui("OJ 邮箱") : ui("OJ 账号")} placeholder={judge.id === "dsa" ? ui("OJ 邮箱") : ui("OJ 账号")}
          type={judge.id === "dsa" ? "email" : "text"} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} />
        <input className="pilot-int-input" aria-label={ui("OJ 密码")} placeholder={ui("OJ 密码")} type="password"
          autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
        <button type="submit" className="pt-pill pt-pill--sm" disabled={busy || !username.trim() || !password}>{ui("登录 OJ")}</button>
      </form>}
      {method === "cookie" && <CookieLogin key={judge.id} source={judge.id} connected={judgeConnected} busy={busy}
        onAction={request => void run(request, () => completed(judge.label, "homework"))} />}
      {judgeConnected && <button type="button" className="pilot-tool" disabled={busy} onClick={() => disconnect(judge.label, "exthw.disconnect", [judge.id], onChanged)}>{ui("断开当前 OJ")}</button>}
    </div>}

    {sources.length > 0 && <button className="pilot-tool" type="button" disabled={busy} onClick={() =>
      void run(() => confirmedOp("exthw.refresh"), () => { onFeedback("已同步外部作业"); onChanged?.(); })}>{ui("同步外部作业")}</button>}

    {row("mail", ui("清华邮箱与日历"), summary?.mail.configured ? summary.mail.email || "已连接" : ui("未连接"))}
    {open === "mail" && <form className="pilot-int-form" onSubmit={e => {
      e.preventDefault();
      const args = [mailAddr.trim(), mailCode.trim()];
      if (!args.every(Boolean) || busy) return;
      setMailCode("");
      void run(() => confirmedOp("mail.configure", args), () => completed("清华邮箱与日历"));
    }}>
      <input className="pilot-int-input" type="email" aria-label={ui("清华邮箱地址")} placeholder={ui("清华邮箱地址")} value={mailAddr} onChange={e => setMailAddr(e.target.value)} />
      <input className="pilot-int-input" type="password" aria-label={ui("邮箱客户端授权码")} placeholder={ui("邮箱客户端授权码")} value={mailCode} onChange={e => setMailCode(e.target.value)} autoComplete="off" />
      <div className="pilot-int-actions">
        <button type="submit" className="pt-pill pt-pill--sm" disabled={busy || !mailAddr.trim() || !mailCode.trim()}>{ui("连接")}</button>
        {summary?.mail.configured && <button type="button" className="pilot-tool" disabled={busy}
          onClick={() => disconnect("清华邮箱与日历", "mail.disconnect", [])}>{ui("断开")}</button>}
      </div>
    </form>}
  </div>;
}
