import { formatCampusDateTime, ui, useUiLocale } from "@pilotthu/gui";
import DOMPurify from "dompurify";
import { useEffect, useRef, useState } from "react";
import { reportPilotError, requestPilotJson } from "./diagnostics.ts";

const ATTACHMENT_LIMIT = 30 * 1024 * 1024;
const EDITOR_TAGS = ["p", "br", "div", "b", "strong", "i", "em", "u", "s", "ol", "ul", "li", "blockquote", "sub", "sup"];

function cleanEditor(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: EDITOR_TAGS, ALLOWED_ATTR: [] });
}

function readDraft(key: string) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

function writeDraft(key: string, html: string | null) {
  try {
    if (html !== null) sessionStorage.setItem(key, html);
    else sessionStorage.removeItem(key);
  } catch { /* Editing still works with storage disabled. */ }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("LOCAL_FILE_READ_FAILED"));
    reader.readAsDataURL(file);
  });
}

function useFileDrop(onFile: (file: File) => void, enabled: boolean) {
  const [hot, setHot] = useState(false);
  const card = useRef<HTMLElement>(null);
  const latest = useRef(onFile);
  useEffect(() => { latest.current = onFile; });

  useEffect(() => {
    const element = card.current;
    if (!element || !enabled) {
      setHot(false);
      return;
    }
    let depth = 0;
    const carriesFile = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    const reset = () => {
      depth = 0;
      setHot(false);
    };
    const enter = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth += 1;
      setHot(true);
    };
    const over = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const leave = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setHot(false);
    };
    const drop = (event: DragEvent) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const file = event.dataTransfer?.files[0];
      reset();
      if (file) latest.current(file);
    };
    element.addEventListener("dragenter", enter, true);
    element.addEventListener("dragover", over, true);
    element.addEventListener("dragleave", leave, true);
    element.addEventListener("drop", drop, true);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      element.removeEventListener("dragenter", enter, true);
      element.removeEventListener("dragover", over, true);
      element.removeEventListener("dragleave", leave, true);
      element.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, [enabled]);

  return { card, hot };
}

export function HomeworkSubmitBox({
  homeworkId, account, title, initialContent = "", submitted = false, submittedAttachment,
  submitTime, submitAt, deadlineAt, isReal, onSubmitted, onToast,
}: {
  homeworkId: string;
  account: string;
  title: string;
  initialContent?: string;
  submitted?: boolean;
  submittedAttachment?: string;
  submitTime?: string;
  submitAt?: number;
  deadlineAt?: number;
  isReal: boolean;
  onSubmitted: () => void;
  onToast: (message: string) => void;
}) {
  useUiLocale();
  const submittedAt = submitAt != null ? formatCampusDateTime(submitAt) : submitTime;
  const draftKey = `pilotthu.homework.draft.${account}.${homeworkId}`;
  const [file, setFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState("");
  const [confirming, setConfirming] = useState<"submit" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [requiresAttachment, setRequiresAttachment] = useState(false);
  const [receipt, setReceipt] = useState<"submitted" | "removed" | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  const submitting = useRef(false);
  const closed = deadlineAt !== undefined && deadlineAt <= Date.now();

  useEffect(() => {
    if (!editor.current || editing.current) return;
    const saved = readDraft(draftKey);
    editing.current = saved !== null;
    editor.current.innerHTML = cleanEditor(saved ?? initialContent);
    setHasText(Boolean(editor.current.textContent?.trim()));
  }, [draftKey, initialContent]);

  const syncDraft = () => {
    if (!editor.current) return;
    editing.current = true;
    setHasText(Boolean(editor.current.textContent?.trim()));
    writeDraft(draftKey, cleanEditor(editor.current.innerHTML));
  };
  const clearFile = () => {
    setFile(null);
    setFileName("");
    if (fileInput.current) fileInput.current.value = "";
  };
  const acceptFile = (next: File | null) => {
    setFile(next);
    setFileName("");
  };
  const { card, hot } = useFileDrop(acceptFile, isReal && !closed && !busy && !confirming);
  const uploadName = file ? fileName.trim() ? `${fileName.trim()}${/\.[^.]+$/.exec(file.name)?.[0] ?? ""}` : file.name : "";
  const validSubmission = Boolean((hasText || file) && (file || !requiresAttachment) && (!file || file.size <= ATTACHMENT_LIMIT));

  const doSubmit = async () => {
    if (submitting.current || !confirming || closed || (deadlineAt !== undefined && deadlineAt <= Date.now())) return;
    if (!isReal) { setConfirming(null); return; }
    const remove = confirming === "remove";
    if (!remove && !validSubmission) return;
    submitting.current = true;
    setBusy(true);
    try {
      const attachment = !remove && file ? { name: uploadName, mime: file.type || "application/octet-stream", base64: await readFileAsBase64(file) } : undefined;
      const payload = await requestPilotJson<{ ok?: boolean; code?: string }>("/__pilot/learn/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ homeworkId, content: remove ? "" : cleanEditor(editor.current?.innerHTML ?? ""),
          ...(attachment ? { file: attachment } : {}), remove, confirm: true }),
      });
      if (!payload.ok) {
        if (payload.code === "HOMEWORK_ATTACHMENT_REQUIRED" && !remove) setRequiresAttachment(true);
        setConfirming(null);
        return;
      }
      if (!remove) {
        clearFile();
        writeDraft(draftKey, null);
        editing.current = false;
      }
      setRequiresAttachment(false);
      setReceipt(remove ? "removed" : "submitted");
      setConfirming(null);
      onToast(ui(remove ? "已撤回作业附件" : "作业已提交"));
      onSubmitted();
    } catch {
      reportPilotError("learn.submit", "HOMEWORK_SUBMIT_FAILED");
      setConfirming(null);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return <section ref={card} className={`pt-card pv-hw-submit${hot ? " pv-hw-drop" : ""}`} aria-label={ui("提交作业")}>
    <div className="pv-panel-head">
      <h3>{submitted ? ui("重新提交作业") : ui("提交作业")}</h3>
      <span className="pv-muted">{title}</span>
    </div>
    {(receipt || submittedAt || submittedAttachment) && <div className="pilot-homework-receipt" role="status">
      {receipt === "submitted" ? ui("已收到网络学堂提交确认") : receipt === "removed" ? ui("已收到附件撤回确认") : submittedAt ? ui("已交于 {time}", { time: submittedAt }) : ui("已提交")}
      {submittedAttachment && receipt !== "removed" && <small>{ui("已提交附件：")}{submittedAttachment}</small>}
    </div>}
    {closed ? <div className="pv-muted">{ui("已过截止时间")}</div> : isReal ? <>
      <div className="pilot-homework-editor">
        <div className="pv-row" role="toolbar" aria-label={ui("正文格式")}>
          {([["bold", ui("加粗")], ["italic", ui("斜体")], ["insertUnorderedList", ui("项目列表")]] as const).map(([command, label]) =>
            <button type="button" key={command} className="pilot-tool" disabled={busy || !!confirming} onMouseDown={event => event.preventDefault()} onClick={() => {
              editor.current?.focus();
              document.execCommand(command);
              syncDraft();
            }}>{label}</button>)}
        </div>
        <div ref={editor} className="pv-textarea pilot-homework-body" role="textbox" aria-label={ui("作答正文")} aria-multiline="true"
          contentEditable={!busy && !confirming} suppressContentEditableWarning data-placeholder={ui("填写作答正文或说明")}
          onInput={syncDraft} onPaste={event => {
            event.preventDefault();
            const text = event.clipboardData.getData("text/plain");
            document.execCommand("insertText", false, text);
            syncDraft();
          }} />
      </div>
      <div className="pv-row">
        <label className="pilot-tool">{ui("选择附件")}
          <input ref={fileInput} type="file" hidden disabled={busy || !!confirming}
            onChange={event => acceptFile(event.target.files?.[0] ?? null)} />
        </label>
        {file && <><span className="pv-muted">{file.name}</span>
          <button type="button" className="pilot-tool" disabled={busy || !!confirming} onClick={clearFile}>{ui("移除待上传附件")}</button></>}
        <span className="pv-muted">{requiresAttachment ? ui("此作业要求附件 · 上限 30 MB") : ui("单附件 · 上限 30 MB")}</span>
      </div>
      {hot && <p className="pv-hw-drop-hint">{ui("松开即可添加附件")}</p>}
      {file && <label className="pilot-field">{ui("上传文件名（保留原扩展名）")}
        <input className="pv-input" disabled={busy || !!confirming} value={fileName} placeholder={file.name} onChange={event => setFileName(event.target.value)} />
      </label>}
      {!confirming ? <div className="pv-row">
        <button type="button" className="pt-btn" disabled={!validSubmission || busy} onClick={() => { setReceipt(null); setConfirming("submit"); }}>
          {submitted ? ui("准备重新提交") : ui("准备提交")}
        </button>
        {submittedAttachment && receipt !== "removed" && <button type="button" className="pilot-tool" onClick={() => setConfirming("remove")}>{ui("撤回已提交附件")}</button>}
      </div> : <div className="pv-confirm">
        <p>{confirming === "remove" ? ui("撤回「{file}」？", { file: submittedAttachment ?? "" }) :
          file ? ui("提交「{title}」和附件「{file}」？", { title, file: uploadName }) : ui("提交「{title}」的正文？", { title })}</p>
        <div className="pv-row">
          <button type="button" className="pt-btn" disabled={busy} onClick={() => void doSubmit()}>
            {busy ? ui("正在处理…") : confirming === "remove" ? ui("确认撤回附件") : ui("确认提交到网络学堂")}
          </button>
          <button type="button" className="pt-btn pt-btn--quiet" disabled={busy} onClick={() => setConfirming(null)}>{ui("取消")}</button>
        </div>
      </div>}
    </> : <p className="pv-muted">{ui("登录网络学堂后可提交作业。")}</p>}
  </section>;
}
