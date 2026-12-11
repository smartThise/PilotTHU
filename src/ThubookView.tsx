import { ui } from "@pilotthu/gui";
import DOMPurify from "dompurify";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseThubookToc, type ThubookPageLink, type ThubookToc } from "./lib/thubookToc.ts";
import { isTauriRuntime, openCampusExternal } from "./runtimeBridge.ts";
import { readThubookPage, thubookHome, thubookHref, thubookLocation } from "./thubookSearch.ts";
import "./thubook.css";

const HOME = "/thubook/";

function extractMain(html: string, path: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const main = doc.querySelector("main, .theme-default-content, .theme-hope-content");
  if (!main) throw new Error("THUBOOK_ARTICLE_UNAVAILABLE");
  main.querySelectorAll("nav, header, footer, svg, .table-of-contents").forEach(node => node.remove());
  for (const element of main.querySelectorAll("a[href], img[src]")) {
    const attribute = element.tagName === "A" ? "href" : "src";
    const raw = element.getAttribute(attribute);
    if (!raw) continue;
    try {
      const url = new URL(raw, thubookHref(path));
      if (url.protocol !== "https:" || url.username || url.password) element.removeAttribute(attribute);
      else element.setAttribute(attribute, url.href);
    } catch { element.removeAttribute(attribute); }
    if (element.tagName === "IMG") {
      element.setAttribute("loading", "lazy");
      element.setAttribute("referrerpolicy", "no-referrer");
    }
  }
  return DOMPurify.sanitize(main.innerHTML, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "iframe", "object", "embed", "link", "meta", "base", "form", "input", "button", "select", "textarea"],
    FORBID_ATTR: ["style", "srcset", "color", "bgcolor", "target"],
    ALLOW_DATA_ATTR: false,
  });
}

export function PilotThubook({ initialPath = HOME, initialAnchor = "" }: { initialPath?: string; initialAnchor?: string }) {
  const [{ path, anchor }, setLocation] = useState(() => thubookLocation(thubookHref(initialPath, initialAnchor)) ?? { path: HOME, anchor: "" });
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [toc, setToc] = useState<ThubookToc>();
  const [article, setArticle] = useState<{ path: string; html?: string }>();
  const articleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    void thubookHome().then(html => { if (alive) setToc(parseThubookToc(html)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    void readThubookPage(path, signal).then(html => {
      if (!controller.signal.aborted) setArticle({ path, html: extractMain(html, path) });
    }).catch(() => { if (!controller.signal.aborted) setArticle({ path }); });
    return () => controller.abort();
  }, [path, revision]);
  useEffect(() => {
    if (article?.path !== path || !article.html) return;
    const body = articleRef.current;
    if (!body) return;
    const scroller = body.closest<HTMLElement>(".pilot-canvas");
    if (anchor) {
      [...body.querySelectorAll("[id]")].find(node => node.id === anchor)?.scrollIntoView({ block: "start" });
    } else if (scroller) {
      scroller.scrollTop = 0;
    }
  }, [article, path, anchor]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = (item: ThubookPageLink) => !term || (item.label + " " + item.path).toLowerCase().includes(term);
    return {
      pages: toc?.pages.filter(matches) ?? [],
      groups: toc?.groups.map(group => ({
        ...group, items: group.label.toLowerCase().includes(term) ? group.items : group.items.filter(matches),
      })).filter(group => group.items.length) ?? [],
    };
  }, [toc, query]);
  const entry = (item: ThubookPageLink) =>
    <button key={item.path} type="button" aria-current={item.path === path ? "page" : undefined}
      onClick={() => setLocation({ path: item.path, anchor: "" })}>{item.label}</button>;
  const loaded = article?.path === path;

  return <div className="pilot-thubook">
    <nav className="pilot-thubook-toc" aria-label={ui("手册目录")}>
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={ui("搜索手册目录")} aria-label={ui("搜索手册目录")} />
      {visible.pages.map(entry)}
      {visible.groups.map(group => <div key={group.label} className="pilot-thubook-group"><h3>{group.label}</h3>{group.items.map(entry)}</div>)}
      {toc && !visible.pages.length && !visible.groups.length && <p>{ui("没有匹配项")}</p>}
    </nav>
    <div className="pilot-thubook-article">
      {!loaded ? <p role="status">{ui("正在读取手册…")}</p> : !article.html ?
        <p role="status">{ui("暂时无法读取手册")} <button type="button" className="pilot-tool" onClick={() => {
          setArticle(undefined);
          setRevision(value => value + 1);
        }}>{ui("重试")}</button></p> : null}
      <div ref={articleRef} className="pilot-thubook-body" onClick={event => {
        const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
        if (!link) return;
        const location = thubookLocation(link.href);
        if (location) {
          event.preventDefault();
          setLocation(location);
        } else if (isTauriRuntime()) {
          event.preventDefault();
          void openCampusExternal(link.href).catch(() => undefined);
        } else {
          link.target = "_blank";
          link.rel = "noopener noreferrer";
        }
      }} dangerouslySetInnerHTML={{ __html: loaded ? article.html ?? "" : "" }} />
    </div>
  </div>;
}
