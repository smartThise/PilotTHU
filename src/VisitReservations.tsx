import { ui } from "@pilotthu/gui";
import { useRef, useState, type FormEvent } from "react";
import { campusDate } from "./campusAgenda.ts";
import { AllowCampusWrite, campusCall, CampusLink, Picker, QueryStatus, useCampusQuery } from "./CampusControls.tsx";
import "./reservations.css";

const ENTRY = "https://visit.tsinghua.edu.cn/visitor/mobile/login";
const PAGE_SIZE = 20;
const VISITOR_FIELDS = { name: "姓名", idCard: "证件号", mobile: "联系电话", org: "单位" } as const;
type Visitor = Partial<Record<keyof typeof VISITOR_FIELDS, string>>;
type Draft = {
  visitDate?: string; category?: string; area?: string; reason?: string; reasonText?: string;
  inviterName?: string; inviterIdCard?: string; inviterMobile?: string;
  quota?: number; visitors?: Visitor[];
};
type Model = { fields: Array<{ key: string; catalogId?: string; label: string }> };
type Option = { label: string; value: string };
type Reports = { total: number; rows: Array<{ mBizId: string; visitDate: string; createdAt: string; quota: string; status: string }> };

function VisitDraftForm({ draft, revision, allowMutations, initialDate }: {
  draft: Draft | null; revision: number; allowMutations: boolean; initialDate?: string;
}) {
  const [formReload, setFormReload] = useState(0);
  const model = useCampusQuery<Model>("visit.form", [], revision + formReload);
  const optionsFor = (key: string) => {
    const id = model.state === "ready" ? model.value.fields.find(field => field.key === key)?.catalogId : undefined;
    return id ? [key, id] : null;
  };
  const categories = useCampusQuery<Option[]>("visit.catalog", optionsFor("mfield1"), revision + formReload);
  const areas = useCampusQuery<Option[]>("visit.catalog", optionsFor("mfield13"), revision + formReload);
  const reasons = useCampusQuery<Option[]>("visit.catalog", optionsFor("mfield16"), revision + formReload);
  const [values, setValues] = useState<Draft>(() => ({
    visitDate: initialDate || draft?.visitDate || campusDate(), category: draft?.category, area: draft?.area, reason: draft?.reason,
    reasonText: draft?.reasonText, quota: draft?.quota, inviterName: draft?.inviterName,
    inviterIdCard: draft?.inviterIdCard, inviterMobile: draft?.inviterMobile,
  }));
  const [visitors, setVisitors] = useState(() => (draft?.visitors ?? []).map(({ name, idCard, mobile, org }, id) => ({
    id, data: { name, idCard, mobile, org } as Visitor,
  })));
  const nextId = useRef(visitors.length);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setValues(before => ({ ...before, [key]: value }));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!allowMutations || saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      const args = [{ ...values, visitors: visitors.map(visitor => visitor.data) }];
      const response = await campusCall("visit.fill", args, { confirm: true });
      setNotice(ui(response.ok ? "报备草稿已保存到本机" : "草稿暂未保存，请重试"));
    } catch { setNotice(ui("草稿暂未保存，请重试")); }
    finally { setBusy(false); saving.current = false; }
  };

  return <form className="pr-content" onSubmit={event => { void save(event); }}>
    <h2>{ui("报备草稿")}</h2>
    <p className="pr-note">{ui("草稿保存在本机。正式报备请到校方页面填写并提交。")}</p>
    {[model, categories, areas, reasons].some(query => query.state === "error")
      ? <QueryStatus query={{ state: "error" }} onRetry={() => setFormReload(value => value + 1)} error="暂时无法读取校方表单选项" />
      : <QueryStatus query={model} onRetry={() => setFormReload(value => value + 1)} />}
    <fieldset className="pr-draft-fields" disabled={!allowMutations || busy}>
      <div className="pr-pickers">
        <label className="pr-field">{ui("来访日期")}<input type="date" required value={values.visitDate ?? ""} onChange={event => update("visitDate", event.target.value)} /></label>
        {([{ field: "category", label: "来访类别", query: categories }, { field: "area", label: "来访区域", query: areas },
          { field: "reason", label: "来访事由", query: reasons }] as const).map(({ field, label, query }) => {
          const options = query.state === "ready" ? query.value : [];
          return <Picker key={field} label={label} value={options.some(option => option.value === values[field]) ? values[field] ?? "" : ""}
            options={options.map(option => ({ ...option, label: ui(option.label) }))} onChange={value => update(field, value)} />;
        })}
        <label className="pr-field">{ui("限定人数")}<input type="number" min="1" max="100" value={values.quota ?? ""}
          onChange={event => update("quota", event.target.value === "" ? undefined : event.target.valueAsNumber)} /></label>
      </div>
      <label className="pr-field">{ui("来访说明")}<input value={values.reasonText ?? ""} maxLength={2000}
        onChange={event => update("reasonText", event.target.value)} /></label>
      <div className="pr-pickers">
        <label className="pr-field">{ui("邀请人姓名")}<input value={values.inviterName ?? ""} maxLength={100} onChange={event => update("inviterName", event.target.value)} /></label>
        <label className="pr-field">{ui("邀请人证件号")}<input value={values.inviterIdCard ?? ""} maxLength={100} spellCheck={false} onChange={event => update("inviterIdCard", event.target.value)} /></label>
        <label className="pr-field">{ui("邀请人电话")}<input type="tel" value={values.inviterMobile ?? ""} maxLength={30} onChange={event => update("inviterMobile", event.target.value)} /></label>
      </div>
      {visitors.map(({ id, data }, index) => <div className="pr-content" key={id}>
        <div className="pr-list-head">
          <strong>{ui("来访人 {count}", { count: index + 1 })}</strong>
          <button type="button" className="pilot-tool" onClick={() => setVisitors(before => before.filter(item => item.id !== id))}>{ui("移除")}</button>
        </div>
        <div className="pr-pickers">{(Object.keys(VISITOR_FIELDS) as Array<keyof Visitor>).map(field => (
          <label key={field} className="pr-field">{ui(VISITOR_FIELDS[field])}<input type={field === "mobile" ? "tel" : "text"}
            value={data[field] ?? ""} maxLength={field === "org" ? 200 : field === "mobile" ? 30 : 100}
            onChange={event => {
              const value = event.target.value;
              setVisitors(before => before.map(item => item.id === id ? { ...item, data: { ...item.data, [field]: value } } : item));
            }} /></label>
        ))}</div>
      </div>)}
      <div className="pr-links">
        <button type="button" className="pilot-tool" disabled={visitors.length >= 100} onClick={() => {
          const id = nextId.current++;
          setVisitors(before => [...before, { id, data: {} }]);
        }}>{ui("添加来访人")}</button>
        <button type="submit" className="pr-primary">{ui(busy ? "正在保存…" : "保存到本机")}</button>
      </div>
    </fieldset>
    {notice && <p className="pr-note" role="status">{notice}</p>}
  </form>;
}

export function PilotVisitReservations({ connected, refreshKey, allowMutations, initialDraft, initialDate, onNeedLogin }: {
  connected: boolean;
  refreshKey: number;
  allowMutations: boolean;
  initialDraft: boolean;
  initialDate?: string;
  onNeedLogin: () => void;
}) {
  const [editing, setEditing] = useState(initialDraft);
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [pageAllowed, setPageAllowed] = useState(false);
  const canWrite = allowMutations || pageAllowed;
  const revision = reload + refreshKey;
  const reports = useCampusQuery<Reports>("visit.reports", connected && !editing ? [page, PAGE_SIZE] : null, revision);
  const draft = useCampusQuery<Draft | null>("visit.draft", connected && editing ? [] : null, revision);
  const rows = reports.state === "ready" ? reports.value.rows : [];
  const retry = () => setReload(value => value + 1);
  return <section className="pilot-reservations">
    <header className="pr-heading">
      <h1>{ui("入校预约")}</h1>
      <CampusLink url={ENTRY} className="pilot-tool pr-link">{ui("打开官方报备页面")} ↗</CampusLink>
    </header>
    {!connected ? <div className="pr-note">{ui("登录校园账号后查看预约")} <button type="button" className="pilot-tool" onClick={onNeedLogin}>{ui("登录")}</button></div> :
      <>
        {!canWrite && (editing || reports.state === "error") && <AllowCampusWrite scope="page" onAllow={() => setPageAllowed(true)} />}
        <nav className="pr-tabs" aria-label={ui("入校预约")}>
          <button aria-pressed={!editing} onClick={() => setEditing(false)}>{ui("报备记录")}</button>
          <button aria-pressed={editing} onClick={() => setEditing(true)}>{ui("报备草稿")}</button>
        </nav>
        {editing ? <>
          <QueryStatus query={draft} onRetry={retry} />
          {draft.state === "ready" && <VisitDraftForm initialDate={initialDate} draft={draft.value} revision={refreshKey} allowMutations={canWrite} />}
        </> : <>
          <QueryStatus query={reports} onRetry={retry} empty={!rows.length ? "暂无入校访客报备记录" : undefined} />
          {reports.state === "error" && <button type="button" className="pilot-tool pr-more" disabled={connecting || !canWrite}
            onClick={async () => {
              setConnecting(true);
              try {
                const result = await campusCall("visit.connect", [], { confirm: true });
                if (result.ok) retry();
              } catch { /* Connection diagnostics are recorded by the bridge. */ }
              finally { setConnecting(false); }
            }}>{ui(connecting ? "正在连接…" : "连接入校预约")}</button>}
          {rows.length > 0 && <ul className="pr-records">{rows.map((row, index) => <li key={row.mBizId || index}>
            <div><strong>{ui("来访日期")} · {row.visitDate.slice(0, 10)}</strong>
              <small>{[row.createdAt && ui("报备于 {date}", { date: row.createdAt.slice(0, 16) }),
                row.status && !/^\d+$/.test(row.status) && ui(row.status), row.quota && ui("限定 {count} 人", { count: row.quota })].filter(Boolean).join(" · ")}</small></div>
          </li>)}</ul>}
          {reports.state === "ready" && (page > 0 || reports.value.total > PAGE_SIZE) && <div className="pr-paging">
            <button className="pilot-tool" disabled={page === 0} onClick={() => setPage(value => value - 1)}>{ui("上一页")}</button>
            <span>{ui("第 {page} 页", { page: page + 1 })}</span>
            <button className="pilot-tool" disabled={(page + 1) * PAGE_SIZE >= reports.value.total}
              onClick={() => setPage(value => value + 1)}>{ui("下一页")}</button>
          </div>}
        </>}
      </>}
  </section>;
}
