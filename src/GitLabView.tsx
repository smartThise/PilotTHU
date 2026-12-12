import { callBridgeResult } from "./realData.ts";
import { ui } from "@pilotthu/gui";
import { useCallback, useEffect, useRef, useState } from "react";
import { FilePreviewView, type PreviewTarget } from "./FilePreviewView.tsx";

interface GitProject {
  id: number;
  name: string;
  name_with_namespace?: string;
  description?: string | null;
  default_branch?: string;
  last_activity_at?: string;
  star_count?: number;
  web_url?: string;
}

interface GitBranch {
  name: string;
  default?: boolean;
  protected?: boolean;
}

interface GitTreeNode {
  id: string;
  name: string;
  path: string;
  type: "tree" | "blob" | string;
}

interface GitIssue {
  iid: number;
  title: string;
  description?: string;
  state: string;
  author?: { name?: string; username?: string };
  updated_at?: string;
  labels?: string[];
}

interface GitMr extends GitIssue {
  source_branch?: string;
  target_branch?: string;
  merge_status?: string;
}

interface GitNote {
  id: number;
  body: string;
  system?: boolean;
  author?: { name?: string; username?: string };
  created_at?: string;
}

interface GitDiscussion {
  id: string;
  notes?: Array<GitNote & { resolvable?: boolean; resolved?: boolean }>;
}

interface GitChange {
  old_path: string;
  new_path: string;
  new_file?: boolean;
  deleted_file?: boolean;
  diff?: string;
}

interface GitPipeline {
  id: number;
  ref?: string;
  status?: string;
  sha?: string;
  updated_at?: string;
}

interface GitJob {
  id: number;
  name: string;
  stage?: string;
  status?: string;
  duration?: number;
}

function gitOp<T>(method: string, args: unknown[] = [], confirm = false) {
  return callBridgeResult<T>(method, args, confirm);
}

function asArray<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === "object") {
    for (const k of ["rows", "items", "list", "data", "changes"]) {
      const arr = (v as Record<string, unknown>)[k];
      if (Array.isArray(arr)) return arr as T[];
    }
  }
  return [];
}

function fmtDate(s?: string): string {
  if (!s) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function PilotGitLabView({
  initialProjectId,
  initialBranch,
  initialLabel,
  refreshKey,
  isReal,
  onPreview,
  onNeedLogin,
  onToast,
}: {
  initialProjectId?: number;
  initialBranch?: string;
  initialLabel?: string;
  refreshKey?: number;
  isReal: boolean;
  onPreview: (target: PreviewTarget) => void;
  onNeedLogin?: () => void;
  onToast: (msg: string) => void;
}) {
  const [listTab, setListTab] = useState<"recent" | "starred" | "search">("recent");
  const [listQuery, setListQuery] = useState("");
  const [projects, setProjects] = useState<GitProject[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listErr, setListErr] = useState<string | null>(null);

  const [project, setProject] = useState<GitProject | null>(
    initialProjectId ? { id: initialProjectId, name: initialLabel || `项目 ${initialProjectId}`, default_branch: initialBranch || "main" } : null,
  );
  const [repoTab, setRepoTab] = useState<"files" | "issues" | "mrs" | "pipelines">("files");
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branch, setBranch] = useState(initialBranch || "main");
  const [treePath, setTreePath] = useState("");
  const [tree, setTree] = useState<GitTreeNode[]>([]);
  const [readmeNode, setReadmeNode] = useState<GitTreeNode | null>(null);
  const [loadingRepo, setLoadingRepo] = useState(false);

  const [issueState, setIssueState] = useState<"opened" | "closed" | "all">("opened");
  const [issues, setIssues] = useState<GitIssue[]>([]);
  const [activeIssue, setActiveIssue] = useState<GitIssue | null>(null);
  const [issueNotes, setIssueNotes] = useState<GitNote[]>([]);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [commentText, setCommentText] = useState("");
  const [editingNote, setEditingNote] = useState<{ id: number; body: string } | null>(null);

  const [mrState, setMrState] = useState<"opened" | "merged" | "closed" | "all">("opened");
  const [mrs, setMrs] = useState<GitMr[]>([]);
  const [activeMr, setActiveMr] = useState<GitMr | null>(null);
  const [mrSubTab, setMrSubTab] = useState<"notes" | "changes">("notes");
  const [mrDiscussions, setMrDiscussions] = useState<GitDiscussion[]>([]);
  const [mrChanges, setMrChanges] = useState<GitChange[]>([]);
  const [replyTarget, setReplyTarget] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [newMrOpen, setNewMrOpen] = useState(false);
  const [mrSource, setMrSource] = useState("");
  const [mrTarget, setMrTarget] = useState("");

  const [pipelines, setPipelines] = useState<GitPipeline[]>([]);
  const [activePipeline, setActivePipeline] = useState<GitPipeline | null>(null);
  const [jobs, setJobs] = useState<GitJob[]>([]);
  const [jobTrace, setJobTrace] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadProjects = useCallback(async (tab: "recent" | "starred" | "search", q = "") => {
    if (!isReal) {
      setListErr("离线演示模式无法读取清华 GitLab");
      return;
    }
    setLoadingList(true);
    setListErr(null);
    const r =
      tab === "starred"
        ? await gitOp<unknown>("gitlab.starred", [1])
        : tab === "search" && q.trim()
          ? await gitOp<unknown>("gitlab.search", [q.trim(), 1])
          : await gitOp<unknown>("gitlab.projects", [1]);
    setLoadingList(false);
    if (!r.ok) {
      setListErr(ui("暂时无法读取项目，请重试"));
      setProjects([]);
      return;
    }
    setProjects(asArray<GitProject>(r.value));
  }, [isReal]);

  useEffect(() => {
    if (!project && listTab !== "search") void loadProjects(listTab);
  }, [project, listTab, loadProjects]);

  const loadTree = useCallback(async (pid: number, refName: string, subPath: string) => {
    setLoadingRepo(true);
    const r = await gitOp<unknown>("gitlab.tree", [pid, subPath, refName]);
    setLoadingRepo(false);
    const nodes = asArray<GitTreeNode>(r.value).sort((a, b) => (a.type === "tree" ? 0 : 1) - (b.type === "tree" ? 0 : 1) || a.name.localeCompare(b.name));
    setTree(nodes);
    setTreePath(subPath);
    if (!subPath) {
      const rm = nodes.find((n) => n.type === "blob" && /^readme(?:\.(?:md|markdown|txt))?$/i.test(n.name)) ?? null;
      setReadmeNode(rm);
    } else {
      setReadmeNode(null);
    }
  }, []);

  const openProject = useCallback(async (p: GitProject) => {
    setProject(p);
    setRepoTab("files");
    setActiveIssue(null);
    setActiveMr(null);
    setActivePipeline(null);
    setJobTrace(null);
    const [detailR, brR] = await Promise.all([gitOp<GitProject>("gitlab.project", [p.id]), gitOp<unknown>("gitlab.branches", [p.id])]);
    const full = detailR.ok && detailR.value ? { ...p, ...detailR.value } : p;
    setProject(full);
    const brList = asArray<GitBranch>(brR.value);
    setBranches(brList);
    const def = full.default_branch || brList.find((b) => b.default)?.name || brList[0]?.name || "main";
    setBranch(def);
    setMrTarget(def);
    void loadTree(full.id, def, "");
  }, [loadTree]);

  useEffect(() => {
    if (initialProjectId && project?.id === initialProjectId && branches.length === 0 && tree.length === 0) {
      void openProject(project);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadIssues = useCallback(async (pid: number, st: string) => {
    setLoadingRepo(true);
    const r = await gitOp<unknown>("gitlab.issues", [pid, { state: st, page: 1 }]);
    setLoadingRepo(false);
    setIssues(asArray<GitIssue>(r.value));
  }, []);

  const openIssueDetail = async (pid: number, iss: GitIssue) => {
    setActiveIssue(iss);
    setCommentText("");
    setEditingNote(null);
    const [d, n] = await Promise.all([gitOp<GitIssue>("gitlab.issue", [pid, iss.iid]), gitOp<unknown>("gitlab.issueNotes", [pid, iss.iid])]);
    if (d.ok && d.value) setActiveIssue(d.value);
    setIssueNotes(asArray<GitNote>(n.value));
  };

  const loadMrs = useCallback(async (pid: number, st: string) => {
    setLoadingRepo(true);
    const r = await gitOp<unknown>("gitlab.mergeRequests", [pid, { state: st, page: 1 }]);
    setLoadingRepo(false);
    setMrs(asArray<GitMr>(r.value));
  }, []);

  const openMrDetail = async (pid: number, mr: GitMr) => {
    setActiveMr(mr);
    setMrSubTab("notes");
    setCommentText("");
    setReplyTarget(null);
    const [d, disc, ch] = await Promise.all([
      gitOp<GitMr>("gitlab.mergeRequest", [pid, mr.iid]),
      gitOp<unknown>("gitlab.discussions", ["mr", pid, mr.iid]),
      gitOp<unknown>("gitlab.mergeRequestChanges", [pid, mr.iid]),
    ]);
    if (d.ok && d.value) setActiveMr(d.value);
    setMrDiscussions(asArray<GitDiscussion>(disc.value));
    setMrChanges(asArray<GitChange>(ch.value));
  };

  const loadPipelines = useCallback(async (pid: number) => {
    setLoadingRepo(true);
    const r = await gitOp<unknown>("gitlab.pipelines", [pid, { page: 1 }]);
    setLoadingRepo(false);
    setPipelines(asArray<GitPipeline>(r.value));
  }, []);

  const openPipeline = async (pid: number, pl: GitPipeline) => {
    setActivePipeline(pl);
    setJobTrace(null);
    const r = await gitOp<unknown>("gitlab.jobs", [pid, pl.id]);
    setJobs(asArray<GitJob>(r.value));
  };

  const openJobTrace = async (pid: number, job: GitJob) => {
    setBusy(true);
    const r = await gitOp<unknown>("gitlab.jobTrace", [pid, job.id]);
    setBusy(false);
    setJobTrace({ name: `${job.stage ? `${job.stage} / ` : ""}${job.name}`, text: typeof r.value === "string" ? r.value : JSON.stringify(r.value ?? "", null, 2) });
  };

  useEffect(() => {
    if (!project) return;
    if (repoTab === "issues") void loadIssues(project.id, issueState);
    if (repoTab === "mrs") void loadMrs(project.id, mrState);
    if (repoTab === "pipelines") void loadPipelines(project.id);
  }, [project, repoTab, issueState, mrState, loadIssues, loadMrs, loadPipelines]);

  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    if (lastRefresh.current === refreshKey) return;
    lastRefresh.current = refreshKey;
    if (!project) void loadProjects(listTab, listQuery);
    else if (repoTab === "files") void loadTree(project.id, branch, treePath);
    else if (repoTab === "issues") void loadIssues(project.id, issueState);
    else if (repoTab === "mrs") void loadMrs(project.id, mrState);
    else void loadPipelines(project.id);
  }, [refreshKey, project, listTab, listQuery, repoTab, branch, treePath, issueState, mrState, loadProjects, loadTree, loadIssues, loadMrs, loadPipelines]);

  const rawBlobUrl = (pid: number, sha: string, name: string) =>
    `/__pilot/file/gitlab?${new URLSearchParams({ projectId: String(pid), sha, name }).toString()}`;

  const segments = treePath.split("/").filter(Boolean);

  if (!project) {
    return (
      <div className="pv-shell">
        <div className="pv-hero">
          <div className="pv-kicker">开发</div>
          <h1 className="pv-title">清华 GitLab</h1>
          <div className="pv-sub">{`${projects.length} 个仓库`}</div>
        </div>
        <div className="pv-toolbar">
          <div className="pt-pills">
            {([
              ["recent", "最近参与"],
              ["starred", "星标仓库"],
              ["search", "全站搜索"],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" className="pt-pill pt-pill--sm" aria-pressed={listTab === id} onClick={() => setListTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="pilot-tool" onClick={() => void loadProjects(listTab, listQuery)}>
            刷新
          </button>
        </div>
        <div className="pv-searchbar">
          <input
            className="pv-input"
            placeholder={listTab === "search" ? "输入关键字搜索全站仓库后回车……" : "筛选当前列表……"}
            value={listQuery}
            onChange={(e) => setListQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && listTab === "search") void loadProjects("search", listQuery);
            }}
          />
          {listTab === "search" && (
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => void loadProjects("search", listQuery)}>
              搜索
            </button>
          )}
        </div>
        {listErr ? (
          <div className="pv-panel">
            <div className="pv-row">
              <button type="button" className="pt-btn" onClick={() => void loadProjects(listTab, listQuery)}>
                重试
              </button>
              {onNeedLogin && (
                <button type="button" className="pt-btn pt-btn--quiet" onClick={onNeedLogin}>
                  重新登录
                </button>
              )}
            </div>
          </div>
        ) : loadingList ? (
          <div className="pv-empty">正在读取仓库……</div>
        ) : (
          <div className="pv-list">
            {projects
              .filter((p) => listTab === "search" || !listQuery.trim() || `${p.name_with_namespace ?? p.name} ${p.description ?? ""}`.toLowerCase().includes(listQuery.trim().toLowerCase()))
              .map((p) => (
                <button key={p.id} type="button" className="pv-item" onClick={() => void openProject(p)}>
                  <div className="pv-item-main">
                    <div className="pv-item-title">{p.name_with_namespace || p.name}</div>
                    <div className="pv-item-sub">{p.description || `默认分支 ${p.default_branch || "main"}`}</div>
                  </div>
                  <div className="pv-item-meta">{fmtDate(p.last_activity_at)}</div>
                </button>
              ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="pv-shell">
      <div className="pv-hero">
        <button type="button" className="pv-kicker-btn" onClick={() => setProject(null)}>
          清华 GitLab / 返回列表
        </button>
        <h1 className="pv-title">{project.name_with_namespace || project.name}</h1>
        {project.description && <div className="pv-sub">{project.description}</div>}
      </div>

      <div className="pv-toolbar">
        <div className="pt-pills">
          {([
            ["files", "代码文件"],
            ["issues", "Issue"],
            ["mrs", "合并请求"],
            ["pipelines", "流水线"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="pt-pill pt-pill--sm"
              aria-pressed={repoTab === id}
              onClick={() => {
                setRepoTab(id);
                setActiveIssue(null);
                setActiveMr(null);
                setActivePipeline(null);
                setJobTrace(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {repoTab === "files" && branches.length > 0 && (
          <select
            className="pv-select"
            value={branch}
            onChange={(e) => {
              const next = e.target.value;
              setBranch(next);
              void loadTree(project.id, next, "");
            }}
          >
            {branches.map((b) => (
              <option key={b.name} value={b.name}>
                分支: {b.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {repoTab === "files" && (
        <>
          <div className="pv-crumbs">
            <button type="button" className="pilot-tool" onClick={() => void loadTree(project.id, branch, "")}>
              根目录
            </button>
            {segments.map((seg, i) => (
              <span key={`${seg}-${i}`} className="pv-crumbs">
                <span>/</span>
                <button type="button" className="pilot-tool" onClick={() => void loadTree(project.id, branch, segments.slice(0, i + 1).join("/"))}>
                  {seg}
                </button>
              </span>
            ))}
          </div>
          {loadingRepo ? (
            <div className="pv-empty">正在读取目录……</div>
          ) : (
            <div className="pv-list">
              {treePath && (
                <button type="button" className="pv-item" onClick={() => void loadTree(project.id, branch, segments.slice(0, -1).join("/"))}>
                  <div className="pv-item-main">
                    <div className="pv-item-title">..</div>
                    <div className="pv-item-sub">返回上级目录</div>
                  </div>
                </button>
              )}
              {tree.length === 0 && <div className="pv-empty">目录为空</div>}
              {tree.map((node) => (
                <button
                  key={`${node.type}:${node.path}`}
                  type="button"
                  className="pv-item"
                  onClick={() => {
                    if (node.type === "tree") void loadTree(project.id, branch, node.path);
                    else onPreview({ name: node.name, url: rawBlobUrl(project.id, node.id, node.name), subtitle: `${branch} / ${node.path}` });
                  }}
                >
                  <div className="pv-item-main">
                    <div className="pv-item-title">
                      {node.name}
                      {node.type === "tree" ? "/" : ""}
                    </div>
                  </div>
                  <div className="pv-item-meta">{node.type === "tree" ? "目录" : "预览"}</div>
                </button>
              ))}
            </div>
          )}
          {readmeNode && (
            <FilePreviewView
              embedded
              name={readmeNode.name}
              url={rawBlobUrl(project.id, readmeNode.id, readmeNode.name)}
              subtitle={`${branch} / ${readmeNode.path}`}
            />
          )}
        </>
      )}

      {repoTab === "issues" && !activeIssue && (
        <>
          <div className="pv-toolbar">
            <div className="pt-pills">
              {([
                ["opened", "进行中"],
                ["closed", "已关闭"],
                ["all", "全部"],
              ] as const).map(([s, label]) => (
                <button key={s} type="button" className="pt-pill pt-pill--sm" aria-pressed={issueState === s} onClick={() => setIssueState(s)}>
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => setNewIssueOpen((v) => !v)}>
              {newIssueOpen ? "收起表单" : "新建 Issue"}
            </button>
          </div>
          {newIssueOpen && (
            <div className="pv-panel">
              <input className="pv-input" placeholder="Issue 标题" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
              <textarea className="pv-textarea" rows={4} placeholder="详细说明（支持 Markdown）" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
              <div className="pv-row">
                <button
                  type="button"
                  className="pt-btn"
                  disabled={busy || !newTitle.trim()}
                  onClick={async () => {
                    if (!window.confirm(`确认在 ${project.name} 创建 Issue「${newTitle.trim()}」？`)) return;
                    setBusy(true);
                    const r = await gitOp("gitlab.createIssue", [project.id, newTitle.trim(), newDesc], true);
                    setBusy(false);
                    if (r.ok) {
                      setNewTitle("");
                      setNewDesc("");
                      setNewIssueOpen(false);
                      onToast("Issue 已创建");
                      void loadIssues(project.id, issueState);
                    }
                  }}
                >
                  提交 Issue
                </button>
              </div>
            </div>
          )}
          <div className="pv-list">
            {loadingRepo && <div className="pv-empty">加载中……</div>}
            {!loadingRepo && issues.length === 0 && <div className="pv-empty">暂无 Issue</div>}
            {issues.map((iss) => (
              <button key={iss.iid} type="button" className="pv-item" onClick={() => void openIssueDetail(project.id, iss)}>
                <div className="pv-item-main">
                  <div className="pv-item-title">
                    #{iss.iid} {iss.title}
                  </div>
                  <div className="pv-item-sub">{[iss.state === "opened" ? "进行中" : "已关闭", iss.author?.name, ...(iss.labels ?? [])].filter(Boolean).join(", ")}</div>
                </div>
                <div className="pv-item-meta">{fmtDate(iss.updated_at)}</div>
              </button>
            ))}
          </div>
        </>
      )}

      {repoTab === "issues" && activeIssue && (
        <div className="pv-detail">
          <div className="pv-toolbar">
            <button type="button" className="pilot-tool" onClick={() => setActiveIssue(null)}>
              返回 Issue 列表
            </button>
            <div className="pv-row">
              {(["thumbsup", "heart", "eyes"] as const).map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="pilot-tool"
                  disabled={busy}
                  onClick={async () => {
                    const r = await gitOp("gitlab.react", ["issue", project.id, activeIssue.iid, emoji], true);
                    if (r.ok) onToast(`已添加回应 ${emoji}`);
                  }}
                >
                  +{emoji}
                </button>
              ))}
              <button
                type="button"
                className="pt-pill pt-pill--sm"
                disabled={busy}
                onClick={async () => {
                  const target = activeIssue.state === "opened" ? "close" : "reopen";
                  if (!window.confirm(`确认${target === "close" ? "关闭" : "重新打开"} #${activeIssue.iid}？`)) return;
                  setBusy(true);
                  const r = await gitOp("gitlab.setState", ["issue", project.id, activeIssue.iid, target], true);
                  setBusy(false);
                  if (r.ok) {
                    onToast(target === "close" ? "已关闭 Issue" : "已重开 Issue");
                    void openIssueDetail(project.id, { ...activeIssue, state: target === "close" ? "closed" : "opened" });
                  }
                }}
              >
                {activeIssue.state === "opened" ? "关闭 Issue" : "重新打开"}
              </button>
            </div>
          </div>
          <div className="pv-panel">
            <h3>
              #{activeIssue.iid} {activeIssue.title}
            </h3>
            <div className="pv-muted">{[activeIssue.state, activeIssue.author?.name, fmtDate(activeIssue.updated_at)].filter(Boolean).join(", ")}</div>
            <pre className="pv-plain">{activeIssue.description || "（无正文说明）"}</pre>
          </div>
          <div className="pv-list">
            {issueNotes
              .filter((n) => !n.system)
              .map((n) => (
                <div key={n.id} className="pv-panel">
                  <div className="pv-panel-head">
                    <span>{n.author?.name || "成员"}</span>
                    <div className="pv-row">
                      <span className="pv-muted">{fmtDate(n.created_at)}</span>
                      <button type="button" className="pilot-tool" onClick={() => setEditingNote({ id: n.id, body: n.body })}>
                        编辑
                      </button>
                    </div>
                  </div>
                  {editingNote?.id === n.id ? (
                    <>
                      <textarea className="pv-textarea" rows={3} value={editingNote.body} onChange={(e) => setEditingNote({ ...editingNote, body: e.target.value })} />
                      <div className="pv-row">
                        <button
                          type="button"
                          className="pt-pill pt-pill--sm"
                          onClick={async () => {
                            const r = await gitOp("gitlab.updateComment", ["issue", project.id, activeIssue.iid, n.id, editingNote.body], true);
                            if (r.ok) {
                              setEditingNote(null);
                              void openIssueDetail(project.id, activeIssue);
                            }
                          }}
                        >
                          保存
                        </button>
                        <button type="button" className="pilot-tool" onClick={() => setEditingNote(null)}>
                          取消
                        </button>
                      </div>
                    </>
                  ) : (
                    <pre className="pv-plain">{n.body}</pre>
                  )}
                </div>
              ))}
          </div>
          <div className="pv-panel">
            <textarea className="pv-textarea" rows={3} placeholder="发表评论……" value={commentText} onChange={(e) => setCommentText(e.target.value)} />
            <button
              type="button"
              className="pt-btn"
              disabled={busy || !commentText.trim()}
              onClick={async () => {
                if (!window.confirm("确认发表这条评论？")) return;
                setBusy(true);
                const r = await gitOp("gitlab.comment", ["issue", project.id, activeIssue.iid, commentText.trim()], true);
                setBusy(false);
                if (r.ok) {
                  setCommentText("");
                  void openIssueDetail(project.id, activeIssue);
                }
              }}
            >
              发表评论
            </button>
          </div>
        </div>
      )}

      {repoTab === "mrs" && !activeMr && (
        <>
          <div className="pv-toolbar">
            <div className="pt-pills">
              {([
                ["opened", "进行中"],
                ["merged", "已合并"],
                ["closed", "已关闭"],
                ["all", "全部"],
              ] as const).map(([s, label]) => (
                <button key={s} type="button" className="pt-pill pt-pill--sm" aria-pressed={mrState === s} onClick={() => setMrState(s)}>
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => setNewMrOpen((v) => !v)}>
              {newMrOpen ? "收起表单" : "新建合并请求"}
            </button>
          </div>
          {newMrOpen && (
            <div className="pv-panel">
              <div className="pv-grid-2">
                <select className="pv-select" value={mrSource} onChange={(e) => setMrSource(e.target.value)}>
                  <option value="">选择源分支</option>
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      源: {b.name}
                    </option>
                  ))}
                </select>
                <select className="pv-select" value={mrTarget} onChange={(e) => setMrTarget(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      目标: {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <input className="pv-input" placeholder="合并请求标题" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
              <textarea className="pv-textarea" rows={3} placeholder="变更说明" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
              <button
                type="button"
                className="pt-btn"
                disabled={busy || !mrSource || !mrTarget || !newTitle.trim()}
                onClick={async () => {
                  if (!window.confirm(`确认创建合并请求 ${mrSource} → ${mrTarget}？`)) return;
                  setBusy(true);
                  const r = await gitOp("gitlab.createMergeRequest", [project.id, mrSource, mrTarget, newTitle.trim(), newDesc], true);
                  setBusy(false);
                  if (r.ok) {
                    setNewTitle("");
                    setNewDesc("");
                    setNewMrOpen(false);
                    onToast("合并请求已创建");
                    void loadMrs(project.id, mrState);
                  }
                }}
              >
                提交合并请求
              </button>
            </div>
          )}
          <div className="pv-list">
            {loadingRepo && <div className="pv-empty">加载中……</div>}
            {!loadingRepo && mrs.length === 0 && <div className="pv-empty">暂无合并请求</div>}
            {mrs.map((mr) => (
              <button key={mr.iid} type="button" className="pv-item" onClick={() => void openMrDetail(project.id, mr)}>
                <div className="pv-item-main">
                  <div className="pv-item-title">
                    !{mr.iid} {mr.title}
                  </div>
                  <div className="pv-item-sub">
                    {[mr.source_branch && mr.target_branch ? `${mr.source_branch} → ${mr.target_branch}` : "", mr.state, mr.author?.name].filter(Boolean).join(", ")}
                  </div>
                </div>
                <div className="pv-item-meta">{fmtDate(mr.updated_at)}</div>
              </button>
            ))}
          </div>
        </>
      )}

      {repoTab === "mrs" && activeMr && (
        <div className="pv-detail">
          <div className="pv-toolbar">
            <button type="button" className="pilot-tool" onClick={() => setActiveMr(null)}>
              返回 MR 列表
            </button>
            <div className="pv-row">
              <button type="button" className="pt-pill pt-pill--sm" aria-pressed={mrSubTab === "notes"} onClick={() => setMrSubTab("notes")}>
                讨论 ({mrDiscussions.length})
              </button>
              <button type="button" className="pt-pill pt-pill--sm" aria-pressed={mrSubTab === "changes"} onClick={() => setMrSubTab("changes")}>
                文件变更 ({mrChanges.length})
              </button>
              {activeMr.state === "opened" && (
                <>
                  <button
                    type="button"
                    className="pt-pill pt-pill--sm"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm(`确认合并 !${activeMr.iid} (${activeMr.source_branch} → ${activeMr.target_branch})？`)) return;
                      setBusy(true);
                      const r = await gitOp("gitlab.mergeMergeRequest", [project.id, activeMr.iid], true);
                      setBusy(false);
                      if (r.ok) {
                        onToast("已合并请求");
                        void openMrDetail(project.id, { ...activeMr, state: "merged" });
                      }
                    }}
                  >
                    合并
                  </button>
                  <button
                    type="button"
                    className="pilot-tool"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm(`确认关闭 !${activeMr.iid}？`)) return;
                      const r = await gitOp("gitlab.setState", ["mr", project.id, activeMr.iid, "close"], true);
                      if (r.ok) void openMrDetail(project.id, { ...activeMr, state: "closed" });
                    }}
                  >
                    关闭
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="pv-panel">
            <h3>
              !{activeMr.iid} {activeMr.title}
            </h3>
            <div className="pv-muted">
              {[activeMr.source_branch && activeMr.target_branch ? `${activeMr.source_branch} → ${activeMr.target_branch}` : "", activeMr.state, activeMr.author?.name].filter(Boolean).join(", ")}
            </div>
            {activeMr.description && <pre className="pv-plain">{activeMr.description}</pre>}
          </div>
          {mrSubTab === "notes" ? (
            <>
              {mrDiscussions.map((disc) => {
                const notes = (disc.notes ?? []).filter((n) => !n.system);
                if (notes.length === 0) return null;
                const first = notes[0]!;
                return (
                  <div key={disc.id} className="pv-panel">
                    {notes.map((n) => (
                      <div key={n.id} className="pv-disc-note">
                        <div className="pv-panel-head">
                          <span>{n.author?.name || "成员"}</span>
                          <span className="pv-muted">{fmtDate(n.created_at)}</span>
                        </div>
                        <pre className="pv-plain">{n.body}</pre>
                      </div>
                    ))}
                    <div className="pv-row">
                      <button type="button" className="pilot-tool" onClick={() => setReplyTarget(replyTarget === disc.id ? null : disc.id)}>
                        回复
                      </button>
                      {first.resolvable && (
                        <button
                          type="button"
                          className="pilot-tool"
                          onClick={async () => {
                            const r = await gitOp("gitlab.resolveDiscussion", ["mr", project.id, activeMr.iid, disc.id, !first.resolved], true);
                            if (r.ok) void openMrDetail(project.id, activeMr);
                          }}
                        >
                          {first.resolved ? "取消解决" : "标记已解决"}
                        </button>
                      )}
                    </div>
                    {replyTarget === disc.id && (
                      <div className="pv-row" style={{ marginTop: 8 }}>
                        <input className="pv-input" placeholder="回复讨论串……" value={replyText} onChange={(e) => setReplyText(e.target.value)} />
                        <button
                          type="button"
                          className="pt-pill pt-pill--sm"
                          onClick={async () => {
                            if (!replyText.trim()) return;
                            const r = await gitOp("gitlab.reply", ["mr", project.id, activeMr.iid, disc.id, replyText.trim()], true);
                            if (r.ok) {
                              setReplyText("");
                              setReplyTarget(null);
                              void openMrDetail(project.id, activeMr);
                            }
                          }}
                        >
                          发送
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="pv-panel">
                <textarea className="pv-textarea" rows={3} placeholder="添加评论……" value={commentText} onChange={(e) => setCommentText(e.target.value)} />
                <button
                  type="button"
                  className="pt-btn"
                  disabled={busy || !commentText.trim()}
                  onClick={async () => {
                    if (!window.confirm("确认发表评论？")) return;
                    const r = await gitOp("gitlab.comment", ["mr", project.id, activeMr.iid, commentText.trim()], true);
                    if (r.ok) {
                      setCommentText("");
                      void openMrDetail(project.id, activeMr);
                    }
                  }}
                >
                  发表评论
                </button>
              </div>
            </>
          ) : (
            <div className="pv-list">
              {mrChanges.length === 0 && <div className="pv-empty">暂无文件变更</div>}
              {mrChanges.map((ch) => (
                <div key={ch.new_path || ch.old_path} className="pv-panel">
                  <div className="pv-panel-head">
                    <span>{ch.new_path || ch.old_path}</span>
                    <span className="pv-muted">{ch.new_file ? "新增" : ch.deleted_file ? "删除" : "修改"}</span>
                  </div>
                  <pre className="pv-diff">
                    {(ch.diff || "").split("\n").map((ln, i) => (
                      <div key={i} className={ln.startsWith("+") && !ln.startsWith("+++") ? "pv-diff-add" : ln.startsWith("-") && !ln.startsWith("---") ? "pv-diff-del" : ln.startsWith("@@") ? "pv-diff-hunk" : ""}>
                        {ln || " "}
                      </div>
                    ))}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {repoTab === "pipelines" && (
        <div className="pv-detail">
          {!activePipeline ? (
            <div className="pv-list">
              {loadingRepo && <div className="pv-empty">加载中……</div>}
              {!loadingRepo && pipelines.length === 0 && <div className="pv-empty">暂无流水线记录</div>}
              {pipelines.map((pl) => (
                <button key={pl.id} type="button" className="pv-item" onClick={() => void openPipeline(project.id, pl)}>
                  <div className="pv-item-main">
                    <div className="pv-item-title">
                      #{pl.id} {pl.ref || ""}
                    </div>
                    <div className="pv-item-sub">{[pl.status, pl.sha ? pl.sha.slice(0, 8) : ""].filter(Boolean).join(", ")}</div>
                  </div>
                  <div className="pv-item-meta">{fmtDate(pl.updated_at)}</div>
                </button>
              ))}
            </div>
          ) : (
            <>
              <button type="button" className="pilot-tool" onClick={() => { setActivePipeline(null); setJobTrace(null); }}>
                返回流水线列表
              </button>
              <div className="pv-list">
                {jobs.map((j) => (
                  <button key={j.id} type="button" className="pv-item" onClick={() => void openJobTrace(project.id, j)}>
                    <div className="pv-item-main">
                      <div className="pv-item-title">
                        {j.stage ? `${j.stage} / ` : ""}
                        {j.name}
                      </div>
                      <div className="pv-item-sub">{j.status}</div>
                    </div>
                    <div className="pv-item-meta">{typeof j.duration === "number" ? `${Math.round(j.duration)}s` : "看日志"}</div>
                  </button>
                ))}
              </div>
              {jobTrace && (
                <div className="pv-panel">
                  <div className="pv-panel-head">
                    <h3>{jobTrace.name}</h3>
                    <button type="button" className="pilot-tool" onClick={() => setJobTrace(null)}>
                      关闭日志
                    </button>
                  </div>
                  <pre className="pfp-code">{jobTrace.text || "（无日志输出）"}</pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
