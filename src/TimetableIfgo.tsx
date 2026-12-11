import type { EntityRef } from "@pilotthu/brain";
import { calendarRef, examsForCourse, scheduleEventRef, traceRef, type CampusEvent } from "./campusAgenda.ts";
import { courseLearnSummary } from "./learnSummary.ts";
import type { PilotData } from "./pilotData.ts";
import { IfgoFog } from "./screens.tsx";
import { DeadlineTime, formatCampusLocation, ui, useUiLocale, type DeadlineLabel } from "@pilotthu/gui";
import { traceEstimate } from "./traceView.tsx";

export type CourseTab = "homework" | "files" | "notices";

interface Shortcut {
  label: string;
  hint: string;
  deadline?: DeadlineLabel;
  count?: number;
  dot?: boolean;
  ref?: EntityRef;
  tab?: CourseTab;
}

const EVENT_TYPE = { course: "课程", exam: "考试", agenda: "个人日程", homework: "作业", deadline: "校历事项" };

export function TimetableIfgo({ event, data, deadlines, exams, leaving, onNavigate, onClose }: {
  event: CampusEvent;
  data: PilotData;
  deadlines: ReadonlyMap<string, DeadlineLabel>;
  exams: CampusEvent[];
  leaving?: boolean;
  onNavigate: (ref: EntityRef, tab?: CourseTab) => void;
  onClose: () => void;
}) {
  const locale = useUiLocale();
  const course = event.ref?.kind === "course" ? data.courses.find(c => c.ref.id === event.ref?.id) : undefined;
  const title = (locale === "en-US" ? course?.englishName : undefined) ?? course?.ref.label ?? event.title;
  const summary = course ? courseLearnSummary(course, data.homeworks) : null;
  const eventDeadline = event.ref?.kind === "homework" ? deadlines.get(`homework:${event.ref.id}`) : undefined;
  const nextDeadline = summary?.next ? deadlines.get(`homework:${summary.next.ref.id}`) : undefined;
  const showCourseShortcuts = event.kind === "course" || (event.kind === "exam" && !!course);
  const courseExams = showCourseShortcuts ? examsForCourse({ ...event, kind: "course", title: course?.ref.label ?? event.title,
    courseNumber: event.courseNumber ?? course?.courseNumber }, exams) : [];
  const rows: Shortcut[] = [{
    label: "寻迹", hint: traceEstimate(event.location), dot: Boolean(event.location), ref: event.location ? traceRef(event) : undefined,
  }];

  if (showCourseShortcuts) {
    rows.push(
      { label: "作业", deadline: nextDeadline, hint: course?.homeworkError ? "" : summary?.due ? ui("{count} 项待交", { count: summary.due }) : ui(course ? "暂无待交" : "未关联网络学堂"), count: summary?.due, ref: course?.ref, tab: "homework" },
      { label: "文件", hint: course?.filesError ? "" : summary?.files ? ui("{count} 个新文件", { count: summary.files }) : course ? ui("共 {count} 个文件", { count: course.files }) : ui("未关联网络学堂"), count: summary?.files, ref: course?.ref, tab: "files" },
      { label: "通知", hint: course?.noticesError ? "" : summary?.notices ? ui("{count} 条未读通知", { count: summary.notices }) : ui(course ? "暂无未读" : "未关联网络学堂"), count: summary?.notices, ref: course?.ref, tab: "notices" },
    );
  }
  if (event.kind === "exam") rows.push({ label: "考试安排", hint: ui("查看所有考试"), ref: { kind: "hub", id: "exams", label: "考试安排" } });
  if (event.kind !== "course" && event.date) rows.push({ label: "日历", hint: ui("查看 {date} 日程", { date: event.date }), ref: calendarRef(event.date) });

  return (
    <IfgoFog label={ui("{title} 快捷操作", { title })} leaving={leaving} onClose={onClose}>
      <div className="pilot-event-head">
        <div className="pilot-ifgo-path">{ui(EVENT_TYPE[event.kind])}{!eventDeadline && event.date && ` / ${event.date}`}</div>
        {course ? (
          <button type="button" className="pilot-event-title" onClick={() => onNavigate(course.ref)}>{title}</button>
        ) : <h2 className="pilot-event-title">{title}</h2>}
        {eventDeadline ? <DeadlineTime deadline={eventDeadline} /> :
          (event.time || event.location) && <div className="pilot-event-meta">{[ui(event.time), formatCampusLocation(event.location)].filter(Boolean).join("  /  ")}</div>}
        {event.personal?.note && <p className="pilot-event-note">{event.personal.note}</p>}
      </div>
      {courseExams.length > 0 && <section className="pilot-course-exams" aria-label={ui("考试时间")}>
        <h3>{ui("考试时间")}</h3>
        {courseExams.map(exam => <button key={exam.id} type="button" aria-current={event.id === exam.id || undefined} onClick={() => onNavigate(scheduleEventRef(exam))}>
          <span className="pilot-course-exam-time">{[exam.date, exam.time].filter(Boolean).join("  ")}</span>
          {exam.location && <span className="pilot-event-hint">{formatCampusLocation(exam.location)}</span>}
        </button>)}
      </section>}
      {rows.map(({ label, count, dot, hint, deadline, ref, tab }) => (
        <button key={label} type="button" className="pilot-event-shortcut" disabled={!ref}
          onClick={() => { if (ref) onNavigate(ref, tab); }}>
          <span className="pilot-event-shortcut-label">
            {ui(label)}
            {(Boolean(count) || dot) && <span className="pilot-event-badge" aria-label={count ? ui("{count} 项提醒", { count }) : undefined}>
              {count ? (count > 99 ? "99+" : count) : ""}
            </span>}
          </span>
          {deadline ? <DeadlineTime deadline={deadline} /> : <span className="pilot-event-hint">{hint}</span>}
        </button>
      ))}
    </IfgoFog>
  );
}
