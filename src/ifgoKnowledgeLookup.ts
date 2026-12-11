import type { LlmJevEngine } from "@pilotthu/brain";
import { reportPilotError } from "./diagnostics.ts";
import { loadThubookIndex, rankThubook, thubookDefinition, type ThubookExcerpt } from "./thubookSearch.ts";

export type PublishedHours = {
  date: string;
  venue: string;
  opensAt: string;
  firstClosesAt: string;
  closesAt: string;
};

export type KnowledgeResult = {
  sources: ThubookExcerpt[];
  answer?: string;
  detail?: string;
  unavailable?: boolean;
  hours?: PublishedHours;
};

const clockPattern = "(上午|下午|中午|晚上?|早上?)?\\s*([01]?\\d|2[0-3]):([0-5]\\d)";
const interval = new RegExp("^" + clockPattern + "\\s*[-–—~至到]\\s*" + clockPattern + "$", "u");
function clock(part: string | undefined, hour: string, minute: string) {
  const h = Number(hour);
  return String(h + (h < 12 && /下午|晚/.test(part ?? "") ? 12 : 0)).padStart(2, "0") + ":" + minute;
}

/** Derive timestamps from the cited text. The model selects the relevant spans. */
export function verifyPublishedHours(value: unknown, date: string, evidence: ThubookExcerpt[]) {
  if (!value || typeof value !== "object") return undefined;
  const { venue, source, opening, closing } = value as Record<string, unknown>;
  const index = typeof source === "string" && /^\d{1,2}$/.test(source) ? Number(source) : source;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= evidence.length) return undefined;
  if (typeof venue !== "string" || !venue.trim() || typeof opening !== "string" || typeof closing !== "string") return undefined;
  const cited = evidence[index]!;
  const heading = cited.excerpt.match(/^#+\s+([^\n]{1,65})/)?.[1]?.split(/\s(?:位置|地点|介绍|营业|开放|\w+_\d+)/u)[0] ?? "";
  if (![cited.title, cited.anchor, heading].some(label => label.includes(venue.trim()))) return undefined;
  const open = opening.trim();
  const close = closing.trim();
  if (!cited.excerpt.includes(open) || !cited.excerpt.includes(close)) return undefined;
  const first = interval.exec(open);
  const last = interval.exec(close);
  if (!first || !last) return undefined;
  const opensAt = clock(first[1], first[2]!, first[3]!);
  const firstClosesAt = clock(first[4], first[5]!, first[6]!);
  const lastOpensAt = clock(last[1], last[2]!, last[3]!);
  const closesAt = clock(last[4], last[5]!, last[6]!);
  if (opensAt >= firstClosesAt || lastOpensAt >= closesAt || opensAt > lastOpensAt || firstClosesAt > closesAt) return undefined;
  return { hours: { date, venue: venue.trim(), opensAt, firstClosesAt, closesAt }, source: cited };
}

export type KnowledgeLookup = (question: string, hoursOn: string | undefined, signal: AbortSignal) => Promise<KnowledgeResult>;

export async function lookupThubookKnowledge(question: string, {
  model, locale, signal, hoursOn,
}: {
  model: LlmJevEngine | null; locale: string; signal: AbortSignal; hoursOn?: string;
}): Promise<KnowledgeResult> {
  let sources: ThubookExcerpt[];
  let sections: Awaited<ReturnType<typeof loadThubookIndex>>;
  try {
    sections = await loadThubookIndex();
    signal.throwIfAborted();
    sources = rankThubook(sections, question);
  } catch {
    signal.throwIfAborted();
    reportPilotError("ifgo.knowledge", "THUBOOK_UNAVAILABLE");
    return { sources: [], unavailable: true };
  }
  const exact = thubookDefinition(question, sources);
  const fallback = exact ?? { sources: [] };
  if (!model) return fallback;
  const summarize = () => model.answerCampusKnowledge(question, sources, locale, signal, hoursOn);
  try {
    let answer = sources.length ? await summarize() : undefined;
    if (!answer) {
      signal.throwIfAborted();
      const terms = await model.campusKnowledgeTerms(question, signal);
      const additional = terms.flatMap(term => rankThubook(sections, term).slice(0, 3));
      const next = [...new Map([...additional, ...sources].map(source =>
        [JSON.stringify([source.path, source.anchor]), source])).values()].slice(0, 7);
      if (next.some(source => !sources.some(item => item.path === source.path && item.anchor === source.anchor))) {
        sources = next;
        answer = await summarize();
      }
    }
    signal.throwIfAborted();
    if (!answer) return fallback;
    const verified = hoursOn ? verifyPublishedHours(answer.hours, hoursOn, sources) : undefined;
    const references = answer.sources.map(index => sources[index]!);
    if (verified && !references.includes(verified.source)) references.push(verified.source);
    return { answer: answer.answer, detail: answer.detail, sources: references, hours: verified?.hours };
  } catch {
    signal.throwIfAborted();
    reportPilotError("ifgo.knowledge", "MODEL_KNOWLEDGE_UNAVAILABLE");
    return fallback;
  }
}
