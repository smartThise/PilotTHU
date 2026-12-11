import { pilotFetch, reportPilotError } from "./diagnostics.ts";
import { isAndroidRuntime, saveAndroidFile } from "./runtimeBridge.ts";
import { ui } from "@pilotthu/gui";
import DOMPurify from "dompurify";
import { useEffect, useMemo, useRef, useState } from "react";
import { parsePptxModel, type PptxModel, type PptxPara, type PptxShape } from "./lib/pptxRender.ts";
import { buildZipTree, extractEntryBytes, readZipEntries, resolveZipNode, type ZipEntry } from "./lib/zipTree.ts";

export interface PreviewTarget {
  name: string;
  url: string;
  downloadUrl?: string;
  subtitle?: string;
  onClose?: () => void;
  embedded?: boolean;
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif"]);
const AUDIO_EXT = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac"]);
const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v"]);
const TEXT_EXT = new Set([
  "txt", "md", "markdown", "json", "jsonc", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
  "xml", "html", "htm", "css", "scss", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx", "vue", "svelte",
  "py", "rb", "php", "java", "kt", "kts", "scala", "go", "rs", "c", "h", "cc", "cpp", "cxx", "hpp", "m", "mm",
  "cs", "swift", "sh", "bash", "zsh", "fish", "ps1", "bat", "sql", "r", "rmd", "jl", "lua", "pl", "dart",
  "tex", "bib", "sty", "cls", "csv", "tsv", "log", "diff", "patch", "cmake", "makefile", "dockerfile",
  "gitignore", "gitattributes", "editorconfig", "v", "sv", "vhd", "asm", "s", "hs", "ml", "ex", "exs", "clj",
]);
const ZIP_EXT = new Set(["zip", "jar", "war", "ear", "whl", "epub", "apk"]);

function extOf(name: string): string {
  const base = name.split("/").pop() ?? name;
  const lower = base.toLowerCase();
  if (lower === "makefile" || lower === "dockerfile" || lower === "license" || lower === "readme" || lower === "cmakelists.txt") {
    return "txt";
  }
  const idx = lower.lastIndexOf(".");
  return idx > 0 ? lower.slice(idx + 1) : "";
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderSimpleMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let codeBuf: string[] = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };
  const inline = (raw: string) => {
    let s = escapeHtml(raw);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  };
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      closeList();
      if (inCode) {
        out.push(`<pre class="pfp-md-code"><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const lvl = h[1]!.length;
      out.push(`<h${lvl}>${inline(h[2]!)}</h${lvl}>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(line.replace(/^\s*[-*+]\s+/, ""))}</li>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      closeList();
      out.push(`<blockquote>${inline(line.replace(/^>\s?/, ""))}</blockquote>`);
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      closeList();
      out.push("<hr />");
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode) out.push(`<pre class="pfp-md-code"><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  return DOMPurify.sanitize(out.join("\n"), { USE_PROFILES: { html: true } });
}

interface PdfPageLike {
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }): { promise: Promise<void>; cancel: () => void };
}
interface PdfDocLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
}

function PdfCanvasViewer({ bytes }: { bytes: Uint8Array }) {
  const [doc, setDoc] = useState<PdfDocLike | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.25);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setDoc(null);
    setPageNum(1);
    const load = async () => {
      const pdfjs = await import("pdfjs-dist");
      const workerMod = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      (pdfjs.GlobalWorkerOptions as { workerSrc: string }).workerSrc = workerMod.default;
      const copy = bytes.slice();
      const loaded = await (pdfjs.getDocument({ data: copy }).promise as Promise<PdfDocLike>);
      if (alive) setDoc(loaded);
    };
    void load().catch(error => {
      if (alive) { reportPilotError("file.pdf", error); setError("pdfjs_fallback"); }
    });
    return () => {
      alive = false;
    };
  }, [bytes]);

  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    let cancelled = false;
    let task: { promise: Promise<void>; cancel: () => void } | null = null;
    void doc.getPage(pageNum).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: scale * dpr });
      const cssViewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(cssViewport.width)}px`;
      canvas.style.height = `${Math.floor(cssViewport.height)}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      task = page.render({ canvasContext: ctx, viewport });
      void task.promise.catch(() => undefined);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNum, scale]);

  const fallbackBlobUrl = useMemo(() => {
    if (error !== "pdfjs_fallback") return null;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy.buffer], { type: "application/pdf" }));
  }, [error, bytes]);

  useEffect(() => {
    return () => {
      if (fallbackBlobUrl) URL.revokeObjectURL(fallbackBlobUrl);
    };
  }, [fallbackBlobUrl]);

  if (fallbackBlobUrl) {
    return <iframe className="pfp-iframe" src={fallbackBlobUrl} title="PDF 预览" />;
  }
  if (!doc) return <div className="pfp-state">正在渲染 PDF……</div>;

  return (
    <div className="pfp-pdf">
      <div className="pfp-subbar">
        <button type="button" className="pt-pill pt-pill--sm" disabled={pageNum <= 1} onClick={() => setPageNum((p) => Math.max(1, p - 1))}>
          上一页
        </button>
        <span className="pfp-meta">
          {pageNum} / {doc.numPages}
        </span>
        <button type="button" className="pt-pill pt-pill--sm" disabled={pageNum >= doc.numPages} onClick={() => setPageNum((p) => Math.min(doc.numPages, p + 1))}>
          下一页
        </button>
        <span className="pfp-spacer" />
        <button type="button" className="pt-pill pt-pill--sm" onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(2))))}>
          缩小
        </button>
        <span className="pfp-meta">{Math.round(scale * 100)}%</span>
        <button type="button" className="pt-pill pt-pill--sm" onClick={() => setScale((s) => Math.min(2.6, Number((s + 0.2).toFixed(2))))}>
          放大
        </button>
      </div>
      <div className="pfp-pdf-stage">
        <canvas ref={canvasRef} className="pfp-pdf-canvas" />
      </div>
    </div>
  );
}

function pptxAlign(a?: PptxPara["align"]): React.CSSProperties["textAlign"] {
  if (a === "ctr") return "center";
  if (a === "r") return "right";
  if (a === "just") return "justify";
  return "left";
}

function renderPptxParas(paras: PptxPara[], defaultPx = 13) {
  return paras.map((p, pi) => (
    <div key={pi} style={{ textAlign: pptxAlign(p.align), lineHeight: 1.28, marginBottom: 2, paddingLeft: p.lvl > 0 ? p.lvl * 12 : undefined }}>
      {p.bullet ? `${p.bullet} ` : ""}
      {p.runs.map((r, ri) => (
        <span
          key={ri}
          style={{
            fontSize: r.sizePt ? `${Math.max(9, Math.min(44, r.sizePt * 0.72))}px` : `${defaultPx}px`,
            fontWeight: r.bold ? 600 : 400,
            fontStyle: r.italic ? "italic" : "normal",
            textDecoration: r.underline ? "underline" : undefined,
            color: r.color || "#181a1f",
          }}
        >
          {r.text}
        </span>
      ))}
    </div>
  ));
}

function PptxSlideShape({ shape, cx, cy }: { shape: PptxShape; cx: number; cy: number }) {
  const safeCx = cx > 0 ? cx : 12_192_000;
  const safeCy = cy > 0 ? cy : 6_858_000;
  const baseStyle: React.CSSProperties = {
    position: "absolute",
    left: `${(shape.x / safeCx) * 100}%`,
    top: `${(shape.y / safeCy) * 100}%`,
    width: `${(shape.w / safeCx) * 100}%`,
    height: `${(shape.h / safeCy) * 100}%`,
    overflow: "hidden",
    boxSizing: "border-box",
  };
  if (shape.kind === "image") {
    return <img src={shape.dataUrl} alt="" style={{ ...baseStyle, objectFit: "contain" }} />;
  }
  if (shape.kind === "line") {
    const horiz = shape.w >= shape.h;
    return (
      <div
        style={{
          ...baseStyle,
          width: horiz ? baseStyle.width : "1px",
          height: horiz ? "1px" : baseStyle.height,
          background: shape.color || "#c7cbd1",
        }}
      />
    );
  }
  if (shape.kind === "table") {
    return (
      <div style={{ ...baseStyle, overflow: "auto", fontSize: 11, color: "#1a1c20", background: "#fff" }}>
        <table className="pfp-table">
          <tbody>
            {shape.rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => (
                  <td key={ci}>{renderPptxParas(cell, 11)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (shape.kind === "unsupported") {
    return (
      <div style={{ ...baseStyle, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.04)", fontSize: 11, color: "#666" }}>
        {shape.label}
      </div>
    );
  }
  const justifyContent = shape.anchor === "ctr" ? "center" : shape.anchor === "b" ? "flex-end" : "flex-start";
  return (
    <div style={{ ...baseStyle, display: "flex", flexDirection: "column", justifyContent, background: shape.fill, padding: "2px 4px" }}>
      {renderPptxParas(shape.paras, 13)}
    </div>
  );
}

function ZipViewer({ bytes }: { bytes: Uint8Array }) {
  const [dirPath, setDirPath] = useState<string[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<{ name: string; text?: string; imgUrl?: string; err?: string } | null>(null);

  const parsed = useMemo(() => {
    try {
      const entries = readZipEntries(bytes);
      return { entries, root: buildZipTree(entries), error: null as string | null };
    } catch (e) {
      return { entries: [] as ZipEntry[], root: null, error: e instanceof Error ? e.message : "压缩包解析失败" };
    }
  }, [bytes]);

  useEffect(() => {
    return () => {
      if (selectedEntry?.imgUrl) URL.revokeObjectURL(selectedEntry.imgUrl);
    };
  }, [selectedEntry]);

  const openEntry = async (entry: ZipEntry) => {
    try {
      const raw = await extractEntryBytes(bytes, entry, 4 * 1024 * 1024);
      const ext = extOf(entry.name);
      if (IMAGE_EXT.has(ext)) {
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        const url = URL.createObjectURL(new Blob([copy.buffer]));
        setSelectedEntry({ name: entry.name, imgUrl: url });
        return;
      }
      const text = new TextDecoder("utf-8", { fatal: false }).decode(raw);
      setSelectedEntry({ name: entry.name, text });
    } catch (error) {
      reportPilotError("file.archive", error);
    }
  };

  const entryByPath = useMemo(() => new Map(parsed.entries.map((e) => [e.name.replace(/^\/+/, ""), e])), [parsed.entries]);
  if (parsed.error || !parsed.root) return null;
  const node = resolveZipNode(parsed.root, dirPath) ?? parsed.root;
  const children = node.children ?? [];
  const dirs = children.filter((c) => c.isDir);
  const files = children.filter((c) => !c.isDir);

  return (
    <div className="pfp-zip">
      <div className="pfp-subbar">
        <button type="button" className="pilot-tool" onClick={() => setDirPath([])}>
          根目录
        </button>
        {dirPath.map((seg, i) => (
          <span key={`${seg}-${i}`} className="pfp-crumb">
            <span>/</span>
            <button type="button" className="pilot-tool" onClick={() => setDirPath(dirPath.slice(0, i + 1))}>
              {seg}
            </button>
          </span>
        ))}
        <span className="pfp-spacer" />
        <span className="pfp-meta">共 {parsed.entries.length} 项</span>
      </div>
      <div className="pfp-zip-list">
        {dirPath.length > 0 && (
          <button type="button" className="pfp-zip-row" onClick={() => setDirPath((p) => p.slice(0, -1))}>
            <span>..</span>
            <span className="pfp-meta">返回上级</span>
          </button>
        )}
        {dirs.map((d) => (
          <button key={d.name} type="button" className="pfp-zip-row" onClick={() => setDirPath((p) => [...p, d.name])}>
            <span>{d.name}/</span>
            <span className="pfp-meta">文件夹</span>
          </button>
        ))}
        {files.map((f) => {
          const entry = entryByPath.get(f.path.replace(/^\/+/, ""));
          return (
            <button key={f.path} type="button" className="pfp-zip-row" onClick={() => entry && void openEntry(entry)}>
              <span>{f.name}</span>
              <span className="pfp-meta">{fmtBytes(f.size)}</span>
            </button>
          );
        })}
      </div>
      {selectedEntry && (
        <div className="pfp-zip-preview">
          <div className="pfp-subbar">
            <span className="pfp-meta">{selectedEntry.name}</span>
            <span className="pfp-spacer" />
            <button type="button" className="pilot-tool" onClick={() => setSelectedEntry(null)}>
              关闭预览
            </button>
          </div>
          {selectedEntry.err ? (
            <div className="pfp-state">{selectedEntry.err}</div>
          ) : selectedEntry.imgUrl ? (
            <img src={selectedEntry.imgUrl} alt={selectedEntry.name} className="pfp-img" />
          ) : (
            <pre className="pfp-code">{selectedEntry.text}</pre>
          )}
        </div>
      )}
    </div>
  );
}

type LoadedContent =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pdf"; bytes: Uint8Array; size: number }
  | { kind: "image"; objectUrl: string; size: number }
  | { kind: "audio"; objectUrl: string; size: number }
  | { kind: "video"; objectUrl: string; size: number }
  | { kind: "docx"; html: string; size: number }
  | { kind: "xlsx"; sheets: Array<{ name: string; rows: string[][] }>; size: number }
  | { kind: "pptx"; model: PptxModel; size: number }
  | { kind: "zip"; bytes: Uint8Array; size: number }
  | { kind: "markdown"; text: string; html: string; size: number }
  | { kind: "text"; text: string; size: number }
  | { kind: "binary"; size: number; mime: string };

export function FilePreviewView({ name, url, downloadUrl, subtitle, onClose, embedded = false, leaving }: PreviewTarget & { leaving?: boolean }) {
  const [content, setContent] = useState<LoadedContent>({ kind: "loading" });
  const [imgZoom, setImgZoom] = useState(1);
  const [imgRot, setImgRot] = useState(0);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [slideIdx, setSlideIdx] = useState(0);
  const [mdRaw, setMdRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const dlHref = downloadUrl || (url.includes("?") ? `${url}&download=1` : `${url}?download=1`);

  useEffect(() => {
    let alive = true;
    let createdUrl: string | null = null;
    setContent({ kind: "loading" });
    setImgZoom(1);
    setImgRot(0);
    setSheetIdx(0);
    setSlideIdx(0);
    setMdRaw(false);

    const ext = extOf(name);
    if (AUDIO_EXT.has(ext)) {
      setContent({ kind: "audio", objectUrl: url, size: 0 });
      return;
    }
    if (VIDEO_EXT.has(ext)) {
      setContent({ kind: "video", objectUrl: url, size: 0 });
      return;
    }

    const ctrl = new AbortController();
    void (async () => {
      const res = await pilotFetch(url, { signal: ctrl.signal });
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (!res.ok) {
        let msg = `读取失败 (${res.status})`;
        if (ct.includes("application/json")) {
          const j = (await res.json().catch(() => null)) as { message?: string } | null;
          if (j?.message) msg = j.message;
        }
        if (alive) setContent({ kind: "error", message: msg });
        return;
      }
      const ab = await res.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const size = bytes.byteLength;
      if (!alive) return;

      if (ext === "pdf" || ct.includes("application/pdf")) {
        setContent({ kind: "pdf", bytes, size });
        return;
      }
      if (IMAGE_EXT.has(ext) || ct.startsWith("image/")) {
        const mime = ct.startsWith("image/") ? ct : ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`;
        createdUrl = URL.createObjectURL(new Blob([ab], { type: mime }));
        setContent({ kind: "image", objectUrl: createdUrl, size });
        return;
      }
      if (ext === "docx") {
        try {
          const mammoth = await import("mammoth");
          const result = await mammoth.convertToHtml({ arrayBuffer: ab });
          if (alive) setContent({ kind: "docx", html: DOMPurify.sanitize(result.value, { USE_PROFILES: { html: true } }), size });
          return;
        } catch {
          setContent({ kind: "zip", bytes, size });
          return;
        }
      }
      if (ext === "xlsx" || ext === "xls") {
        try {
          const XLSX = await import("xlsx");
          const wb = XLSX.read(ab, { type: "array" });
          const sheets = wb.SheetNames.map((sn: string) => {
            const ws = wb.Sheets[sn]!;
            const rows = (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false }) as unknown[][])
              .slice(0, 500)
              .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : []));
            return { name: sn, rows };
          });
          if (alive) setContent({ kind: "xlsx", sheets, size });
          return;
        } catch {
          setContent({ kind: "binary", size, mime: ct });
          return;
        }
      }
      if (ext === "pptx") {
        try {
          const entries = readZipEntries(bytes);
          const model = await parsePptxModel(bytes, entries);
          if (alive) setContent({ kind: "pptx", model, size });
          return;
        } catch {
          setContent({ kind: "zip", bytes, size });
          return;
        }
      }
      if (ZIP_EXT.has(ext) || ct.includes("application/zip")) {
        setContent({ kind: "zip", bytes, size });
        return;
      }
      const looksText =
        TEXT_EXT.has(ext) ||
        ct.startsWith("text/") ||
        ct.includes("json") ||
        ct.includes("xml") ||
        ct.includes("javascript") ||
        !bytes.subarray(0, Math.min(bytes.length, 1024)).includes(0);
      if (looksText && size <= 6 * 1024 * 1024) {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        if (ext === "md" || ext === "markdown") {
          setContent({ kind: "markdown", text, html: renderSimpleMarkdown(text), size });
        } else {
          setContent({ kind: "text", text, size });
        }
        return;
      }
      setContent({ kind: "binary", size, mime: ct || "application/octet-stream" });
    })().catch((e) => {
      if (alive && e?.name !== "AbortError") {
        setContent({ kind: "error", message: "文件加载失败，请检查网络连接或直接下载" });
      }
    });

    return () => {
      alive = false;
      ctrl.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [name, url]);

  const textValue = content.kind === "text" || content.kind === "markdown" ? content.text : null;
  const lines = useMemo(() => (content.kind === "text" ? content.text.replace(/\r\n/g, "\n").split("\n") : []), [content]);

  const body = (
    <div className={embedded ? "pfp-card pfp-card--embedded" : "pfp-card"}>
      <div className="pfp-head">
        <div className="pfp-title-wrap">
          <div className="pfp-title">{name}</div>
          <div className="pfp-sub">
            {[subtitle, "size" in content && content.size > 0 ? fmtBytes(content.size) : ""].filter(Boolean).join(", ")}
          </div>
        </div>
        <div className="pfp-actions">
          {content.kind === "markdown" && (
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => setMdRaw((v) => !v)}>
              {mdRaw ? "渲染视图" : "源码"}
            </button>
          )}
          {textValue !== null && (
            <button
              type="button"
              className="pt-pill pt-pill--sm"
              onClick={() => {
                void navigator.clipboard?.writeText(textValue).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1600);
                });
              }}
            >
              {copied ? "已复制" : "复制"}
            </button>
          )}
          {isAndroidRuntime() && dlHref.startsWith("/__pilot/file/") ? <>
            <button type="button" className="pt-pill pt-pill--sm pfp-dl" disabled={saving} onClick={() => {
              setSaving(true);
              setSaveFailed(false);
              void saveAndroidFile(dlHref, name).catch(error => {
                setSaveFailed(true);
                reportPilotError("file.android-save", error);
              }).finally(() => setSaving(false));
            }}>{ui("下载")}</button>
            {saveFailed && <span role="status">{ui("文件保存失败")}</span>}
          </> : <a className="pt-pill pt-pill--sm pfp-dl" href={dlHref} download={name}>
            下载
          </a>}
          {onClose && (
            <button type="button" className="pilot-icon-btn" onClick={onClose} aria-label="关闭预览">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="pfp-body">
        {content.kind === "loading" && <div className="pfp-state">正在读取文件……</div>}
        {content.kind === "error" && (
          <div className="pfp-state">
            <a className="pt-pill pt-pill--sm pfp-dl" href={dlHref} download={name}>
              尝试下载原文件
            </a>
          </div>
        )}
        {content.kind === "pdf" && <PdfCanvasViewer bytes={content.bytes} />}
        {content.kind === "image" && (
          <div className="pfp-media-wrap">
            <div className="pfp-subbar">
              <button type="button" className="pt-pill pt-pill--sm" onClick={() => setImgZoom((z) => Math.max(0.25, z - 0.25))}>
                缩小
              </button>
              <span className="pfp-meta">{Math.round(imgZoom * 100)}%</span>
              <button type="button" className="pt-pill pt-pill--sm" onClick={() => setImgZoom((z) => Math.min(4, z + 0.25))}>
                放大
              </button>
              <button type="button" className="pt-pill pt-pill--sm" onClick={() => setImgRot((r) => (r + 90) % 360)}>
                旋转
              </button>
              <button
                type="button"
                className="pt-pill pt-pill--sm"
                onClick={() => {
                  setImgZoom(1);
                  setImgRot(0);
                }}
              >
                重置
              </button>
            </div>
            <div className="pfp-img-stage">
              <img
                src={content.objectUrl}
                alt={name}
                className="pfp-img"
                style={{ transform: `scale(${imgZoom}) rotate(${imgRot}deg)` }}
              />
            </div>
          </div>
        )}
        {content.kind === "audio" && (
          <div className="pfp-state">
            <audio controls src={content.objectUrl} style={{ width: "min(480px, 100%)" }} />
          </div>
        )}
        {content.kind === "video" && (
          <div className="pfp-img-stage">
            <video controls src={content.objectUrl} style={{ maxWidth: "100%", maxHeight: "70vh", borderRadius: 10 }} />
          </div>
        )}
        {content.kind === "docx" && <div className="pfp-doc-paper" dangerouslySetInnerHTML={{ __html: content.html }} />}
        {content.kind === "xlsx" && (
          <div className="pfp-sheet">
            {content.sheets.length > 1 && (
              <div className="pfp-subbar">
                {content.sheets.map((s, i) => (
                  <button key={s.name} type="button" className="pt-pill pt-pill--sm" aria-pressed={i === sheetIdx} onClick={() => setSheetIdx(i)}>
                    {s.name}
                  </button>
                ))}
              </div>
            )}
            <div className="pfp-table-wrap">
              <table className="pfp-table">
                <tbody>
                  {(content.sheets[sheetIdx]?.rows ?? []).map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (ri === 0 ? <th key={ci}>{cell}</th> : <td key={ci}>{cell}</td>))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {content.kind === "pptx" && content.model.slides.length > 0 && (() => {
          const safeIdx = Math.min(slideIdx, content.model.slides.length - 1);
          const slide = content.model.slides[safeIdx]!;
          const ratio = content.model.cx > 0 && content.model.cy > 0 ? content.model.cx / content.model.cy : 16 / 9;
          return (
            <div className="pfp-pdf">
              <div className="pfp-subbar">
                <button type="button" className="pt-pill pt-pill--sm" disabled={safeIdx <= 0} onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}>
                  上一页
                </button>
                <span className="pfp-meta">
                  第 {safeIdx + 1} / {content.model.slides.length} 页
                  {content.model.unsupported > 0 ? ` (共 ${content.model.unsupported} 处复杂元素以占位框表示)` : ""}
                </span>
                <button type="button" className="pt-pill pt-pill--sm" disabled={safeIdx >= content.model.slides.length - 1} onClick={() => setSlideIdx((i) => Math.min(content.model.slides.length - 1, i + 1))}>
                  下一页
                </button>
              </div>
              <div className="pfp-pdf-stage">
                <div
                  className="pfp-slide"
                  style={{
                    aspectRatio: String(ratio),
                    background: "#ffffff",
                  }}
                >
                  {slide.shapes.map((sh, i) => (
                    <PptxSlideShape key={i} shape={sh} cx={content.model.cx} cy={content.model.cy} />
                  ))}
                </div>
              </div>
            </div>
          );
        })()}
        {content.kind === "zip" && <ZipViewer bytes={content.bytes} />}
        {content.kind === "markdown" &&
          (mdRaw ? (
            <pre className="pfp-code">{content.text}</pre>
          ) : (
            <div className="pfp-md" dangerouslySetInnerHTML={{ __html: content.html }} />
          ))}
        {content.kind === "text" && (
          <div className="pfp-code-wrap">
            <pre className="pfp-code pfp-code--lined">
              {lines.map((ln, i) => (
                <div key={i} className="pfp-code-line">
                  <span className="pfp-ln">{i + 1}</span>
                  <span className="pfp-lt">{ln || " "}</span>
                </div>
              ))}
            </pre>
          </div>
        )}
        {content.kind === "binary" && (
          <div className="pfp-state">
            <div>该格式暂不支持直接内联预览（{content.mime}, {fmtBytes(content.size)}）</div>
            <a className="pt-btn" href={dlHref} download={name} style={{ textDecoration: "none" }}>
              下载到本地打开
            </a>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return body;
  return (
    <div className={leaving ? "pfp-layer is-leaving" : "pfp-layer"} role="dialog" aria-modal={leaving ? undefined : true}
      aria-label={name} inert={leaving || undefined} aria-hidden={leaving || undefined}>
      <button type="button" className="pfp-backdrop" aria-label="关闭预览" onClick={onClose} />
      {body}
    </div>
  );
}
