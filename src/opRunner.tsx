import { pilotFetch } from "./diagnostics.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ParamSchema {
  type?: string;
  title?: string;
  description?: string;
  enum?: Array<string | number | boolean>;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  items?: ParamSchema;
}

export interface DaemonOperation {
  name: string;
  description: string;
  permission?: string;
  mutation: boolean;
  localOnly?: boolean;
  parameters?: {
    items?: ParamSchema[];
    prefixItems?: ParamSchema[];
    minItems?: number;
    maxItems?: number;
  };
}

export const NS_LABEL: Record<string, string> = {
  agent: "内置助手",
  auth: "账号会话",
  cal: "日历日程",
  card: "校园卡",
  cloud: "清华云盘",
  config: "执行策略",
  coursex: "全校课程",
  dorm: "宿舍电费",
  exthw: "外部作业",
  gateway: "网关",
  gitlab: "清华 GitLab",
  im: "消息通道",
  info: "信息门户",
  kongjian: "空间预约",
  learn: "网络学堂",
  library: "图书馆座位",
  libroom: "研讨间预约",
  madmodel: "清华模型",
  mail: "清华邮箱",
  memory: "长期记忆",
  nav: "导航",
  network: "校园网",
  pilotthu: "学习轨迹调试",
  notifications: "通知通道",
  plugins: "插件系统",
  services: "校园服务",
  session: "会话态",
  tasks: "定时任务",
  user: "用户信息",
  vault: "暂存箱",
  venue: "体育场馆",
  visit: "入校预约",
  xiaoda: "清小搭",
  xk: "选课系统",
  yuketang: "雨课堂",
};

function parseArgValue(raw: string, schema: ParamSchema): { ok: true; value: unknown } | { ok: false; error: string } {
  const t = schema.type ?? "string";
  if (t === "boolean") return { ok: true, value: raw === "true" };
  if (t === "number" || t === "integer") {
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n)) return { ok: false, error: "需要填写有效数字" };
    if (t === "integer" && !Number.isInteger(n)) return { ok: false, error: "需要填写整数" };
    return { ok: true, value: n };
  }
  if (t === "object" || t === "array") {
    try {
      const parsed = JSON.parse(raw);
      if (t === "array" && !Array.isArray(parsed)) return { ok: false, error: "需要填写 JSON 数组" };
      if (t === "object" && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) return { ok: false, error: "需要填写 JSON 对象" };
      return { ok: true, value: parsed };
    } catch {
      return { ok: false, error: "JSON 格式无效" };
    }
  }
  return { ok: true, value: raw };
}

function summarizeRow(row: unknown, idx: number): { title: string; sub?: string; meta?: string } {
  if (row === null || row === undefined) return { title: `空项 #${idx + 1}` };
  if (typeof row !== "object") return { title: String(row) };
  const o = row as Record<string, unknown>;
  const pick = (keys: string[]) => {
    for (const k of keys) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return v.replace(/\s*\u00b7\s*/g, ", ").trim();
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
    return "";
  };
  const title = pick(["title", "name", "subject", "label", "courseName", "building", "id", "path", "url"]) || `条目 #${idx + 1}`;
  const sub = pick(["description", "summary", "sub", "location", "from", "author", "course", "message", "content"]).slice(0, 110);
  const meta = pick(["status", "state", "deadline", "date", "time", "updatedAt", "createdAt", "balance", "id"]);
  return { title, ...(sub && sub !== title ? { sub } : {}), ...(meta && meta !== title && meta !== sub ? { meta } : {}) };
}

const OP_TITLE: Record<string, { title: string; desc?: string }> = {
  "cal.add": { title: "添加日程", desc: "填写时间与事项，确认后写入日程表" },
  "cal.edit": { title: "修改日程", desc: "调整日程内容与时间" },
  "cal.remove": { title: "删除日程", desc: "确认后从日程表移除" },
  "mail.send": { title: "发邮件", desc: "撰写清华邮件，确认后发送" },
  "mail.search": { title: "搜索邮件", desc: "按关键词检索收件箱与历史邮件" },
  "mail.read": { title: "查看邮件" },
  "library.book": { title: "预约图书馆座位", desc: "选定区域与座位，确认后提交预约" },
  "library.cancel": { title: "取消座位预约" },
  "libroom.book": { title: "预约研讨间", desc: "填写房间与时段，确认后提交" },
  "libroom.cancel": { title: "取消研讨间预约" },
  "kongjian.book": { title: "预约公共空间", desc: "确认后提交空间使用申请" },
  "kongjian.cancel": { title: "取消空间预约" },
  "tasks.create": { title: "新建待办任务", desc: "创建一条后台提醒或定时任务" },
  "learn.post": { title: "发布讨论话题", desc: "在课程讨论区发起新话题" },
  "learn.reply": { title: "回复讨论话题", desc: "向当前课程话题发表回复" },
  "learn.download": { title: "下载课程文件" },
  "xiaoda.ask": { title: "问清小搭", desc: "向清小搭内置智能体发起提问" },
  "xiaoda.skills": { title: "清小搭技能广场", desc: "按关键词浏览可用技能" },
  "xiaoda.conversation": { title: "清小搭对话详情" },
  "venue.jump": { title: "打开体育场馆预约", desc: "生成对应场馆的官方预约链接" },
  "venue.cancel": { title: "取消场馆预约", desc: "确认后取消该条体育场馆订场" },
  "visit.connect": { title: "连接入校预约", desc: "使用当前校园会话建立入校报备连接" },
  "visit.fill": { title: "保存报备草稿", desc: "填写访客与日期，先保存在本地草稿" },
};

const FIELD_META: Record<string, { label: string; placeholder?: string; input?: "text" | "date" | "time" | "email" | "number" | "textarea" }> = {
  title: { label: "标题", placeholder: "例如：项目组例会" },
  dateYmd: { label: "日期", input: "date" },
  date: { label: "日期", placeholder: "例如：2026-12-11" },
  startHm: { label: "开始时间", input: "time" },
  endHm: { label: "结束时间", input: "time" },
  startTime: { label: "开始时间", placeholder: "例如：14:00" },
  endTime: { label: "结束时间", placeholder: "例如：15:30" },
  location: { label: "地点", placeholder: "例如：六教 6A201" },
  description: { label: "备注", placeholder: "补充说明（可选）", input: "textarea" },
  note: { label: "备注", placeholder: "补充说明", input: "textarea" },
  notes: { label: "备注", placeholder: "补充说明", input: "textarea" },
  memo: { label: "备忘内容", placeholder: "输入要记下的文字", input: "textarea" },
  allDay: { label: "全天事件" },
  local: { label: "仅保存在本机" },
  to: { label: "收件人", placeholder: "name@mails.tsinghua.edu.cn", input: "email" },
  cc: { label: "抄送", placeholder: "多个地址用逗号分隔" },
  bcc: { label: "密送", placeholder: "多个地址用逗号分隔" },
  subject: { label: "邮件主题", placeholder: "填写主题" },
  text: { label: "正文内容", placeholder: "输入正文……", input: "textarea" },
  body: { label: "正文内容", placeholder: "输入正文……", input: "textarea" },
  content: { label: "内容", placeholder: "输入内容……", input: "textarea" },
  html: { label: "正文", placeholder: "输入正文内容……", input: "textarea" },
  query: { label: "关键词", placeholder: "输入要搜索的内容" },
  keyword: { label: "关键词", placeholder: "输入要搜索的内容" },
  kcm: { label: "课程名", placeholder: "输入课程关键词" },
  wlkcid: { label: "课程编号", placeholder: "网络学堂课程 ID" },
  courseId: { label: "课程编号", placeholder: "课程 ID" },
  course: { label: "课程编号", placeholder: "课程 ID" },
  threadId: { label: "话题编号" },
  thread: { label: "话题编号" },
  bqid: { label: "讨论板块" },
  agentId: { label: "智能体编号" },
  question: { label: "问题", placeholder: "输入想问的内容……", input: "textarea" },
  page: { label: "页码", placeholder: "从 1 开始", input: "number" },
  pageNum: { label: "页码", placeholder: "从 1 开始", input: "number" },
  limit: { label: "返回条数", input: "number" },
  length: { label: "返回条数", input: "number" },
  pageSize: { label: "每页条数", input: "number" },
  name: { label: "名称", placeholder: "输入名称" },
  cron: { label: "重复规则", placeholder: "例如：0 9 * * 1-5" },
  seat: { label: "座位编号" },
  section: { label: "阅览区域" },
  room: { label: "研讨间编号" },
  folder: { label: "文件夹", placeholder: "例如：INBOX" },
  uid: { label: "邮件编号" },
  calendarId: { label: "日历" },
  url: { label: "链接地址", placeholder: "https://..." },
  members: { label: "同行成员" },
};

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fieldMeta(schema: ParamSchema, index: number) {
  const raw = (schema.title ?? "").trim();
  const known = FIELD_META[raw];
  return {
    label: known?.label ?? (raw || `参数 ${index + 1}`),
    placeholder: known?.placeholder,
    input: known?.input,
    raw,
  };
}

/** 极简 Schema 能力执行器：用零冗余 PilotTHUGUI 承载 PilotTHU 后台服务能力 */
export function PilotOpRunner({
  op,
  displayTitle,
  initialArgs,
  allowMutations,
  isReal,
  onToast,
}: {
  op: DaemonOperation | null;
  displayTitle?: string;
  initialArgs?: unknown[];
  allowMutations: boolean;
  isReal: boolean;
  onToast: (msg: string) => void;
}) {
  const items = useMemo(() => op?.parameters?.prefixItems ?? op?.parameters?.items ?? [], [op]);
  const requiredCount = op?.parameters?.minItems ?? 0;
  const ns = op ? op.name.split(".")[0] ?? "" : "";
  const [drafts, setDrafts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [armedArgs, setArmedArgs] = useState<unknown[] | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; latencyMs: number; value?: unknown; error?: string } | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const autoRanRef = useRef<string>("");

  useEffect(() => {
    const next = items.map((schema, i) => {
      const preset = initialArgs?.[i];
      if (preset !== undefined) return typeof preset === "string" ? preset : JSON.stringify(preset, null, 2);
      if (schema.default !== undefined) return typeof schema.default === "string" ? schema.default : JSON.stringify(schema.default);
      if (schema.title === "dateYmd") return todayYmd();
      if (schema.type === "boolean") return "false";
      if (schema.type === "object") return "{}";
      if (schema.type === "array") return "[]";
      return "";
    });
    setDrafts(next);
    setArmedArgs(null);
    setErrMsg(null);
    setResult(null);
    setRawOpen(false);
  }, [op?.name, items, initialArgs]);

  const buildArgs = useCallback((): unknown[] | null => {
    const out: unknown[] = [];
    for (let i = 0; i < items.length; i++) {
      const schema = items[i]!;
      const raw = drafts[i] ?? "";
      const isReq = i < requiredCount;
      const isEmpty = raw.trim() === "" || (schema.type === "object" && !isReq && raw.trim() === "{}") || (schema.type === "array" && !isReq && raw.trim() === "[]");
      if (!isReq && isEmpty && schema.type !== "boolean") continue;
      if (isReq && raw.trim() === "" && schema.type !== "boolean") {
        setErrMsg(`请填写「${fieldMeta(schema, i).label}」`);
        return null;
      }
      const parsed = parseArgValue(raw, schema);
      if (!parsed.ok) {
        setErrMsg(`${fieldMeta(schema, i).label}：${parsed.error}`);
        return null;
      }
      while (out.length < i) out.push(undefined);
      out.push(parsed.value);
    }
    setErrMsg(null);
    return out;
  }, [items, drafts, requiredCount]);

  const invoke = useCallback(
    async (args: unknown[], confirm: boolean) => {
      if (!op) return;
      if (!isReal) {
        setResult({ ok: false, latencyMs: 0, error: "当前为离线演示模式，切到真实数据后即可执行该能力" });
        return;
      }
      if (op.mutation && !allowMutations) {
        setResult({ ok: false, latencyMs: 0, error: "已在设置中暂停写入权限，开启后再执行" });
        return;
      }
      setBusy(true);
      setArmedArgs(null);
      const t0 = Date.now();
      try {
        const res = await pilotFetch("/__pilot/real/call", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ method: op.name, args, confirm }),
        });
        const payload = (await res.json()) as { ok?: boolean; value?: unknown; message?: string; code?: string };
        const latencyMs = Date.now() - t0;
        if (payload.ok) {
          setResult({ ok: true, latencyMs, value: payload.value });
        } else {
          setResult({ ok: false, latencyMs, error: payload.message || "执行未成功，请检查参数或校园会话" });
        }
      } catch {
        setResult({ ok: false, latencyMs: Date.now() - t0, error: "无法连接到 PilotTHU 独立后端服务" });
      } finally {
        setBusy(false);
      }
    },
    [op, isReal, allowMutations],
  );

  /* 无必填参数的只读操作打开即拉取，减少无意义点击 */
  useEffect(() => {
    if (!op || !isReal || op.mutation || requiredCount > 0) return;
    if (autoRanRef.current === op.name) return;
    autoRanRef.current = op.name;
    void invoke(initialArgs ?? [], false);
  }, [op, isReal, requiredCount, invoke, initialArgs]);

  if (!op) {
    return (
      <div className="pilot-op-wrap">
        <div className="pilot-op-head">
          <div className="pilot-op-title">能力未就绪</div>
          <div className="pilot-op-desc">尚未从 PilotTHU 本地服务读取到该操作定义，请确认服务在线后返回重试。</div>
        </div>
      </div>
    );
  }

  const onTrigger = () => {
    const args = buildArgs();
    if (!args) return;
    if (op.mutation) {
      if (!allowMutations) {
        setErrMsg("当前已在「设置」里关闭写入权限");
        return;
      }
      setArmedArgs(args);
      return;
    }
    void invoke(args, false);
  };

  const rows = Array.isArray(result?.value)
    ? result.value
    : result?.value && typeof result.value === "object" && Array.isArray((result.value as { rows?: unknown[] }).rows)
      ? (result.value as { rows: unknown[] }).rows
      : null;
  const jsonText = result?.ok ? JSON.stringify(result.value, null, 2) : "";

  const metaInfo = OP_TITLE[op.name];
  const heading =
    displayTitle && displayTitle.trim() && displayTitle.trim() !== op.name
      ? displayTitle.trim()
      : metaInfo?.title ?? op.name;
  const descText = (metaInfo?.desc ?? (op.description && op.description !== op.name ? op.description : "")).replace(/\s*\u00b7\s*/g, ", ");

  return (
    <div className="pilot-op-wrap">
      <div className="pilot-op-head">
        <div className="pilot-op-badges">
          <span className="pilot-op-pill">{NS_LABEL[ns] ?? ns}</span>
          {op.mutation && <span className="pilot-op-pill is-write">提交前需确认</span>}
        </div>
        <h1 className="pilot-op-title">{heading}</h1>
        {descText && <p className="pilot-op-desc">{descText}</p>}
      </div>

      {items.length > 0 && (
        <div className="pilot-op-card">
          {items.map((schema, i) => {
            const fm = fieldMeta(schema, i);
            const req = i < requiredCount;
            const val = drafts[i] ?? "";
            const setVal = (v: string) => setDrafts((prev) => prev.map((x, idx) => (idx === i ? v : x)));
            const isComplex = schema.type === "object" || schema.type === "array";
            const inputType = fm.input && fm.input !== "textarea" ? fm.input : schema.type === "number" || schema.type === "integer" ? "number" : "text";
            return (
              <label key={`${op.name}:${i}`} className="pilot-op-field">
                <span className="pilot-op-label">
                  {fm.label}
                  {req ? <span className="pilot-op-req">必填</span> : <span className="pilot-op-opt">可选</span>}
                </span>
                {schema.description && <span className="pilot-op-hint">{schema.description.replace(/\s*\u00b7\s*/g, ", ")}</span>}
                {Array.isArray(schema.enum) && schema.enum.length > 0 ? (
                  <div className="pilot-op-seg">
                    {schema.enum.map((opt) => {
                      const s = String(opt);
                      return (
                        <button
                          key={s}
                          type="button"
                          className={val === s ? "pilot-op-chip is-on" : "pilot-op-chip"}
                          onClick={() => setVal(s)}
                        >
                          {s}
                        </button>
                      );
                    })}
                  </div>
                ) : schema.type === "boolean" ? (
                  <div className="pilot-op-seg">
                    {["true", "false"].map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={val === s ? "pilot-op-chip is-on" : "pilot-op-chip"}
                        onClick={() => setVal(s)}
                      >
                        {s === "true" ? "是" : "否"}
                      </button>
                    ))}
                  </div>
                ) : isComplex || fm.input === "textarea" ? (
                  <textarea
                    className="pilot-input pilot-op-textarea"
                    rows={4}
                    value={val}
                    onChange={(e) => setVal(e.target.value)}
                    placeholder={isComplex ? (schema.type === "array" ? "[]" : "{}") : fm.placeholder ?? `输入${fm.label}`}
                  />
                ) : (
                  <input
                    className="pilot-input"
                    type={inputType}
                    value={val}
                    onChange={(e) => setVal(e.target.value)}
                    placeholder={fm.placeholder ?? (inputType === "number" ? "输入数字" : `输入${fm.label}`)}
                  />
                )}
              </label>
            );
          })}
        </div>
      )}

      {errMsg && <div className="pilot-op-err">{errMsg}</div>}

      {armedArgs ? (
        <div className="pilot-op-confirm">
          <div className="pilot-op-confirm-title">确认「{heading}」？</div>
          <div className="pilot-op-confirm-sub">确认后会提交到对应服务，请先核对上面的内容。</div>
          {armedArgs.length > 0 && (
            <pre className="pilot-op-pre">
              {armedArgs
                .map((v, i) => (v === undefined ? null : `${fieldMeta(items[i] ?? {}, i).label}: ${typeof v === "string" ? v : JSON.stringify(v)}`))
                .filter(Boolean)
                .join("\n")}
            </pre>
          )}
          <div className="pilot-op-actions">
            <button type="button" className="pt-btn" disabled={busy} onClick={() => void invoke(armedArgs, true)}>
              {busy ? "执行中……" : "确认执行"}
            </button>
            <button type="button" className="pt-btn pt-btn--quiet" disabled={busy} onClick={() => setArmedArgs(null)}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="pilot-op-actions">
          <button type="button" className="pt-btn" disabled={busy} onClick={onTrigger}>
            {busy ? "执行中……" : op.mutation ? "准备执行（需确认）" : result ? "重新读取" : "立即执行"}
          </button>
          {result?.ok && (
            <>
              <button type="button" className="pt-btn pt-btn--quiet" onClick={() => setRawOpen((v) => !v)}>
                {rawOpen ? "视图显示" : "原始 JSON"}
              </button>
              <button
                type="button"
                className="pt-btn pt-btn--quiet"
                onClick={() => {
                  void navigator.clipboard?.writeText(jsonText).then(() => onToast("已复制返回结果"));
                }}
              >
                复制
              </button>
              <span className="pilot-op-meta">{result.latencyMs} ms</span>
            </>
          )}
        </div>
      )}


      {result?.ok && (
        <div className="pilot-op-card pilot-op-out">
          {!rawOpen && typeof result.value === "string" ? (
            <div className="pilot-op-prose">{result.value || "（空文本）"}</div>
          ) : !rawOpen && rows ? (
            rows.length === 0 ? (
              <div className="pilot-op-empty">返回为空列表</div>
            ) : (
              <div className="pilot-op-list">
                {rows.slice(0, 60).map((row, idx) => {
                  const s = summarizeRow(row, idx);
                  return (
                    <div key={idx} className="pilot-op-row">
                      <div className="pilot-op-row-main">
                        <div className="pilot-op-row-title">{s.title}</div>
                        {s.sub && <div className="pilot-op-row-sub">{s.sub}</div>}
                      </div>
                      {s.meta && <div className="pilot-op-row-meta">{s.meta}</div>}
                    </div>
                  );
                })}
                {rows.length > 60 && <div className="pilot-op-empty">共 {rows.length} 条，点上方「原始 JSON」查看全部</div>}
              </div>
            )
          ) : (
            <pre className="pilot-op-pre">{jsonText}</pre>
          )}
        </div>
      )}
    </div>
  );
}

/** 极简全域权限目录：列出 PilotTHU 本地服务暴露的全部只读与可确认写入能力 */
export function PilotOpsDirectory({
  operations,
  onOpenOp,
}: {
  operations: readonly DaemonOperation[];
  onOpenOp: (op: DaemonOperation) => void;
}) {
  const [filter, setFilter] = useState("");
  const [kind, setKind] = useState<"all" | "read" | "write">("all");
  const [nsFilter, setNsFilter] = useState<string>("all");

  const readCount = useMemo(() => operations.filter((o) => !o.mutation).length, [operations]);
  const writeCount = operations.length - readCount;
  const namespaces = useMemo(() => {
    const s = new Set<string>();
    for (const o of operations) s.add(o.name.split(".")[0] ?? "");
    return [...s].filter(Boolean).sort();
  }, [operations]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return operations.filter((o) => {
      if (kind === "read" && o.mutation) return false;
      if (kind === "write" && !o.mutation) return false;
      const ns = o.name.split(".")[0] ?? "";
      if (nsFilter !== "all" && ns !== nsFilter) return false;
      if (!q) return true;
      const hay = `${o.name} ${NS_LABEL[ns] ?? ""} ${o.description ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [operations, kind, nsFilter, filter]);

  return (
    <div className="pilot-op-wrap">
      <div className="pilot-op-head">
        <div className="pilot-op-badges">
          <span className="pilot-op-pill">PilotTHU 能力桥</span>
          <span className="pilot-op-pill">只读 {readCount}</span>
          <span className="pilot-op-pill is-write">写入 {writeCount}（逐次确认）</span>
        </div>
        <h1 className="pilot-op-title">全部权限</h1>
        <p className="pilot-op-desc">所有底层能力统一以极简参数画布呈现；写入操作均需显式二次确认。</p>
      </div>

      <div className="pilot-op-toolbar">
        <input
          className="pilot-input pilot-op-search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="筛选命令名、中文域或说明……"
        />
        <div className="pilot-op-seg">
          {([
            ["all", `全部 ${operations.length}`],
            ["read", `只读 ${readCount}`],
            ["write", `写入 ${writeCount}`],
          ] as const).map(([k, label]) => (
            <button key={k} type="button" className={kind === k ? "pilot-op-chip is-on" : "pilot-op-chip"} onClick={() => setKind(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {namespaces.length > 0 && (
        <div className="pilot-op-nsbar">
          <button type="button" className={nsFilter === "all" ? "pilot-op-chip is-on" : "pilot-op-chip"} onClick={() => setNsFilter("all")}>
            全部分域
          </button>
          {namespaces.map((ns) => (
            <button key={ns} type="button" className={nsFilter === ns ? "pilot-op-chip is-on" : "pilot-op-chip"} onClick={() => setNsFilter(ns)}>
              {NS_LABEL[ns] ?? ns}
            </button>
          ))}
        </div>
      )}

      <div className="pilot-op-card pilot-op-out">
        {operations.length === 0 ? (
          <div className="pilot-op-empty">尚未读取到 PilotTHU 本地服务能力列表，请稍后重试。</div>
        ) : visible.length === 0 ? (
          <div className="pilot-op-empty">没有匹配的权限条目</div>
        ) : (
          <div className="pilot-op-list">
            {visible.map((op) => {
              const ns = op.name.split(".")[0] ?? "";
              return (
                <button key={op.name} type="button" className="pilot-op-row pilot-op-row--btn" onClick={() => onOpenOp(op)}>
                  <div className="pilot-op-row-main">
                    <div className="pilot-op-row-title">{op.name}</div>
                    {op.description && <div className="pilot-op-row-sub">{op.description.replace(/\s*\u00b7\s*/g, ", ").slice(0, 120)}</div>}
                  </div>
                  <span className={op.mutation ? "pilot-op-pill is-write" : "pilot-op-pill"}>
                    {NS_LABEL[ns] ?? ns}, {op.mutation ? "写入" : "只读"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
