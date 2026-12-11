import { ui, useUiLocale } from "@pilotthu/gui";
import { useMemo, type ReactNode } from "react";
import { formatSelectionClock, selectionOverlap, type SelectionMeeting } from "./lib/selectionTime.ts";
import { formatSelectionWeeks } from "./selectionLabels.ts";

export interface SelectionWeekItem {
  id: string;
  title: string;
  subtitle?: string;
  status?: string;
  kind: "selected" | "queue" | "stage" | "occupied";
  tone?: "green" | "amber" | "red" | "violet" | "blue";
  meetings: SelectionMeeting[];
}
interface WeekBlock { item: SelectionWeekItem; meeting: SelectionMeeting; column: number; columns: number; conflict: boolean }

export function SelectionWeek({ items, onJump, renderActions, weekdaysOnly = false }: {
  items: SelectionWeekItem[];
  weekdaysOnly?: boolean;
  onJump: (id: string) => void;
  renderActions?: (id: string) => ReactNode;
}) {
  const locale = useUiLocale();
  const days = locale === "en-US" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const dayCount = weekdaysOnly ? 5 : 7;
  const calendar = useMemo(() => {
    const all = items.flatMap(item => {
      const cells = new Map<string, SelectionMeeting>();
      for (const meeting of item.meetings) {
        if (meeting.day > dayCount) continue;
        const key = `${meeting.day}:${meeting.start}:${meeting.end}`;
        const old = cells.get(key);
        cells.set(key, old ? { ...old, weeks: old.weeks | meeting.weeks,
          label: [...new Set([old.label, meeting.label].filter(Boolean))].join(" · ") } : meeting);
      }
      return [...cells.values()].map(meeting => ({ item, meeting }));
    });
    const start = Math.min(480, ...all.map(entry => Math.floor(entry.meeting.start / 60) * 60));
    const end = Math.max(1320, ...all.map(entry => Math.ceil(entry.meeting.end / 60) * 60));
    const columns: WeekBlock[][] = Array.from({ length: dayCount }, (_, index) => {
      const day = all.filter(entry => entry.meeting.day === index + 1)
        .sort((a, b) => a.meeting.start - b.meeting.start || b.meeting.end - a.meeting.end);
      const result: WeekBlock[] = [];
      let group: WeekBlock[] = [], until = 0;
      const flush = () => {
        const total = Math.max(1, ...group.map(block => block.column + 1));
        result.push(...group.map(block => ({ ...block, columns: total })));
        group = [];
      };
      for (const entry of day) {
        if (entry.meeting.start >= until) { flush(); until = 0; }
        const overlapping = group.filter(b => b.meeting.end > entry.meeting.start);
        const conflict = overlapping.some(b => b.item.id !== entry.item.id && selectionOverlap(b.meeting, entry.meeting));
        for (const b of overlapping) {
          if (b.item.id !== entry.item.id && selectionOverlap(b.meeting, entry.meeting)) b.conflict = true;
        }
        let column = 0;
        while (overlapping.some(block => block.column === column)) column++;
        group.push({ ...entry, column, columns: 1, conflict });
        until = Math.max(until, entry.meeting.end);
      }
      flush();
      return result;
    });
    const conflicts = new Set(columns.flat().filter(block => block.conflict).map(block => block.item.id)).size;
    return { columns, start, end, conflicts };
  }, [items, dayCount]);
  const hours = Array.from({ length: (calendar.end - calendar.start) / 60 + 1 }, (_, index) => calendar.start + index * 60);
  const y = (minute: number) => `${100 * (minute - calendar.start) / (calendar.end - calendar.start)}%`;
  const unscheduled = items.filter(item => !item.meetings.length);
  return (
    <>
      <div className="xk-calendar-status" data-conflict={calendar.conflicts > 0}>
        {calendar.conflicts ? ui("{count} 项时间冲突", { count: calendar.conflicts }) : ui("无时间冲突")}
      </div>
      <div className="xk-timeline-scroll" tabIndex={0} role="region" aria-label={ui("课表时间轴")}>
        <div className="xk-timeline" data-weekdays-only={weekdaysOnly}>
          <div className="xk-timeline-head"><span /><div>{days.slice(0, dayCount).map(day => <span key={day}>{day}</span>)}</div></div>
          <div className="xk-timeline-body" style={{ height: (calendar.end - calendar.start) * 0.62 }}>
            {hours.map(hour => <div key={hour} className="xk-timeline-hour" style={{ top: y(hour) }}><span>{formatSelectionClock(hour)}</span></div>)}
            <div className="xk-timeline-columns">
              {calendar.columns.map((blocks, day) => <div key={day} className="xk-timeline-day">
                {blocks.map(({ item, meeting, column, columns, conflict }, index) => {
                  const time = `${formatSelectionClock(meeting.start)}–${formatSelectionClock(meeting.end)}`;
                  const weeks = formatSelectionWeeks(meeting.label);
                  const label = [item.title, days[day], time, item.status, item.subtitle, weeks].filter(Boolean).join(locale === "en-US" ? ", " : "，");
                  const compact = (meeting.end - meeting.start) * 0.62 < 45;
                  const body = <><strong>{item.title}</strong>{item.status && <span className="xk-timeline-result">{item.status}</span>}
                    {!compact && <span>{item.subtitle || time}</span>}{!compact && weeks && <small>{weeks}</small>}</>;
                  const style = { top: y(meeting.start), height: `max(26px, calc(${100 * (meeting.end - meeting.start) / (calendar.end - calendar.start)}% - 3px))`,
                    left: `calc(${column * 100 / columns}% + 2px)`, width: `calc(${100 / columns}% - 4px)` };
                  return <div className="xk-timeline-block" key={index} data-kind={item.kind} data-conflict={conflict}
                    data-compact={compact} data-tone={item.tone} style={style} title={label}>
                    {item.kind === "occupied" ? body : <>
                      <button type="button" className="xk-timeline-course" aria-label={label} onClick={() => onJump(item.id)}>{body}</button>
                      {!compact && <div className="xk-timeline-actions">{renderActions?.(item.id)}</div>}
                    </>}
                  </div>;
                })}
              </div>)}
            </div>
          </div>
        </div>
      </div>
      {unscheduled.length > 0 && <div className="xk-unscheduled">
        <span>{ui("时间待定")}</span> {unscheduled.map(item => <span className="xk-official-volunteer" key={item.id}>
          <button type="button" className="pilot-tool" onClick={() => onJump(item.id)}>
            {[item.title, item.status].filter(Boolean).join(" · ")}
          </button>
          {renderActions?.(item.id)}
        </span>)}
      </div>}
    </>
  );
}
