import { formatCampusLocation, formatSemesterLabel, ui, useUiLocale } from "../i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { PointerText } from "../PointerText.tsx";
import { asRef, bool, cx, list, num, str, strList } from "../util.ts";
import { automaticTimeWindow, minuteLabel, timedSlots, timelineLanes, timelineMinute, type TimeWindow } from "./weekTimeline.ts";
import { installWeekSwipe } from "./weekSwipe.ts";
import type { AtomProps } from "./types.ts";

// Course names retain their palette index. The solid fills keep white text legible.
const COURSE_COLORS = ["#5e6dcd", "#3573cf", "#1d826f", "#ab6044", "#9c58bb", "#287bab", "#926f20", "#3c8158", "#b9527c", "#7660e0"] as const;
const CAMPUS_CLOCK = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const HOURS_KEY = "pilotthu.timetable.hours";
const MINUTES = Array.from({ length: 97 }, (_, index) => index * 15);
const DAY_MS = 86_400_000;

interface WeekSlot {
  day?: unknown;
  title?: unknown;
  englishTitle?: unknown;
  location?: unknown;
  time?: unknown;
  alertCount?: unknown;
  alertLabel?: unknown;
  allDay?: unknown;
  deadline?: unknown;
  deadlineTone?: unknown;
  color?: unknown;
  ref?: unknown;
}
interface Semester {
  id: string;
  label: string;
  firstDay: string;
  weekCount: number;
}

function shiftedDate(date: string, days: number): string {
  const ms = Date.parse(date) + days * DAY_MS;
  return Number.isFinite(ms) ? new Date(ms).toISOString().split("T")[0]! : "";
}

function courseColor(name: string): string {
  let hash = 0;
  for (let index = 0; index < name.length; index++) hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  return COURSE_COLORS[hash % COURSE_COLORS.length] ?? COURSE_COLORS[0];
}

function readWindow(): TimeWindow | null {
  try {
    const saved = JSON.parse(localStorage.getItem(HOURS_KEY) ?? "null") as TimeWindow | null;
    if (saved && MINUTES.includes(saved.from) && MINUTES.includes(saved.to) && saved.to > saved.from) return saved;
  } catch { /* Local preferences can be unavailable. */ }
  return null;
}

function WeekEntry({ slot, host, style, compact = false, overlap = false, instant = false, allDay = false }: {
  slot: WeekSlot;
  host: AtomProps["host"];
  style?: CSSProperties;
  compact?: boolean;
  overlap?: boolean;
  instant?: boolean;
  allDay?: boolean;
}) {
  const ref = asRef(slot.ref);
  const locale = useUiLocale();
  const title = (locale === "en-US" ? str(slot.englishTitle) : "") || str(slot.title) || ui("未命名日程");
  const place = formatCampusLocation(str(slot.location));
  const time = allDay ? ui(str(slot.time)) : str(slot.time);
  const deadline = bool(slot.deadline);
  const tone = str(slot.deadlineTone);
  const deadlineColor = tone === "red" ? "#ac293b" : tone === "yellow" ? "#91601d" : "#606976";
  const count = num(slot.alertCount);
  const label = [deadline && ui("作业截止"), title, time, place, str(slot.alertLabel)].filter(Boolean).join(locale === "en-US" ? ", " : "，");
  const [starts, ends] = time.split(/\s*[-–—]\s*/, 2);
  const className = cx("pt-week-slot", ref && "pt-week-slot--link", compact && "pt-week-slot--compact",
    overlap && "pt-week-slot--overlap", instant && "pt-week-slot--instant", deadline && "pt-week-slot--deadline");
  const colors = { ...style, "--pt-course-color": deadline ? deadlineColor : str(slot.color) || courseColor(title) } as CSSProperties;
  const content = (
    <>
      <span className="pt-week-slot-content">
        <span className="pt-week-slot-title"><PointerText text={title} host={host} bare={!!ref} /></span>
        {starts && (!allDay || starts !== ui("全天")) && (
          <span className="pt-week-slot-time"><span>{starts}</span>{ends && <><span className="pt-week-time-separator">–</span><span>{ends}</span></>}</span>
        )}
        {place && <span className="pt-week-slot-loc">{place}</span>}
      </span>
      {count > 0 && <span className="pt-week-alert" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </>
  );
  return ref ? (
    <button type="button" className={className} style={colors} aria-label={label} title={label} onClick={() => host.onEntityRef(ref)}>
      {content}
    </button>
  ) : <div className={className} style={colors} title={label}>{content}</div>;
}

export function WeekGrid({ spec, host }: AtomProps) {
  const locale = useUiLocale();
  const weekStart = str(spec.props.weekStart);
  const currentWeek = str(spec.props.currentWeek, weekStart);
  const weekEnd = shiftedDate(weekStart, 6);
  const weekLabel = `${weekStart.slice(5).replace("-", "/")}–${weekEnd.slice(5).replace("-", "/")}`;
  const weekRef = useRef(weekStart);
  weekRef.current = weekStart;
  const hostRef = useRef(host);
  hostRef.current = host;
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const direction = useRef<-1 | 1 | null>(null);
  const [clock, setClock] = useState(() => CAMPUS_CLOCK.format(new Date()));
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolBarRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const toolsId = useId();
  const [semesterChoice, setSemesterChoice] = useState("");
  const [weekNumber, setWeekNumber] = useState(0);
  const [hours, setHours] = useState<TimeWindow | null>(readWindow);

  const navigate = (date: string) => {
    if (!date || date === weekRef.current) return;
    direction.current = date < weekRef.current ? -1 : 1;
    hostRef.current.onAction("weekSwitch", "pill", date);
  };
  useEffect(() => {
    const timer = window.setInterval(() => setClock(CAMPUS_CLOCK.format(new Date())), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!toolsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolBarRef.current?.contains(event.target)) setToolsOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [toolsOpen]);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const grid = gridRef.current;
    if (!scroll || !grid) return;
    return installWeekSwipe(scroll, grid, dir => {
      direction.current = dir;
      hostRef.current.onAction("weekSwitch", "pill", shiftedDate(weekRef.current, dir * 7));
    });
  }, []);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || !direction.current || !grid.animate || grid.closest(".pt-still") || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = grid.animate([{ transform: `translateX(${direction.current * 52}px)`, opacity: 0.55 }, { transform: "translateX(0)", opacity: 1 }], {
      duration: 230, easing: "cubic-bezier(.2,.7,.3,1)",
    });
    return () => animation.cancel();
  }, [weekStart]);

  const applyHours = (next: TimeWindow | null) => {
    setHours(next);
    try { localStorage.setItem(HOURS_KEY, JSON.stringify(next)); } catch { /* Optional preference. */ }
  };
  const days = strList(spec.props.days);
  const dates = strList(spec.props.dates);
  const slots = list<WeekSlot>(spec.props.slots);
  const dayCalendars = list<unknown>(spec.props.dayCalendars);
  const entries = slots.map(slot => {
    const day = num(slot.day, -1);
    return { slot, day, times: bool(slot.allDay) ? [] : timedSlots(day, str(slot.time), slot) };
  }).filter(entry => Number.isInteger(entry.day) && entry.day >= 0 && entry.day < days.length);
  const deadlinesByDay = days.map((_, index) => entries.filter(entry => entry.day === index && bool(entry.slot.deadline)));
  const timeline = entries.flatMap(entry => entry.times);
  const unscheduled = entries.filter(entry => entry.times.length === 0);
  const automatic = automaticTimeWindow(timeline);
  const timeWindow = hours ?? automatic;
  const duration = timeWindow.to - timeWindow.from;
  const position = (minute: number) => `${(minute - timeWindow.from) / duration * 100}%`;
  const hoursOnAxis = [timeWindow.from];
  for (let h = Math.floor(timeWindow.from / 60) * 60 + 60; h < timeWindow.to; h += 60) hoursOnAxis.push(h);
  if (timeWindow.to - hoursOnAxis[hoursOnAxis.length - 1]! < 20 && hoursOnAxis.length > 1) hoursOnAxis.pop();
  hoursOnAxis.push(timeWindow.to);
  const [clockDate = "", timeNow = ""] = clock.split(/\s+/);
  const todayIndex = Math.round((Date.parse(clockDate) - Date.parse(weekStart)) / DAY_MS);
  const now = timelineMinute(timeNow);
  const showClock = now !== null && now >= timeWindow.from && now <= timeWindow.to && todayIndex >= 0 && todayIndex < days.length;

  const semesters = list<Semester>(spec.props.semesters);
  const activeSemester = semesters.find(semester => weekStart >= semester.firstDay && weekStart < shiftedDate(semester.firstDay, semester.weekCount * 7));
  const chosenSemester = semesters.find(semester => semester.id === semesterChoice) ?? activeSemester ?? semesters[0];
  const activeTeachingWeek = activeSemester ? Math.round((Date.parse(weekStart) - Date.parse(activeSemester.firstDay)) / (DAY_MS * 7)) + 1 : 0;
  const weekNumberLabel = activeTeachingWeek ? ui("第 {week} 周", { week: activeTeachingWeek }) : weekLabel;
  const jumpWeek = Math.min(chosenSemester?.weekCount ?? 1, weekNumber || (activeSemester === chosenSemester ? activeTeachingWeek || 1 : 1));
  const toggleTools = () => {
    if (!toolsOpen) {
      setSemesterChoice("");
      setWeekNumber(0);
    }
    setToolsOpen(!toolsOpen);
  };
  const jumpTo = (date: string) => {
    if (!date) return;
    navigate(date);
    setToolsOpen(false);
    toggleRef.current?.focus({ preventScroll: true });
  };
  const calendar = asRef(spec.props.calendar);

  return (
    <section className="pt-week-wrap" aria-label={ui("周课表")} tabIndex={0} onKeyDown={e => {
      if (e.target !== e.currentTarget || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      navigate(shiftedDate(weekStart, e.key === "ArrowLeft" ? -7 : 7));
    }}>
      <div className="pt-week-controls" data-tauri-drag-region ref={toolBarRef} onKeyDown={event => {
        if (!toolsOpen || event.key !== "Escape") return;
        event.stopPropagation();
        setToolsOpen(false);
        toggleRef.current?.focus();
      }}>
        <button type="button" className="pt-seg-btn pt-week-current" onClick={() => { navigate(currentWeek); setToolsOpen(false); }}>{ui("回到本周")}</button>
        <button ref={toggleRef} type="button" className="pt-seg-btn pt-week-tools-toggle" aria-label={`${weekNumberLabel} · ${ui("日历工具")}`}
          title={activeTeachingWeek ? `${ui("教学周")} · ${weekLabel}` : weekLabel} aria-controls={toolsOpen ? toolsId : undefined} aria-expanded={toolsOpen} onClick={toggleTools}>
          <span className="pt-week-number" aria-live="polite">{weekNumberLabel}</span>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
        {toolsOpen && (
          <div id={toolsId} className="pt-week-options" role="group" aria-label={ui("日历工具")}>
            <div className="pt-week-option-row">
              <button type="button" className="pt-seg-btn" aria-label={ui("上一周")} onClick={() => navigate(shiftedDate(weekStart, -7))}>‹</button>
              <span className="pt-week-range">{weekLabel}</span>
              <button type="button" className="pt-seg-btn" aria-label={ui("下一周")} onClick={() => navigate(shiftedDate(weekStart, 7))}>›</button>
            </div>
            {chosenSemester && (
              <div className="pt-week-option-row">
                <select aria-label={ui("学期")} value={chosenSemester.id} onChange={e => { setSemesterChoice(e.target.value); setWeekNumber(1); }}>
                  {semesters.map(semester => <option key={semester.id} value={semester.id}>{formatSemesterLabel(semester.label, semester.id)}</option>)}
                </select>
                <select aria-label={ui("教学周")} value={jumpWeek} onChange={e => setWeekNumber(Number(e.target.value))}>
                  {Array.from({length: chosenSemester.weekCount}, (_, index) => index + 1).map(week => <option key={week} value={week}>{ui("第 {week} 周", { week })}</option>)}
                </select>
                <button type="button" className="pt-seg-btn" onClick={() => jumpTo(shiftedDate(chosenSemester.firstDay, (jumpWeek - 1) * 7))}>{ui("跳转")}</button>
              </div>
            )}
            <label>{ui("按日期选周")} <input type="date" value={weekStart} onChange={e => jumpTo(e.target.value)} /></label>
            <div className="pt-week-option-section" role="group" aria-labelledby={`${toolsId}-hours`}>
              <span id={`${toolsId}-hours`}>{ui("显示时段")}</span>
              <div className="pt-week-option-row">
                <button type="button" className="pt-seg-btn" aria-pressed={!hours} onClick={() => applyHours(null)}>{ui("自动")}</button>
                {[
                  { label: ui("全天"), from: 0, to: 1440 }, { label: ui("白天"), from: 480, to: 1080 }, { label: ui("晚间"), from: 1080, to: 1440 },
                ].map(({label, from, to}) => <button key={label} type="button" className="pt-seg-btn" aria-pressed={hours?.from === from && hours.to === to} onClick={() => applyHours({from, to})}>{ui(label)}</button>)}
              </div>
              <div className="pt-week-option-row">
                <label>{ui("起始")} <select aria-label={ui("显示起始时间")} value={timeWindow.from} onChange={e => applyHours({ from: Number(e.target.value), to: timeWindow.to })}>
                  {MINUTES.filter(minute => minute < timeWindow.to).map(minute => <option key={minute} value={minute}>{minuteLabel(minute)}</option>)}
                </select></label>
                <label>{ui("结束")} <select aria-label={ui("显示结束时间")} value={timeWindow.to} onChange={e => applyHours({ from: timeWindow.from, to: Number(e.target.value) })}>
                  {MINUTES.filter(minute => minute > timeWindow.from).map(minute => <option key={minute} value={minute}>{minuteLabel(minute)}</option>)}
                </select></label>
              </div>
            </div>
            <div className="pt-week-option-section pt-week-option-row" onClick={() => setToolsOpen(false)}>
              {calendar && <button type="button" className="pt-seg-btn" onClick={() => host.onEntityRef(calendar)}>{ui(calendar.label)}</button>}
              {bool(spec.props.failed) && <button type="button" className="pt-seg-btn" onClick={() => host.onAction(spec.id, "retry-domain")}>{ui("刷新本周")}</button>}
              {host.timetableChrome}
            </div>
          </div>
        )}
      </div>
      {host.timetableSettings}
      <div className="pt-week-scroll" ref={scrollRef} aria-busy={bool(spec.props.loading)}>
        <div className="pt-week" ref={gridRef} data-week-start={weekStart} data-has-deadlines={deadlinesByDay.some(day => day.length) || undefined}
          style={{
            "--pt-axis-hours": duration / 60,
            gridTemplateColumns: `var(--pt-week-axis-width) repeat(${Math.max(1, days.length)}, minmax(0, 1fr))`,
            gridTemplateRows: `${unscheduled.length ? "auto auto" : "auto"} minmax(calc(var(--pt-axis-hours) * var(--pt-axis-hour-size)), 1fr)`,
          } as CSSProperties}>
          {days.map((day, index) => {
            const deadlines = deadlinesByDay[index]!;
            const dayCalendar = asRef(dayCalendars[index]);
            const weekday = locale === "en-US" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][index] ?? day : day;
            const header = { className: cx("pt-week-head", index === todayIndex && "pt-week-head--today"), style: { gridColumn: index + 2, gridRow: 1 } };
            const date = <><span>{weekday}</span><span className="pt-week-date">{dates[index]}</span></>;
            if (!dayCalendar || !deadlines.length) return <div key={day} {...header}>{date}</div>;
            const label = ui("{count} 个作业截止", { count: deadlines.length });
            return <button key={day} type="button" {...header} aria-label={`${weekday} ${dates[index]} · ${label}`}
              title={`${label}\n${deadlines.map(({ slot }) => `${str(slot.time)} ${str(slot.title)}`).join("\n")}`}
              onClick={() => host.onEntityRef(dayCalendar)}>
              {date}
              <span className="pt-week-deadline-count" data-urgent={deadlines.some(({ slot }) => str(slot.deadlineTone) === "red")}>{deadlines.length}</span>
            </button>;
          })}
          {unscheduled.length > 0 && (
            <>
              <div className="pt-week-all-day-label" style={{gridColumn: 1, gridRow: 2}}>{ui("全天")}</div>
              {days.map((day, index) => (
                <div className="pt-week-all-day" key={day} style={{gridColumn: index + 2, gridRow: 2}}>
                  {unscheduled.filter(e => e.day === index).map(({slot}, i) => <WeekEntry key={asRef(slot.ref)?.id ?? i} slot={slot} host={host} allDay />)}
                </div>
              ))}
            </>
          )}
          <div className="pt-week-axis" style={{gridColumn: 1, gridRow: unscheduled.length ? 3 : 2}}>
            {hoursOnAxis.map(minute => !showClock || Math.abs(minute - now!) >= 20
              ? <time className="pt-week-axis-time" key={minute} style={{top: position(minute)}}>{minuteLabel(minute)}</time> : null)}
            {showClock && <span className="pt-week-now-label" style={{top: position(now!)}} role="img" aria-label={ui("现在 {time}", { time: timeNow })}>{timeNow}</span>}
          </div>
          <div className="pt-week-ticks" aria-hidden="true" style={{gridColumn: "2 / -1", gridRow: unscheduled.length ? 3 : 2}}>
            {hoursOnAxis.map(minute => <span key={minute} className="pt-week-hour-line" style={{top: position(minute)}} />)}
          </div>
          {days.map((day, index) => (
            <div key={day} className={cx("pt-week-day", index === todayIndex && "pt-week-day--today")}
              style={{gridColumn: index + 2, gridRow: unscheduled.length ? 3 : 2}}>
              {timelineLanes(timeline.filter(event => event.day === index), timeWindow).map(({value, start, end, lane, lanes, instant}, i) => (
                <WeekEntry key={`${asRef(value.ref)?.id ?? i}:${start}`} slot={value} host={host} compact={end - start < 60} overlap={lanes > 1}
                  instant={instant} style={{
                    position: "absolute", top: position(start),
                    ...(bool(value.deadline) && instant && timeWindow.to - start < 20 && { transform: "translateY(-100%)" }),
                    height: instant ? undefined : `${(end - start) / duration * 100}%`,
                    left: `calc(${lane / lanes * 100}% + var(--pt-week-slot-inset, 2px))`,
                    width: `calc(${100 / lanes}% - 2 * var(--pt-week-slot-inset, 2px))`,
                  }} />
              ))}
              {showClock && index === todayIndex && <span className="pt-week-now" style={{top: position(now!)}} aria-hidden="true" />}
            </div>
          ))}
          {!entries.length && !bool(spec.props.failed) && <p className="pt-week-state" role="status">
            {ui(bool(spec.props.loading) ? "正在读取课表…" : "本周暂无日程")}
          </p>}
        </div>
      </div>
    </section>
  );
}
