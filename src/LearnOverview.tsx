import { ui } from "@pilotthu/gui";
import type { EntityRef } from "@pilotthu/brain";
import { LEARN_SECTIONS } from "./domains.ts";
import { dayLabel, sortHomeworks, type PilotData } from "./pilotData.ts";

export function LearnOverview({ data, onOpen }: { data: PilotData; onOpen: (ref: EntityRef) => void }) {
  const pending = sortHomeworks(data.homeworks.filter(hw => !hw.submitted && hw.hoursLeft >= 0));
  const notices = data.courses.flatMap(course =>
    (course.noticeItems ?? []).map(item => ({ ...item, course: course.ref.label })),
  ).sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  const files = data.courses.flatMap(course =>
    course.fileItems.map(item => ({ ...item, course: course.ref.label })),
  ).sort((a, b) => (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0));
  const unread = data.courses.reduce((sum, course) => sum + course.notices, 0);
  const newFiles = data.courses.reduce((sum, course) => sum + (course.unreadFiles ?? 0), 0);
  const loadingNotices = data.source === "real" && data.courses.some(course => !course.noticesLoaded && !course.noticesError);
  const cards = [
    { ref: LEARN_SECTIONS[1]!, status: `${pending.length} 待交`,
      items: pending.slice(0, 2).map(hw => ({ ref: hw.ref, title: hw.ref.label, hint: `${hw.course.label} / ${dayLabel(hw.deadline)} 截止` })) },
    { ref: LEARN_SECTIONS[2]!, status: loadingNotices ? "正在读取通知" : `${unread} 未读`,
      items: notices.slice(0, 2).map(item => ({ ref: item.ref, title: item.title, hint: [item.course, item.meta].filter(Boolean).join(" / ") })) },
    { ref: LEARN_SECTIONS[3]!, status: `${newFiles} 新文件`,
      items: files.slice(0, 2).map(item => ({ ref: item.ref, title: item.title, hint: [item.course, item.meta].filter(Boolean).join(" / ") })) },
  ];
  return (
    <div className="pilot-learn-overview">
      {cards.map(card => (
        <section key={card.ref.id} className="pilot-learn-card">
          <button type="button" className="pilot-learn-card-head" onClick={() => onOpen(card.ref)}>
            <strong>{ui(card.ref.label)}</strong>
            <span>{card.status} <span aria-hidden="true">›</span></span>
          </button>
          {card.items.map(item => (
            <button key={item.ref?.id ?? item.title} type="button" className="pilot-learn-card-row"
              disabled={!item.ref} onClick={() => { if (item.ref) onOpen(item.ref); }}>
              <span>{item.title}</span>
              <small>{item.hint}</small>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
