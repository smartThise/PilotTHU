import { getUiLocale, ui } from "@pilotthu/gui";
import { useState } from "react";
import { campusUrl, CampusLink, Picker, QueryStatus, useCampusQuery } from "./CampusControls.tsx";
import "./reservations.css";

const THOS_HOME = "https://thos.tsinghua.edu.cn/fp/view?m=fp#act=fp/formHome";
const TABS = {
  catalog: "服务目录",
  todo: "待我处理",
  active: "进行中",
  completed: "已办结",
  drafts: "草稿",
  unread: "抄送",
  phases: "阶段性事项",
} as const;
type Tab = keyof typeof TABS;
type ThosCounts = Partial<Record<Exclude<Tab, "catalog" | "phases">, number>>;
type ThosPage<T> = { items: T[]; total: number; complete: boolean };
type Service = { id: string; name: string; department: string; url: string; inOpenPeriod?: boolean };
type RelatedService = { id: string; name: string; url?: string };
type Task = {
  key: string;
  title: string;
  date?: string;
  status?: string;
  node?: string;
  summary?: string;
  progress?: number;
  relatedServices?: RelatedService[];
  phaseSteps?: Array<{
    order: string;
    name: string;
    state: string;
    items: Array<RelatedService & { state: string }>;
  }>;
  url: string;
};

const PHASE_STATES: Record<string, string> = { "0": "待办理", "1": "进行中", "4": "成功", "5": "失败" };
const SEARCH_ALIASES = [
  ["在学", "在读", "在校", "enrollment", "enrolment"],
  ["报备", "来访", "入校", "访客", "visit", "visitor"],
  ["成绩单", "成绩证明", "transcript"],
  ["缓考", "延期考试", "deferredexam"],
];

function searchText(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s，,、]+/g, "");
}

function serviceMatches(entry: Service, value: string) {
  const text = searchText([entry.name, entry.department, ui(entry.name), ui(entry.department)].join(" "));
  const query = searchText(value.trim());
  if (text.includes(query)) return true;
  return SEARCH_ALIASES.some(group => group.some(alias => query.includes(alias) && group.some(other =>
    other !== alias && text.includes(query.replace(alias, other)))));
}

function taskNode(node: string) {
  const progress = /^当前进度 (\d+)\/(\d+)$/.exec(node);
  return progress ? ui("当前进度 {current}/{total}", { current: progress[1]!, total: progress[2]! }) : ui(node);
}

function TaskDetails({ task }: { task: Task }) {
  const phases = task.phaseSteps ?? [];
  const related = task.relatedServices ?? [];
  if (!task.summary && !phases.length && !related.length) return null;
  return <details className="pr-task-details">
    <summary>{ui("办理详情")}</summary>
    {task.summary && <p>{task.summary}</p>}
    {phases.map(phase => <section key={phase.order}>
      <strong>{phase.name} · {ui(PHASE_STATES[phase.state] ?? "状态未知")}</strong>
      <ul>{phase.items.map(item => <li key={item.id}>
        {item.url && campusUrl(item.url)
          ? <CampusLink url={item.url}>{item.name} ↗</CampusLink>
          : item.name}
        {item.state && ` · ${ui(PHASE_STATES[item.state] ?? "状态未知")}`}
      </li>)}</ul>
    </section>)}
    {related.length > 0 && <ul>{related.map(item => <li key={item.id}>
      {item.url && campusUrl(item.url) ? <CampusLink url={item.url}>{item.name} ↗</CampusLink> : item.name}
    </li>)}</ul>}
  </details>;
}

export function PilotCampusServices({ connected, refreshKey, initialQuery, onNeedLogin, onVisit }: {
  connected: boolean;
  refreshKey: number;
  initialQuery?: string;
  onNeedLogin: () => void;
  onVisit: () => void;
}) {
  const [tab, setTab] = useState<Tab>("catalog");
  const [search, setSearch] = useState(initialQuery ?? "");
  const [department, setDepartment] = useState("");
  const [limit, setLimit] = useState(30);
  const [reload, setReload] = useState(0);
  const revision = refreshKey + reload;
  const read = (args: unknown[]) => connected ? args : null;
  const counts = useCampusQuery<ThosCounts>("services.counts", read([]), revision);
  const catalog = useCampusQuery<ThosPage<Service>>("services.catalog", read([]), revision);
  const taskPage = useCampusQuery<ThosPage<Task>>("services.tasks", connected && tab !== "catalog" ? [tab] : null, revision);
  const entries = catalog.state === "ready" ? catalog.value.items : [];
  const departments = [...new Set(entries.map(entry => entry.department).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, getUiLocale()));
  const matching = entries.filter(entry => (!department || entry.department === department) && serviceMatches(entry, search));
  const tasks = taskPage.state === "ready" ? taskPage.value.items : [];
  const retry = () => setReload(value => value + 1);
  const statusProps = { onRetry: retry, loading: "正在读取办事大厅…", error: "暂时无法读取办事大厅" };

  return <section className="pilot-reservations">
    <header className="pr-heading">
      <h1>{ui("校园服务")}</h1>
      <div className="pr-links">
        <button type="button" className="pilot-tool" onClick={onVisit}>{ui("入校预约")}</button>
        <CampusLink url={THOS_HOME} className="pilot-tool pr-link">{ui("打开办事大厅")} ↗</CampusLink>
      </div>
    </header>
    {!connected ? <div className="pr-note">{ui("登录校园账号后查看办事大厅")} <button type="button" className="pilot-tool" onClick={onNeedLogin}>{ui("登录")}</button></div>
      : <>
        <nav className="pr-tabs" aria-label={ui("办事大厅分类")}>
          {(Object.keys(TABS) as Tab[]).map(value => {
            const count = counts.state === "ready" && value !== "catalog" && value !== "phases" ? counts.value[value] : undefined;
            return <button type="button" key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
              {ui(TABS[value])}{typeof count === "number" && <span className="pr-count"> {count}</span>}
            </button>;
          })}
        </nav>
        {tab === "catalog" ? <>
          <div className="pr-pickers">
            <label className="pr-field">{ui("搜索校园服务")}<input type="search" value={search} placeholder={ui("输入服务或办理单位")}
              onChange={event => { setSearch(event.target.value); setLimit(30); }} /></label>
            {departments.length > 0 && <Picker label="办理单位" value={department || "*"}
              options={[{ value: "*", label: ui("全部单位") }, ...departments.map(value => ({ value, label: ui(value) }))]}
              onChange={value => { setDepartment(value === "*" ? "" : value); setLimit(30); }} />}
          </div>
          <QueryStatus query={catalog} {...statusProps} empty={!matching.length ? "没有匹配的服务" : undefined} />
          {catalog.state === "ready" && !catalog.value.complete && <p className="pr-note">{ui("目录尚未加载完整，可在办事大厅查看全部。")}</p>}
          {matching.length > 0 && <ul className="pr-records pr-service-list">
            {matching.slice(0, limit).map(entry => <li key={entry.id}>
              <div><strong>{ui(entry.name)}</strong><small>{[entry.department && ui(entry.department), entry.inOpenPeriod === false && ui("当前未开放")].filter(Boolean).join(" · ")}</small></div>
              {campusUrl(entry.url) ? <CampusLink url={entry.url} className="pilot-tool pr-link">{ui("办理 {service}", { service: ui(entry.name) })} ↗</CampusLink>
                : <small>{ui("校方未提供入口")}</small>}
            </li>)}
          </ul>}
          {matching.length > limit && <button type="button" className="pilot-tool pr-more" onClick={() => setLimit(value => value + 30)}>
            {ui("显示更多服务（还有 {count} 项）", { count: matching.length - limit })}
          </button>}
        </> : <>
          <QueryStatus query={taskPage} {...statusProps} empty={!tasks.length ? "这里暂无事项" : undefined} />
          {taskPage.state === "ready" && !taskPage.value.complete && <p className="pr-note">{ui("事项尚未加载完整，可在办事大厅核对。")}</p>}
          {tasks.length > 0 && <ul className="pr-records pr-service-list">
            {tasks.map(task => <li key={task.key}>
              <div><strong>{ui(task.title)}</strong>
                <small>{[task.status && ui(task.status), task.node && taskNode(task.node), task.date].filter(Boolean).join(" · ")}</small>
                {typeof task.progress === "number" && <progress aria-label={ui("办理进度")} value={Math.min(100, task.progress)} max={100} />}
                <TaskDetails task={task} />
              </div>
              <CampusLink url={task.url} className="pilot-tool pr-link">{ui(tab === "todo" || tab === "drafts" ? "继续办理" : "查看官方详情")} ↗</CampusLink>
            </li>)}
          </ul>}
        </>}
      </>}
  </section>;
}
