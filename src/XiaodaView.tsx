import { ui } from "@pilotthu/gui";
import { useRef, useState } from "react";
import { AllowCampusWrite, CampusLink, Picker, QueryStatus, campusCall, useCampusQuery } from "./CampusControls.tsx";

type Agent = { uniqueId: string; name: string; group?: string };
type Conversation = { convId: string; query: string };
type Message = { id: string; role: "user" | "assistant"; content: string; agentName?: string };
type Skill = { id: string; name: string; description?: string; authorName?: string };
type Page<T> = { dataList?: T[]; page?: { totalPage?: number } };
type Tab = "ask" | "history" | "skills";
const tabs: Record<Tab, string> = { ask: "提问", history: "历史对话", skills: "技能广场" };

function Pages({ page, total, change }: { page: number; total: number; change: (value: number) => void }) {
  if (page <= 1 && total <= 1) return null;
  return <nav className="pr-paging">
    <button type="button" className="pilot-tool" disabled={page <= 1} onClick={() => change(page - 1)}>{ui("上一页")}</button>
    <span>{ui("第 {page} 页", { page })}</span>
    <button type="button" className="pilot-tool" disabled={page >= total} onClick={() => change(page + 1)}>{ui("下一页")}</button>
  </nav>;
}

export function PilotXiaoda({ connected, allowMutations, refreshKey, initialTab = "ask", initialQuestion = "",
  initialAgent = "", initialConversation = "", onNeedLogin }: {
  connected: boolean; allowMutations: boolean; refreshKey: number;
  initialTab?: Tab; initialQuestion?: string; initialAgent?: string; initialConversation?: string; onNeedLogin: () => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [question, setQuestion] = useState(initialQuestion);
  const [agent, setAgent] = useState(initialAgent);
  const [conversation, setConversation] = useState(initialConversation);
  const [reply, setReply] = useState<{ question: string; answer?: string; code?: string }>();
  const [busy, setBusy] = useState(false);
  const [allowedOnce, setAllowedOnce] = useState(false);
  const [revision, setRevision] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [skillPage, setSkillPage] = useState(1);
  const [skill, setSkill] = useState("");
  const [skillSearch, setSkillSearch] = useState("");
  const [skillDraft, setSkillDraft] = useState("");
  const flight = useRef(false);
  const version = refreshKey + revision;
  const retry = () => setRevision(value => value + 1);
  const agents = useCampusQuery<Agent[]>("xiaoda.agents", connected && tab === "ask" ? [] : null, version);
  const history = useCampusQuery<Page<Conversation>>("xiaoda.conversations", connected && tab === "history" && !conversation ? [historyPage] : null, version);
  const messages = useCampusQuery<Message[]>("xiaoda.conversation", connected && tab === "history" && conversation ? [conversation] : null, version);
  const skills = useCampusQuery<Page<Skill>>("xiaoda.skills", connected && tab === "skills" && !skill ? [skillSearch, skillPage] : null, version);
  const skillDetail = useCampusQuery<Skill>("xiaoda.skill", connected && tab === "skills" && skill ? [skill] : null, version);
  const choices = agents.state === "ready" && Array.isArray(agents.value)
    ? agents.value.filter(row => row.uniqueId && row.name) : [];
  const who = choices.find(row => row.uniqueId === agent);
  const canWrite = allowMutations || allowedOnce;
  const needsLogin = [agents, history, messages, skills, skillDetail].some(query => query.state === "error" && query.code === "XIAODA_AUTH_REQUIRED")
    || reply?.code === "XIAODA_AUTH_REQUIRED";

  const ask = async () => {
    const text = question.trim();
    if (!connected || !who || !text || !canWrite || flight.current) return;
    flight.current = true;
    setBusy(true);
    setAllowedOnce(false);
    setReply({ question: text });
    try {
      const result = await campusCall<{ content?: string; convId?: string }>("xiaoda.ask", [who.uniqueId, text], { confirm: true });
      setReply(result.ok && result.value?.content ? { question: text, answer: result.value.content }
        : { question: text, code: result.ok ? "EMPTY_RESPONSE" : result.code ?? "XIAODA_UNAVAILABLE" });
    } catch {
      setReply({ question: text, code: "XIAODA_UNAVAILABLE" });
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };
  const readStatus = { onRetry: retry, loading: "正在读取…", error: "暂时无法读取" };

  return <section className="pilot-reservations pilot-xiaoda">
    <header className="pr-heading">
      <h1>{ui("清小搭")}</h1>
      <CampusLink url="https://www.xiaoda.tsinghua.edu.cn/" className="pilot-tool">{ui("打开清小搭官网")} ↗</CampusLink>
    </header>
    {!connected || needsLogin ? <p className="pr-note">
      {ui(needsLogin ? "重新登录并保留记住密码，以连接清小搭" : "登录后继续")}{" "}
      <button type="button" className="pilot-tool" onClick={onNeedLogin}>{ui("登录")}</button>
    </p> : null}
    {connected && <>
      <nav className="pr-tabs" aria-label={ui("清小搭")}>
        {(Object.keys(tabs) as Tab[]).map(value => <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)}>
          {ui(tabs[value])}
        </button>)}
      </nav>
      {tab === "ask" && <>
        <QueryStatus query={agents} {...readStatus} empty={choices.length ? undefined : "暂无智能体列表"} />
        <form className="pr-draft-fields" onSubmit={event => { event.preventDefault(); void ask(); }}>
          <Picker label="选择智能体" value={who?.uniqueId ?? ""} options={choices.map(row => ({
            value: row.uniqueId, label: [row.group, row.name].filter(Boolean).join(" · "), disabled: busy,
          }))} onChange={setAgent} />
          <label className="pr-field">{ui("你的问题")}
            <textarea rows={3} value={question} onChange={event => setQuestion(event.target.value)} disabled={busy} />
          </label>
          {!canWrite && !busy && <AllowCampusWrite onAllow={() => setAllowedOnce(true)} />}
          <button className="pr-primary" type="submit" disabled={!who || !question.trim() || busy || !canWrite}>
            {ui(busy ? "等待清小搭回复…" : "发送给清小搭")}
          </button>
        </form>
        {reply && <div className="pilot-xiaoda-transcript" aria-live="polite">
          <strong>{reply.question}</strong>
          {reply.answer && <p>{reply.answer}</p>}
          {reply.code && reply.code !== "XIAODA_AUTH_REQUIRED" && <p role="status">{ui("暂未收到回复，请先检查历史对话")}</p>}
        </div>}
      </>}
      {tab === "history" && (conversation ? <>
        <button type="button" className="pilot-tool" onClick={() => setConversation("")}>{ui("返回历史对话")}</button>
        <QueryStatus query={messages} {...readStatus} empty={messages.state === "ready" && !messages.value.length ? "暂无消息" : undefined} />
        {messages.state === "ready" && <div className="pilot-xiaoda-transcript">
          {messages.value.map(message => <article key={message.id}><strong>{message.role === "user" ? ui("你") : message.agentName || ui("清小搭")}</strong>
            <p>{message.content}</p></article>)}
        </div>}
      </> : <>
        <QueryStatus query={history} {...readStatus} empty={history.state === "ready" && !history.value?.dataList?.length ? "暂无历史对话" : undefined} />
        {history.state === "ready" && <>
          <ul className="pilot-xiaoda-list">{history.value?.dataList?.filter(row => row.convId && row.query).map(row =>
            <li key={row.convId}><button type="button" className="pilot-ifgo-line" onClick={() => setConversation(row.convId)}>{row.query}</button></li>)}</ul>
          <Pages page={historyPage} total={history.value?.page?.totalPage ?? 1} change={setHistoryPage} />
        </>}
      </>)}
      {tab === "skills" && (skill ? <>
        <button type="button" className="pilot-tool" onClick={() => setSkill("")}>{ui("返回技能广场")}</button>
        <QueryStatus query={skillDetail} {...readStatus} />
        {skillDetail.state === "ready" && skillDetail.value && <article className="pilot-xiaoda-transcript">
          <strong>{skillDetail.value.name}</strong><p>{skillDetail.value.description || skillDetail.value.authorName}</p>
        </article>}
      </> : <>
        <form className="pr-filters" onSubmit={event => { event.preventDefault(); setSkillPage(1); setSkillSearch(skillDraft.trim()); }}>
          <input type="search" aria-label={ui("搜索技能")} value={skillDraft} onChange={event => setSkillDraft(event.target.value)} />
          <button className="pilot-tool" type="submit">{ui("搜索技能")}</button>
        </form>
        <QueryStatus query={skills} {...readStatus} empty={skills.state === "ready" && !skills.value?.dataList?.length ? "暂无匹配技能" : undefined} />
        {skills.state === "ready" && <>
          <ul className="pilot-xiaoda-list">{skills.value?.dataList?.filter(row => row.id && row.name).map(row =>
            <li key={row.id}><button className="pilot-ifgo-line" type="button" onClick={() => setSkill(row.id)}>
              <span>{row.name}</span>{row.authorName && <small>{row.authorName}</small>}
            </button></li>)}</ul>
          <Pages page={skillPage} total={skills.value?.page?.totalPage ?? 1} change={setSkillPage} />
        </>}
      </>)}
    </>}
  </section>;
}
