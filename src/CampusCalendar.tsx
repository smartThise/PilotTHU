import { formatCampusLocation, ui, useUiLocale } from "@pilotthu/gui";
import { useMemo, useState, type FormEvent } from "react";
import type { EntityRef } from "@pilotthu/brain";
import { buildCampusAgenda, campusDate, campusWeek, scheduleEventRef, shiftCampusDate, traceRef, type CampusAgendaData, type PersonalEvent } from "./campusAgenda.ts";
import { callBridgeResult } from "./realData.ts";
import type { PilotData } from "./pilotData.ts";

const labels = { course: "上课", exam: "考试", agenda: "个人日程", homework: "作业截止", deadline: "校历" } as const;

function emptyEvent(date: string): PersonalEvent {
  return { uid: "", title: "", date, start: "09:00", end: "10:00", location: "", note: "", allDay: false };
}

export function CampusCalendar({ data, sources, loading, date, onNavigate, onRefresh, onSelectDate }: {
  data: PilotData;
  sources: CampusAgendaData;
  loading: boolean;
  date?: string;
  onNavigate: (ref: EntityRef) => void;
  onRefresh: () => void;
  onSelectDate: (date: string) => void;
}) {
  const locale = useUiLocale();
  const today = campusDate();
  const day = date ?? today;
  const [editing, setEditing] = useState<PersonalEvent | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const monday = campusWeek(day);
  const week = Array.from({ length: 7 }, (_, i) => shiftCampusDate(monday, i));
  const events = useMemo(() => buildCampusAgenda(data, sources, today), [data, sources, today]);
  const forDay = events.filter(event => event.date === day);
  const canEdit = data.source === "real" && data.sessionOk;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !canEdit || saving) return;
    const title = editing.title.trim();
    if (!title) { setNotice("请输入日程名称"); return; }
    if (!editing.allDay && (!editing.start || !editing.end || editing.end <= editing.start)) {
      setNotice("结束时间需要晚于开始时间");
      return;
    }
    if (!window.confirm(`${editing.uid ? "保存修改" : "新增日程"}「${title}」？`)) return;
    setSaving(true);
    const { uid, date, allDay, location, note } = editing;
    const start = allDay ? "00:00" : editing.start;
    const end = allDay ? "00:00" : editing.end;
    const options = { allDay: Boolean(allDay), location, note };
    const result = uid
      ? await callBridgeResult("cal.edit", [uid, { title, date, start, end, ...options }], true)
      : await callBridgeResult("cal.add", [title, date, start, end, options], true);
    setSaving(false);
    setNotice(result.ok ? "日程已保存" : "");
    if (result.ok) { setEditing(null); onSelectDate(date); onRefresh(); }
  }

  async function remove() {
    if (!editing?.uid || !canEdit || saving || !window.confirm(`删除日程「${editing.title}」？`)) return;
    setSaving(true);
    const result = await callBridgeResult("cal.remove", [editing.uid], true);
    setSaving(false);
    setNotice(result.ok ? "日程已删除" : "");
    if (result.ok) { setEditing(null); onRefresh(); }
  }

  return (
    <section className="pv-shell pilot-campus-calendar">
      <header className="pv-toolbar">
        <div><h1 className="pv-title">{ui("日历")}</h1><p className="pv-sub">{ui("课程、考试、作业截止与个人日程")}</p></div>
        <div className="pv-row">
          {canEdit && <button className="pilot-tool" type="button" onClick={onRefresh}>{ui("刷新")}</button>}
          <button className="pilot-tool" type="button" onClick={() => onNavigate(data.schedule.ref)}>{ui("课表")}</button>
          <button className="pilot-tool" type="button" onClick={() => onNavigate({ kind: "hub", id: "trace", label: "寻迹", meta: { date: day } })}>{ui("当天寻迹")}</button>
          {canEdit && <button className="pt-btn" type="button" onClick={() => { setNotice(""); setEditing(emptyEvent(day)); }}>{ui("新建日程")}</button>}
        </div>
      </header>
      <div className="pv-toolbar">
        <div className="pv-row">
          <button className="pilot-tool" type="button" onClick={() => onSelectDate(shiftCampusDate(day, -7))}>{ui("上一周")}</button>
          <button className="pilot-tool" type="button" onClick={() => onSelectDate(today)}>{ui("今天")}</button>
          <button className="pilot-tool" type="button" onClick={() => onSelectDate(shiftCampusDate(day, 7))}>{ui("下一周")}</button>
        </div>
        <input className="pv-input pilot-calendar-date" type="date" aria-label={ui("日历日期")} value={day} onChange={e => { if (e.target.value) onSelectDate(e.target.value); }} />
      </div>
      <div className="pilot-calendar-week" aria-label={ui("本周日期")}>
        {week.map((d, i) => (
          <button className="pilot-calendar-day" key={d} type="button" aria-pressed={d === day} onClick={() => onSelectDate(d)}>
            <span>{ui("周")}{"一二三四五六日"[i]}</span><strong>{Number(d.slice(-2))}</strong>
            <small>{events.filter(event => event.date === d).length || " "}</small>
          </button>
        ))}
      </div>
      {loading && <p className="pv-note" role="status">{ui("正在读取校园日程…")}</p>}
      {editing && <form className="pv-panel pilot-calendar-form" onSubmit={save}>
        <h2>{editing.uid ? ui("编辑日程") : ui("新建日程")}</h2>
        <label>{ui("名称")}<input className="pv-input" required value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} /></label>
        <div className="pv-row">
          <label>{ui("日期")}<input className="pv-input" type="date" required value={editing.date} onChange={e => setEditing({ ...editing, date: e.target.value })} /></label>
          <label><input type="checkbox" checked={editing.allDay} onChange={e => setEditing({ ...editing, allDay: e.target.checked, ...(editing.start === "all-day" ? { start: "09:00", end: "10:00" } : {}) })} /> {ui("全天")}</label>
        </div>
        {!editing.allDay && <div className="pv-row">
          <label>{ui("开始")}<input className="pv-input" type="time" required value={editing.start} onChange={e => setEditing({ ...editing, start: e.target.value })} /></label>
          <label>{ui("结束")}<input className="pv-input" type="time" required value={editing.end} onChange={e => setEditing({ ...editing, end: e.target.value })} /></label>
        </div>}
        <label>{ui("地点")}<input className="pv-input" value={editing.location ?? ""} onChange={e => setEditing({ ...editing, location: e.target.value })} /></label>
        <label>{ui("备注")}<textarea className="pv-input" rows={2} value={editing.note ?? ""} onChange={e => setEditing({ ...editing, note: e.target.value })} /></label>
        <div className="pv-row">
          <button className="pt-btn" disabled={saving} type="submit">{ui("保存")}</button>
          <button className="pilot-tool" disabled={saving} type="button" onClick={() => setEditing(null)}>{ui("取消")}</button>
          {editing.uid && <button className="pilot-tool" disabled={saving} type="button" onClick={() => void remove()}>{ui("删除")}</button>}
        </div>
      </form>}
      {notice && <p className="pv-note" role="status">{notice}</p>}
      <section aria-label={ui("{date} 日程", { date: day })} className="pv-list">
        {forDay.length === 0 && !loading && <p className="pv-empty">{ui("这一天没有已载入的日程。")}</p>}
        {forDay.map(event => {
          const link = event.kind === "course" || event.kind === "exam" ? scheduleEventRef(event) : undefined;
          const detail = link ?? event.ref;
          const courseName = event.homeworkCourse && (locale === "en-US"
            ? data.courses.find(course => course.ref.id === event.homeworkCourse?.id)?.englishName || event.homeworkCourse.label
            : event.homeworkCourse.label);
          const title = (locale === "en-US" && link && event.ref?.kind === "course"
            ? data.courses.find(course => course.ref.id === event.ref?.id)?.englishName : undefined) ?? event.title;
          return <article key={event.id} className="pv-item pv-item--row">
            <div className="pv-item-main">
              {detail ? <button className="pv-item-title pilot-calendar-course" type="button" onClick={() => onNavigate(detail)}>{title}</button> :
                <div className="pv-item-title">{title}</div>}
              <div className="pv-item-sub">{[ui(labels[event.kind]), ui(event.time), courseName, formatCampusLocation(event.location), event.personal?.source === "cloud" && ui("清华日历")].filter(Boolean).join(" / ")}</div>
            </div>
            <div className="pv-item-ops">
              {detail && <button type="button" className="pilot-tool" onClick={() => onNavigate(detail)}>{ui("详情")}</button>}
              {event.location && <button type="button" className="pilot-tool" onClick={() => onNavigate(traceRef(event))}>{ui("寻迹")}</button>}
              {event.personal?.uid && canEdit && <button type="button" className="pilot-tool" onClick={() => { setNotice(""); setEditing(event.personal!); }}>{ui("编辑")}</button>}
            </div>
          </article>;
        })}
      </section>
    </section>
  );
}
