import { normalizeThubookPath, parseThubookToc, THUBOOK_BASE } from "./lib/thubookToc.ts";

const HOME = THUBOOK_BASE + "/thubook/";
const MAX_BYTES = 2_000_000;
const CACHE_MS = 3_600_000;
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const words = (text: string) => [...segmenter.segment(text.normalize("NFKC").toLowerCase())]
  .filter(({ segment, isWordLike }) => isWordLike && segment.length > 1).map(({ segment }) => segment);
const stopWords = new Set(words("请问 查询 我想 知道 是什么 什么 意思 怎么 时候 几点 下班 开门 关门 打烊 开放 营业 时间 介绍 哪儿 哪里 哪个 可以 如何 清华 校园 大学 the what when where does mean close open hours please tell about"));
function searchTerms(query: string) {
  const queryContent = query.replace(/什么(?:意思|梗)|是啥(?:意思)?|请问|下班|几点|怎么|时候|在哪里|营业时间/gi, " ");
  const names = queryContent.match(/(?<!\p{Script=Han})\p{Script=Han}{2,4}(?!\p{Script=Han})/gu) ?? [];
  return [...new Set([...names, ...words(queryContent)].filter(word => !stopWords.has(word)))].slice(0, 12);
}

export type ThubookExcerpt = { title: string; path: string; anchor: string; excerpt: string };
type Section = Omit<ThubookExcerpt, "excerpt"> & { body: string; label: string };

export function thubookDefinition(question: string, sources: ThubookExcerpt[]) {
  const terms = searchTerms(question);
  if (terms.length !== 1) return undefined;
  const term = terms[0]!;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const definition = new RegExp("(?:^|[\\s。；])" + escaped + "[：:]\\s*([^。！?？；\\n]{1,70})[。！?？；]", "i");
  for (const source of sources) {
    const match = definition.exec(source.excerpt);
    if (match?.[1]) return { answer: term + " · " + match[1].trim(), sources: [source] };
  }
  return undefined;
}

export function thubookLocation(raw: string) {
  const path = normalizeThubookPath(raw);
  if (!path || /(?:^|\/)\.{1,2}(?:\/|$)|\\/.test(path)) return null;
  let anchor = "";
  try { anchor = decodeURIComponent(new URL(raw, HOME).hash.slice(1)); } catch { /* Page remains accessible. */ }
  return { path, anchor };
}

export function thubookHref(path: string, anchor = "") {
  const url = new URL(path.split("/").map(encodeURIComponent).join("/"), HOME);
  if (anchor) url.hash = encodeURIComponent(anchor);
  return url.href;
}

async function publicText(url: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal });
  if (!response.ok || !response.body) throw new Error("THUBOOK_UNAVAILABLE");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("THUBOOK_RESPONSE_TOO_LARGE");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// VuePress search embeds quoted literals. Read only those strings as data.
const chunks = /path:("(?:\\[\s\S]|[^"\\])*"),pathLocale:"\/",extraFields:\[((?:"(?:\\[\s\S]|[^"\\])*",?)*)\]/g;
const literal = (raw: string): string => JSON.parse(raw.replace(/\\(?:x([a-f\d]{2})|[\s\S])|[\u0000-\u001f]/gi,
  (part, hex: string | undefined) => hex ? "\\u00" + hex
    : part.length === 1 ? "\\u" + part.charCodeAt(0).toString(16).padStart(4, "0") : part));

export function parseThubookIndex(asset: string, titles = new Map<string, string>()): Section[] {
  const sections: Section[] = [];
  for (const match of asset.matchAll(chunks)) {
    try {
      const path = thubookLocation("/thubook" + literal(match[1]!))?.path;
      if (!path) continue;
      const fields = Array.from(match[2]!.matchAll(/"(?:\\[\s\S]|[^"\\])*"/g), field => literal(field[0]));
      const title = titles.get(path) ?? fields[0]?.split("\u001f", 1)[0] ?? "THUBook";
      fields.forEach((field, index) => {
        const delimiter = field.indexOf("\u001f");
        if (delimiter < 1) return;
        const anchor = index === 0 ? "" : field.slice(0, delimiter);
        const body = field.slice(delimiter + 1).replace(/\s+/g, " ").trim();
        const label = body.match(/^#+\s+(\S+)/)?.[1] ?? anchor;
        if (body) sections.push({ title, path, anchor, body, label });
      });
    } catch { /* An unsupported record does not invalidate the other pages. */ }
  }
  return sections;
}

let homeRequest: Promise<string> | undefined;
let homeCache: { at: number; html: string } | undefined;
let indexRequest: Promise<Section[]> | undefined;
let indexCache: { at: number; sections: Section[] } | undefined;

export function thubookHome() {
  if (homeCache && Date.now() - homeCache.at < CACHE_MS) return Promise.resolve(homeCache.html);
  homeRequest ??= publicText(HOME, AbortSignal.timeout(7000)).then(html => {
    homeCache = { at: Date.now(), html };
    return html;
  }).finally(() => { homeRequest = undefined; });
  return homeRequest;
}

export function readThubookPage(path: string, signal: AbortSignal) {
  return path === "/thubook/" ? thubookHome() : publicText(thubookHref(path), signal);
}

export async function loadThubookIndex() {
  if (indexCache && Date.now() - indexCache.at < CACHE_MS) return indexCache.sections;
  indexRequest ??= thubookHome().then(async home => {
    const asset = home.match(/\/thubook\/assets\/app-[a-z0-9-]+\.js(?=["'])/i)?.[0];
    if (!asset) throw new Error("THUBOOK_INDEX_UNAVAILABLE");
    const { pages, groups } = parseThubookToc(home);
    const titles = new Map([...pages, ...groups.flatMap(group => group.items)].map(({ path, label }) => [path, label]));
    const sections = parseThubookIndex(await publicText(THUBOOK_BASE + asset, AbortSignal.timeout(7000)), titles);
    if (!sections.length) throw new Error("THUBOOK_INDEX_EMPTY");
    indexCache = { at: Date.now(), sections };
    return sections;
  }).catch(error => {
    if (indexCache) return indexCache.sections;
    throw error;
  }).finally(() => { indexRequest = undefined; });
  return indexRequest;
}

export function rankThubook(sections: Section[], query: string): ThubookExcerpt[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const weights = terms.map(term => 1 + Math.log1p(sections.length / (1 + sections.filter(item =>
    item.body.toLowerCase().includes(term)).length)));
  const hits = sections.flatMap(section => {
    const title = (section.title + " " + section.label + " " + section.anchor).toLowerCase();
    const body = section.body.toLowerCase();
    let score = 0;
    let position = 0;
    let strongest = 0;
    terms.forEach((term, i) => {
      const offset = body.indexOf(term);
      if (offset === -1 && !title.includes(term)) return;
      const exactDefinition = body.includes(term + "：") || body.includes(term + ":");
      const weight = weights[i]! * (title.includes(term) ? 3 : exactDefinition ? 4 : 1);
      score += weight;
      if (offset >= 0 && weight > strongest) {
        position = exactDefinition ? Math.max(body.indexOf(term + "："), body.indexOf(term + ":")) : offset;
        strongest = weight;
      }
    });
    if (!score) return [];
    const start = Math.max(0, position - 115);
    return [{ title: section.title, path: section.path, anchor: section.anchor,
      excerpt: (start ? "…" : "") + section.body.slice(start, start + 520), score,
      named: terms.some(term => section.label.toLowerCase().includes(term) || section.anchor.toLowerCase().includes(term)) }];
  }).sort((a, b) => b.score - a.score || b.excerpt.length - a.excerpt.length);
  const namedHours = /(?:几点|时候|关门|开门|打烊|下班|开放|营业|\bhours?\b|\bclose\b)/i.test(query)
    ? hits.filter(hit => hit.named && /\d{1,2}:\d{2}/.test(hit.excerpt)) : [];
  const ranked = namedHours.length >= 2 ? namedHours : hits;
  const counts = new Map<string, number>();
  return ranked.filter(hit => {
    const count = counts.get(hit.path) ?? 0;
    counts.set(hit.path, count + 1);
    return count < 2;
  }).slice(0, 6).map(({ score: _score, named: _named, ...excerpt }) => excerpt);
}
