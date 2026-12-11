import { CampusDownload } from "./CampusDownload.tsx";
import { ui } from "@pilotthu/gui";
import { callBridgeResult } from "./realData.ts";
import { pilotFetch } from "./diagnostics.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PreviewTarget } from "./FilePreviewView.tsx";

interface CloudRepo {
  id: string;
  name: string;
  size?: number;
  mtime?: number;
  repoType?: string;
}

interface CloudEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
  mtime?: number;
}

function fmtSize(n?: number): string {
  if (!n || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtTime(t?: number): string {
  if (!t) return "";
  const ms = t > 1e12 ? t : t * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function callOp<T>(method: string, args: unknown[] = [], confirm = false) {
  return callBridgeResult<T>(method, args, confirm);
}

const APP_REPO_RE = /^(?:oh|onethu|pilotthu)(?:$|[-_\s])/i;

export function PilotCloudView({
  initialRepoId,
  initialPath = "/",
  refreshKey,
  isReal,
  onPreview,
  onNeedLogin,
  onToast,
}: {
  initialRepoId?: string;
  initialPath?: string;
  refreshKey?: number;
  isReal: boolean;
  onPreview: (target: PreviewTarget) => void;
  onNeedLogin?: () => void;
  onToast: (msg: string) => void;
}) {
  const [phase, setPhase] = useState<"connecting" | "ready" | "error">("connecting");
  const [repos, setRepos] = useState<CloudRepo[]>([]);
  const [repo, setRepo] = useState<CloudRepo | null>(null);
  const [dirPath, setDirPath] = useState(initialPath || "/");
  const [entries, setEntries] = useState<CloudEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchRows, setSearchRows] = useState<CloudEntry[] | null>(null);
  const [busyOp, setBusyOp] = useState(false);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const loadRepos = useCallback(async (connect = false) => {
    if (!isReal) {
      setPhase("error");
      return;
    }
    setPhase("connecting");
    let r = await callOp<CloudRepo[]>("cloud.repos");
    if (!r.ok && connect) {
      const auto = await pilotFetch("/__pilot/cloud/auto-connect", { method: "POST" }).then((x) => x.json() as Promise<{ ok?: boolean; message?: string }>).catch(() => ({ ok: false, message: "自动连接失败" }));
      if (!auto.ok) {
        setPhase("error");
        return;
      }
      r = await callOp<CloudRepo[]>("cloud.repos");
    }
    if (!r.ok || !Array.isArray(r.value)) {
      setPhase("error");
      return;
    }
    const clean = r.value.filter((it) => it?.id && !APP_REPO_RE.test(String(it.name ?? "").trim()));
    setRepos(clean);
    setRepo(current => clean.find(item => item.id === (current?.id ?? initialRepoId)) ?? null);
    setPhase("ready");
  }, [isReal, initialRepoId]);

  useEffect(() => {
    setRepo(null);
    setDirPath(initialPath);
  }, [initialRepoId, initialPath]);

  useEffect(() => {
    void loadRepos();
  }, [loadRepos, refreshKey]);

  const loadDir = useCallback(async (repoId: string, targetPath: string) => {
    setLoadingDir(true);
    setSearchRows(null);
    setShareLink(null);
    const norm = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
    const r = await callOp<CloudEntry[]>("cloud.list", [repoId, norm]);
    setLoadingDir(false);
    if (r.ok && Array.isArray(r.value)) {
      const sorted = [...r.value].sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1) || a.name.localeCompare(b.name, "zh-Hans-CN"));
      setEntries(sorted);
      setDirPath(norm);
    } else {
    }
  }, [onToast]);

  useEffect(() => {
    if (phase === "ready" && repo) {
      void loadDir(repo.id, dirPath);
    }
  }, [phase, repo]); // eslint-disable-line react-hooks/exhaustive-deps

  const runSearch = async () => {
    if (!repo) return;
    const q = searchQ.trim();
    if (!q) {
      setSearchRows(null);
      return;
    }
    setLoadingDir(true);
    const r = await callOp<CloudEntry[]>("cloud.search", [repo.id, q]);
    setLoadingDir(false);
    if (r.ok && Array.isArray(r.value)) setSearchRows(r.value);
  };

  const fullPathOf = (entry: CloudEntry) => {
    if (entry.path && entry.path.startsWith("/")) return entry.path;
    return dirPath === "/" ? `/${entry.name}` : `${dirPath.replace(/\/+$/, "")}/${entry.name}`;
  };

  const openEntry = (entry: CloudEntry) => {
    if (!repo) return;
    const fp = fullPathOf(entry);
    if (entry.kind === "dir") {
      void loadDir(repo.id, fp);
      return;
    }
    const qs = new URLSearchParams({ repoId: repo.id, path: fp }).toString();
    onPreview({
      name: entry.name,
      url: `/__pilot/file/cloud?${qs}`,
      subtitle: `${repo.name}${fp}`,
    });
  };

  const handleMkdir = async () => {
    if (!repo) return;
    const name = window.prompt("输入新建文件夹名称")?.trim();
    if (!name || name.includes("/") || name.includes("..")) return;
    const target = dirPath === "/" ? `/${name}` : `${dirPath.replace(/\/+$/, "")}/${name}`;
    setBusyOp(true);
    const res = await pilotFetch("/__pilot/cloud/mkdir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId: repo.id, path: target, confirm: true }),
    }).then((x) => x.json() as Promise<{ ok?: boolean; message?: string }>).catch(() => ({ ok: false, message: "创建失败" }));
    setBusyOp(false);
    if (res.ok) {
      onToast(`已创建文件夹 ${name}`);
      void loadDir(repo.id, dirPath);
    }
  };

  const handleUpload = async (file: File) => {
    if (!repo) return;
    if (file.size > 30 * 1024 * 1024) {
      onToast("单文件上传上限为 30 MB");
      return;
    }
    if (!window.confirm(`确认上传「${file.name}」到 ${repo.name}${dirPath}？`)) return;
    setBusyOp(true);
    try {
      const base64 = await readAsBase64(file);
      const res = await pilotFetch("/__pilot/cloud/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoId: repo.id, dir: dirPath, name: file.name, base64, confirm: true }),
      }).then((x) => x.json() as Promise<{ ok?: boolean; message?: string }>);
      if (res.ok) {
        onToast(`已上传 ${file.name}`);
        void loadDir(repo.id, dirPath);
      }
    } finally {
      setBusyOp(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  const handleShare = async (entry: CloudEntry) => {
    if (!repo) return;
    const fp = fullPathOf(entry);
    if (!window.confirm(`确认为「${entry.name}」生成 7 天公开只读分享链接？`)) return;
    setBusyOp(true);
    const r = await callOp<{ link: string }>("cloud.share", [repo.id, fp, 7], true);
    setBusyOp(false);
    if (r.ok && r.value?.link) {
      setShareLink(r.value.link);
      void navigator.clipboard?.writeText(r.value.link);
      onToast("已生成并复制分享链接");
    }
  };

  const handleDelete = async (entry: CloudEntry) => {
    if (!repo) return;
    const fp = fullPathOf(entry);
    if (!window.confirm(`确认删除「${entry.name}」？此操作将写入清华云盘。`)) return;
    setBusyOp(true);
    const res = await pilotFetch("/__pilot/cloud/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoId: repo.id, path: fp, kind: entry.kind, confirm: true }),
    }).then((x) => x.json() as Promise<{ ok?: boolean; message?: string }>).catch(() => ({ ok: false, message: "删除失败" }));
    setBusyOp(false);
    if (res.ok) {
      onToast(`已删除 ${entry.name}`);
      void loadDir(repo.id, dirPath);
    }
  };

  const segments = dirPath.split("/").filter(Boolean);
  const shown = searchRows ?? entries;

  return (
    <div className="pv-shell">
      <div className="pv-hero">
        <div className="pv-kicker">{ui("文件")}</div>
        <h1 className="pv-title">{repo ? repo.name : ui("清华云盘")}</h1>
        <div className="pv-sub">
          {phase === "connecting"
            ? ui("正在读取清华云盘……")
            : repo
              ? `${dirPath}，共 ${shown.length} 项`
              : `${repos.length} 个资料库`}
        </div>
      </div>

      {phase === "error" && (
        <div className="pv-panel">
          <div className="pv-row">
            <button type="button" className="pt-btn" onClick={() => void loadRepos(true)}>
              {ui("使用清华会话连接")}
            </button>
            {onNeedLogin && (
              <button type="button" className="pt-btn pt-btn--quiet" onClick={onNeedLogin}>
                {ui("管理云盘连接")}
              </button>
            )}
          </div>
        </div>
      )}

      {phase === "ready" && !repo && (
        <div className="pv-list">
          {repos.length === 0 && <div className="pv-empty">{ui("当前账号暂无可访问的资料库")}</div>}
          {repos.map((r) => (
            <button key={r.id} type="button" className="pv-item" onClick={() => { setDirPath("/"); setRepo(r); }}>
              <div className="pv-item-main">
                <div className="pv-item-title">{r.name}</div>
                <div className="pv-item-sub">{[r.repoType === "mine" ? ui("个人") : r.repoType === "group" ? ui("群组") : r.repoType === "shared" ? ui("共享") : "", fmtTime(r.mtime)].filter(Boolean).join(", ")}</div>
              </div>
              <div className="pv-item-meta">{fmtSize(r.size)}</div>
            </button>
          ))}
        </div>
      )}

      {phase === "ready" && repo && (
        <>
          <div className="pv-toolbar">
            <div className="pv-crumbs">
              <button type="button" className="pilot-tool" onClick={() => { setRepo(null); setDirPath("/"); setSearchQ(""); setSearchRows(null); }}>
                {ui("全部资料库")}
              </button>
              <span>/</span>
              <button type="button" className="pilot-tool" onClick={() => void loadDir(repo.id, "/")}>
                {repo.name}
              </button>
              {segments.map((seg, i) => (
                <span key={`${seg}-${i}`} className="pv-crumbs">
                  <span>/</span>
                  <button type="button" className="pilot-tool" onClick={() => void loadDir(repo.id, `/${segments.slice(0, i + 1).join("/")}`)}>
                    {seg}
                  </button>
                </span>
              ))}
            </div>
            <div className="pv-row">
              <input
                ref={uploadRef}
                type="file"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUpload(f);
                }}
              />
              <button type="button" className="pt-pill pt-pill--sm" disabled={busyOp} onClick={() => uploadRef.current?.click()}>
                {ui("上传文件")}
              </button>
              <button type="button" className="pt-pill pt-pill--sm" disabled={busyOp} onClick={() => void handleMkdir()}>
                {ui("新建文件夹")}
              </button>
              <button type="button" className="pilot-tool" disabled={loadingDir} onClick={() => void loadDir(repo.id, dirPath)}>
                {ui("刷新")}
              </button>
            </div>
          </div>

          <div className="pv-searchbar">
            <input
              className="pv-input"
              placeholder={ui("在此资料库内搜索文件名……")}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runSearch();
              }}
            />
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => void runSearch()}>
              {ui("搜索")}
            </button>
            {searchRows && (
              <button type="button" className="pilot-tool" onClick={() => { setSearchQ(""); setSearchRows(null); }}>
                {ui("清除")}
              </button>
            )}
          </div>

          {shareLink && (
            <div className="pv-panel">
              <div className="pv-row">
                <span className="pv-muted">{ui("分享链接（7 天有效）：")}{shareLink}</span>
                <button type="button" className="pilot-tool" onClick={() => { void navigator.clipboard?.writeText(shareLink); onToast("已复制"); }}>
                  {ui("复制")}
                </button>
                <button type="button" className="pilot-tool" onClick={() => setShareLink(null)}>
                  {ui("关闭")}
                </button>
              </div>
            </div>
          )}

          {loadingDir ? (
            <div className="pv-empty">{ui("正在读取目录……")}</div>
          ) : (
            <div className="pv-list">
              {!searchRows && dirPath !== "/" && (
                <button
                  type="button"
                  className="pv-item"
                  onClick={() => void loadDir(repo.id, segments.length <= 1 ? "/" : `/${segments.slice(0, -1).join("/")}`)}
                >
                  <div className="pv-item-main">
                    <div className="pv-item-title">..</div>
                    <div className="pv-item-sub">{ui("返回上一级")}</div>
                  </div>
                </button>
              )}
              {shown.length === 0 && <div className="pv-empty">{searchRows ? ui("没有匹配的文件") : ui("这个文件夹是空的")}</div>}
              {shown.map((e) => {
                const fp = fullPathOf(e);
                const dlHref = `/__pilot/file/cloud?${new URLSearchParams({ repoId: repo.id, path: fp, download: "1" }).toString()}`;
                return (
                  <div key={`${e.kind}:${fp}`} className="pv-item pv-item--row">
                    <button type="button" className="pv-item-hit" onClick={() => openEntry(e)}>
                      <div className="pv-item-main">
                        <div className="pv-item-title">
                          {e.name}
                          {e.kind === "dir" ? "/" : ""}
                        </div>
                        <div className="pv-item-sub">
                          {[e.kind === "dir" ? ui("文件夹") : fmtSize(e.size), fmtTime(e.mtime), searchRows ? fp : ""].filter(Boolean).join(", ")}
                        </div>
                      </div>
                    </button>
                    <div className="pv-item-ops">
                      {e.kind === "file" && (
                        <>
                          <button type="button" className="pilot-tool" onClick={() => openEntry(e)}>
                            {ui("预览")}
                          </button>
                          <CampusDownload className="pilot-tool" href={dlHref} name={e.name} style={{ textDecoration: "none" }}>
                            {ui("下载")}
                          </CampusDownload>
                        </>
                      )}
                      <button type="button" className="pilot-tool" disabled={busyOp} onClick={() => void handleShare(e)}>
                        {ui("分享")}
                      </button>
                      <button type="button" className="pilot-tool" disabled={busyOp} onClick={() => void handleDelete(e)}>
                        {ui("删除")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
