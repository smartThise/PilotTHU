import type { LlmJevEngine } from "@pilotthu/brain";
import { ui, useUiLocale } from "@pilotthu/gui";
import { useEffect, useState } from "react";
import { lookupThubookKnowledge, type KnowledgeResult } from "./ifgoKnowledgeLookup.ts";
import type { ThubookExcerpt } from "./thubookSearch.ts";

const sourceTitle = (source: ThubookExcerpt) => source.title.replace(/^[^\p{L}\p{N}]+/u, "") || source.title;

export function IfgoKnowledge({ question, model, onRead, settleMs = 180, optional = false }: {
  question: string; model: LlmJevEngine | null; onRead: (source: ThubookExcerpt) => void; settleMs?: number; optional?: boolean;
}) {
  const locale = useUiLocale();
  const [result, setResult] = useState<KnowledgeResult>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (value: KnowledgeResult) => { if (!signal.aborted) setResult(value); };
    const timer = window.setTimeout(() => {
      void lookupThubookKnowledge(question, { model, locale, signal }).then(finish, () => undefined);
    }, settleMs);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [question, model, locale, settleMs, revision]);

  if (optional && (!result || !result.sources.length)) return null;
  return <KnowledgeCard result={result} onRead={onRead} onRetry={() => {
    setResult(undefined);
    setRevision(value => value + 1);
  }} />;
}

export function KnowledgeCard({ result, onRead, onRetry }: {
  result?: KnowledgeResult; onRead: (source: ThubookExcerpt) => void; onRetry?: () => void;
}) {
  return <section className="ifgo-action pilot-knowledge" aria-live="polite" aria-busy={!result}>
    <p className="pilot-knowledge-source-label">THUBook</p>
    {result?.answer ? <>
      <h2>{result.answer}</h2>
      {result.detail && <p className="pilot-knowledge-detail">{result.detail}</p>}
    </> : <p className="pilot-knowledge-detail">{ui(!result ? "正在查手册…" : result.unavailable
        ? "暂时无法读取手册" : "手册里暂未找到相关资料")}</p>}
    {result && result.sources.length > 0 && <ul className="pilot-knowledge-sources" aria-label={ui("来源")}>
      {result.sources.map(source => <li key={source.path + "#" + source.anchor}>
        <button type="button" onClick={() => onRead(source)}>{sourceTitle(source)}
          {source.anchor && <small>{source.anchor.replace(/^_/, "").replace(/-/g, " ")}</small>}
          <span aria-hidden="true">↗</span></button>
      </li>)}
    </ul>}
    {result?.unavailable && onRetry && <button type="button" className="pilot-tool" onClick={onRetry}>{ui("重试")}</button>}
  </section>;
}
