import type { EntityRef } from "@pilotthu/brain";
import { DeadlineTime, formatCampusLocation, ui, useUiLocale, type DeadlineLabel } from "@pilotthu/gui";
import { scheduleEventRef, type CampusEvent } from "./campusAgenda.ts";
import { cleanCopy, type DomainEntry } from "./domains.ts";
import type { PilotData } from "./pilotData.ts";
import { IfgoFog } from "./screens.tsx";

interface CampusNews {
  xxid?: string;
  name?: string;
  source?: string;
  date?: string;
}

interface Message {
  id: string;
  title: string;
  detail?: string;
  deadline?: DeadlineLabel;
  ref: EntityRef;
}

export const EXAM_SCHEDULE: EntityRef = { kind: "hub", id: "exams", label: "考试安排" };
export const CAMPUS_NEWS: EntityRef = { kind: "hub", id: "news", label: "校园新闻与公告" };

export function CampusMessages({ data, deadlines, exams, examsLoading, news, newsLoading, leaving, onOpen, onClose }: {
  data: PilotData;
  deadlines: ReadonlyMap<string, DeadlineLabel>;
  exams: CampusEvent[];
  examsLoading: boolean;
  news?: DomainEntry;
  newsLoading: boolean;
  leaving?: boolean;
  onOpen: (ref: EntityRef) => void;
  onClose: () => void;
}) {
  const locale = useUiLocale();
  const courseNames = new Map(data.courses.map(course => [course.ref.id, locale === "en-US" ? course.englishName ?? course.ref.label : course.ref.label]));
  const articles = (news?.data ?? {}) as { latest?: CampusNews[]; sub?: CampusNews[] };
  const seen = new Set<string>();
  const newsMessages = [...(articles.latest ?? []), ...(articles.sub ?? [])].flatMap(article => {
    const title = cleanCopy(article?.name?.trim() || "");
    if (!title) return [];
    const detail = [article.source, article.date].filter(Boolean).join(" · ");
    const id = article.xxid || `${title}:${detail}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const ref: EntityRef = article.xxid ? { kind: "news", id: String(article.xxid), label: title } : CAMPUS_NEWS;
    return [{ id, title, detail, ref }];
  });
  const homeworkMessages = data.homeworks.flatMap(homework => {
    const deadline = deadlines.get(`homework:${homework.ref.id}`);
    if (!deadline) return [];
    return [{ id: homework.ref.id, title: homework.ref.label, detail: courseNames.get(homework.course.id) ?? homework.course.label, deadline, ref: homework.ref }];
  }).sort((a, b) => Number(a.deadline.overdue) - Number(b.deadline.overdue) ||
    (a.deadline.overdue ? -1 : 1) * a.deadline.dateTime.localeCompare(b.deadline.dateTime));
  const examMessages = exams.map(exam => ({
    id: exam.id,
    title: (locale === "en-US" && exam.ref ? courseNames.get(exam.ref.id) : undefined) ?? exam.title,
    detail: [exam.date, exam.time, formatCampusLocation(exam.location)].filter(Boolean).join(" · "),
    ref: scheduleEventRef(exam),
  }));
  const sections: Array<{ title: string; rows: Message[]; empty: string; loading?: boolean }> = [
    { title: "DDL", rows: homeworkMessages, empty: "暂无待交作业" },
    { title: ui("考试"), rows: examMessages, loading: examsLoading, empty: "暂无考试安排" },
    { title: ui("新闻"), rows: newsMessages, loading: newsLoading, empty: "暂无校园新闻" },
  ];

  return <IfgoFog label={ui("消息")} heading={ui("消息")} leaving={leaving} onClose={onClose}>
    <div className="pilot-messages-feed">
      {sections.map(({ title, rows, empty, loading }) => <section key={title} aria-label={title} aria-busy={loading || undefined}>
        <h3>{title}</h3>
        {rows.length ? rows.map(row => <button key={row.id} type="button" className="pilot-ifgo-line" onClick={() => onOpen(row.ref)}>
          <span>{row.title}</span>
          {(row.detail || row.deadline) && <span className="pilot-ifgo-context">
            {row.detail && <span className="pilot-ifgo-path">{row.detail}</span>}
            {row.deadline && <DeadlineTime deadline={row.deadline} />}
          </span>}
        </button>) : <p className="pilot-messages-empty">{ui(loading ? "正在读取…" : empty)}</p>}
      </section>)}
    </div>
  </IfgoFog>;
}
