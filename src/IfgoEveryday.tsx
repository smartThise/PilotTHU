import type { EntityRef, LlmJevEngine } from "@pilotthu/brain";
import { DeadlineTime, formatCampusDateTime, formatCampusLocation, getUiLocale, ui } from "@pilotthu/gui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildCampusAgenda, calendarRef, campusDate, campusWeek, scheduleEventRef, shiftCampusDate, type CampusExam, type PersonalEvent } from "./campusAgenda.ts";
import { AllowCampusWrite, campusCall, CampusLink, Picker, QueryStatus, useCampusQuery } from "./CampusControls.tsx";
import { CARD_PORTAL, CARD_SESSION_HELP } from "./cardRecharge.ts";
import { CLASSROOM_FREE, CLASSROOM_STATUS, classroomDateMatches, classroomLocation, classroomOnFloor, classroomRoomMatches, resolveClassroomBuilding, type ClassroomAvailability, type ClassroomBuilding } from "./classroomAvailability.ts";
import { coursesByTopic, type EverydayIntent, type ReadKind } from "./everydayIntent.ts";
import { ifgoDeadlineLabel } from "./ifgoDeadline.ts";
import { libraryDateLabel } from "./libraryAreas.ts";
import { cardBalanceLabel, scheduleNextLabel, sortHomeworks, type PilotData } from "./pilotData.ts";
import { fetchCourseNotices, mapCourseHomeworkRows, mapScheduleWindow } from "./realData.ts";
import type { CourseNoticeItem, MockCourse, MockHomework } from "./mockData.ts";
import { CAMPUS_PERIODS } from "./scheduleTime.ts";
import { sportSearchTerm } from "./SportsReservations.tsx";
import "./ifgoActions.css";

type ReadIntent = Extract<EverydayIntent, { kind: "read" }>;
type NavigateIntent = Extract<EverydayIntent, { kind: "navigate" }>;
type WriteIntent = Extract<EverydayIntent, { kind: "mail" | "calendar" }>;
type WriteControls = {
  allowed: boolean; onAllow: () => void; onBusy: (value: boolean) => void; onDone: (kind: string) => void;
};
type Move = (ref: EntityRef, tab?: "homework" | "files" | "notices", homework?: MockHomework) => void;

const READ_TITLES: Record<ReadKind, string> = {
  deadlines: "待交作业", schedule: "日程", exams: "考试", balance: "校园卡余额",
  files: "课程文件", notices: "课程通知", inbox: "收件箱", services: "校园服务", classrooms: "空教室查询",
};

function hub(id: string, label: string, meta?: EntityRef["meta"]): EntityRef {
  return { kind: "hub", id, label, ...(meta ? { meta } : {}) };
}

function ResultList({ children }: { children: ReactNode }) {
  return <ul className="ifgo-action-results">{children}</ul>;
}

function Result({ title, meta, onClick }: { title: string; meta?: ReactNode; onClick?: () => void }) {
  return <li>{onClick
    ? <button type="button" onClick={onClick}><strong>{title}</strong>{meta && <small>{meta}</small>}</button>
    : <div><strong>{title}</strong>{meta && <small>{meta}</small>}</div>}</li>;
}

function matchCourses(data: PilotData, text: string) {
  const needle = text.normalize("NFKC").toLowerCase().replace(/\s/g, "");
  return data.courses.filter(course => [course.ref.label, course.englishName, course.courseNumber].some(value => {
    const term = value?.normalize("NFKC").toLowerCase().replace(/\s/g, "");
    return term && term.length >= 2 && needle.includes(term);
  }));
}

function courseTitle(course: MockCourse) {
  return (getUiLocale() === "en-US" && course.englishName) || course.ref.label;
}

function useLearnCourseScope(intent: ReadIntent, data: PilotData, connected: boolean, model: LlmJevEngine | null) {
  const topic = intent.courseTopic;
  const roster = data.courses;
  const named = useMemo(() => topic ? coursesByTopic(roster, topic) : matchCourses(data, intent.query), [data, roster, topic, intent.query]);
  const useModel = Boolean(topic && connected && model && roster.length && !named.length);
  const [resolved, setResolved] = useState<{ topic: string; roster: MockCourse[]; matches: number[] | null }>();
  useEffect(() => {
    if (!useModel || !model || !topic) return;
    const controller = new AbortController();
    void model.coursesForTopic(topic, roster.map(course => ({ name: course.ref.label, englishName: course.englishName })), controller.signal)
      .then(matches => { if (!controller.signal.aborted) setResolved({ topic, roster, matches }); })
      .catch(() => { if (!controller.signal.aborted) setResolved({ topic, roster, matches: null }); });
    return () => controller.abort();
  }, [useModel, model, topic, roster]);
  const scopedByModel = resolved?.roster === roster && resolved.topic === topic ? resolved.matches : undefined;
  return { candidates: scopedByModel ? roster.filter((_, index) => scopedByModel.includes(index)) : named,
    restricted: Boolean(topic || named.length), matching: useModel && scopedByModel === undefined, scopeFailed: scopedByModel === null };
}

function LearnRead({ intent, data, connected, model, open }: { intent: ReadIntent; data: PilotData; connected: boolean; model: LlmJevEngine | null; open: Move }) {
  const { candidates, restricted, matching, scopeFailed } = useLearnCourseScope(intent, data, connected, model);
  const pool = restricted ? candidates : data.courses;
  const course = candidates.length === 1 ? candidates[0] : undefined;
  const courseId = course?.ref.id;
  const notices = intent.view === "notices";
  const [fetched, setFetched] = useState<{ courseId: string; value: CourseNoticeItem[] | null }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!connected || !notices || !courseId || course?.noticesLoaded) return;
    let alive = true;
    void fetchCourseNotices(courseId).then(value => {
      if (alive) setFetched({ courseId, value });
    }).catch(() => { if (alive) setFetched({ courseId, value: null }); });
    return () => { alive = false; };
  }, [connected, notices, courseId, course?.noticesLoaded, revision]);
  const items = pool.flatMap(owner => {
    const content = notices
      ? (owner.ref.id === fetched?.courseId && fetched?.value !== null ? fetched?.value : owner.noticeItems) ?? []
      : owner.fileItems;
    return content.map(item => ({ ...item, owner, sort: "publishTime" in item ? item.publishedAt ?? 0 : "uploadedAt" in item ? item.uploadedAt ?? 0 : 0 }));
  }).sort((a, b) => b.sort - a.sort);
  const destination = course?.ref ?? hub(notices ? "learn_notices" : "learn_files", READ_TITLES[intent.view]);
  const tab = notices ? "notices" : "files";
  const empty = matching || (notices && course && !course.noticesLoaded && fetched?.courseId !== courseId) ? "正在读取…"
    : scopeFailed ? "暂时无法确定课程范围" : restricted && !candidates.length ? "当前学期未找到与「{topic}」匹配的课程" : "该范围暂无内容";
  return <>
    {course && <p className="ifgo-action-note">{courseTitle(course)}</p>}
    {items.length > 0 ? <ResultList>{items.slice(0, 7).map(item => <Result key={item.owner.ref.id + item.id} title={item.title}
      meta={[courseTitle(item.owner), item.meta].filter(Boolean).join(" · ")} onClick={() => open(item.ref ?? item.owner.ref, item.ref ? undefined : tab)} />)}</ResultList>
      : <p className="ifgo-action-note">{ui(empty, { topic: intent.courseTopic ?? "" })}</p>}
    {fetched?.courseId === courseId && fetched?.value === null && <button className="pilot-tool" onClick={() => setRevision(value => value + 1)}>{ui("重试")}</button>}
    {(course || !restricted) && <button type="button" className="pilot-tool ifgo-action-open" onClick={() => open(destination, course ? tab : undefined)}>{ui("查看全部")}</button>}
  </>;
}

function ScheduleRead({ intent, data, connected, open }: { intent: ReadIntent; data: PilotData; connected: boolean; open: Move }) {
  const today = campusDate();
  const day = intent.date || today;
  const endDay = intent.endDate || day;
  const linked = intent.view === "exams";
  const period = intent.period;
  const [retry, setRetry] = useState(0);
  const exams = useCampusQuery<CampusExam[]>("info.exams", connected && linked ? [] : null, retry);
  const schedule = useCampusQuery<unknown>("info.schedule", connected && !linked && !intent.next ? [day, endDay] : null, retry);
  const agenda = useCampusQuery<PersonalEvent[]>("cal.agenda", connected && !linked && !intent.next && !intent.classesOnly ? [day, endDay] : null, retry);
  const events = buildCampusAgenda(data, {
    exams: exams.state === "ready" ? exams.value : undefined,
    schedule: schedule.state === "ready" ? { first: day, last: endDay, slots: mapScheduleWindow(schedule.value, day, endDay) } : undefined,
    agenda: agenda.state === "ready" ? agenda.value : undefined,
  });
  const courses = matchCourses(data, intent.query);
  const items = events.filter(event =>
    (linked ? event.kind === "exam" && (intent.date ? event.date >= day && event.date <= endDay : event.date >= today)
      : event.date >= day && event.date <= endDay && (event.kind === "course" || (!intent.classesOnly && event.kind === "agenda"))) &&
    (period === undefined || (event.periods && event.periods.start <= period && period < event.periods.start + event.periods.span)) &&
    (!courses.length || courses.some(item => item.ref.id === event.ref?.id || item.ref.label === event.title)));
  const status = [exams, schedule, agenda].find(query => query.state === "loading" || query.state === "error");
  return <>
    {intent.next ? <p className="ifgo-action-note">{scheduleNextLabel(data)}</p> : <>
      {(!linked || intent.date) && <p className="ifgo-action-note">{libraryDateLabel(day)}{endDay !== day && ` – ${libraryDateLabel(endDay)}`}</p>}
      {period !== undefined && <p className="ifgo-action-note">{ui("第 {period} 大节", { period })}</p>}
      {status && <QueryStatus query={status} onRetry={() => setRetry(value => value + 1)}
        loading="正在读取…" error="暂时无法读取" />}
      {items.length > 0 && <ResultList>{items.slice(0, 7).map(event => {
        const course = data.courses.find(item => item.ref.id === event.ref?.id);
        return <Result key={event.id} title={course ? courseTitle(course) : event.title}
          meta={[(linked || endDay !== day) && event.date, event.time, formatCampusLocation(event.location)].filter(Boolean).join(" · ")}
          onClick={() => open(event.kind === "agenda" ? calendarRef(event.date) : scheduleEventRef(event))} />;
      })}</ResultList>}
      {!items.length && !status && <p className="ifgo-action-note">{ui(linked ? "该范围暂无考试" :
        period !== undefined ? "这一节没有课" : intent.classesOnly ? "这天没有课" : "这天暂无课程或日程")}</p>}
    </>}
    <button className="pilot-tool ifgo-action-open" onClick={() => open(linked ? hub("exams", "考试安排") : calendarRef(day))}>{ui("查看全部")}</button>
  </>;
}

function DeadlinesRead({ intent, data, connected, model, open }: {
  intent: ReadIntent; data: PilotData; connected: boolean; model: LlmJevEngine | null; open: Move;
}) {
  const topic = intent.courseTopic;
  const roster = data.courses;
  const { candidates, restricted, matching, scopeFailed } = useLearnCourseScope(intent, data, connected, model);
  const [selectedCourse, setSelectedCourse] = useState("");
  const selected = candidates.find(course => course.ref.id === selectedCourse);
  const courses = selected ? [selected] : candidates;
  const requestedCourses = restricted ? candidates : roster;
  const scopedIds = connected && requestedCourses.length ? JSON.stringify(requestedCourses.map(course => course.ref.id)) : "";
  const [live, setLive] = useState<{ scope: string; rows: MockHomework[]; failed: Set<string> }>();
  useEffect(() => {
    if (!scopedIds) return;
    const queryIds = new Set<string>(JSON.parse(scopedIds));
    const selected = roster.filter(course => queryIds.has(course.ref.id));
    const controller = new AbortController();
    void (async () => {
        const rows: MockHomework[] = [];
        const failed = new Set<string>();
        for (let index = 0; index < selected.length && !controller.signal.aborted; index += 4) {
          await Promise.all(selected.slice(index, index + 4).map(async course => {
            try {
              const reply = await campusCall<unknown>("learn.homework", [course.ref.id], { signal: controller.signal });
              if (reply.ok) rows.push(...mapCourseHomeworkRows(course, reply.value));
              else failed.add(course.ref.id);
            } catch { failed.add(course.ref.id); }
          }));
        }
        if (!controller.signal.aborted) setLive({ scope: scopedIds, rows, failed });
    })();
    return () => controller.abort();
  }, [scopedIds, roster]);
  const latest = live?.scope === scopedIds ? live : undefined;
  const reading = Boolean(scopedIds && !latest);
  const unavailable = latest
    ? (selected ? latest.failed.has(selected.ref.id) : latest.failed.size > 0)
    : (selected ? [selected] : requestedCourses).some(course => course.homeworkError);
  const source = latest ? [...latest.rows, ...data.homeworks.filter(item => latest.failed.has(item.course.id))] : data.homeworks;
  const pendingOnly = Boolean(intent.upcoming || intent.nextDays || !restricted);
  const items = sortHomeworks(source.filter(item => (!pendingOnly || !item.submitted) &&
    (!restricted || courses.some(course => course.ref.id === item.course.id)) &&
    (!intent.upcoming || item.hoursLeft >= 0) &&
    (!intent.nextDays || (item.hoursLeft >= 0 && item.hoursLeft <= intent.nextDays * 24)) &&
    (!intent.date || (() => {
      const date = item.deadlineAt ? campusDate(new Date(item.deadlineAt)) : item.deadline.slice(0, 10);
      return date >= intent.date && date <= (intent.endDate || intent.date);
    })())));
  return <>
    {restricted && candidates.length === 1 && <p className="ifgo-action-note">{courseTitle(candidates[0]!)}</p>}
    {candidates.length > 1 && <div className="pt-pills ifgo-course-scope" role="group" aria-label={ui("课程范围")}>
      <button className="pt-pill pt-pill--sm" type="button" aria-pressed={!selected} onClick={() => setSelectedCourse("")}>{ui("全部相关课程")}</button>
      {candidates.map(course => <button className="pt-pill pt-pill--sm" type="button" key={course.ref.id}
        aria-pressed={selected === course} onClick={() => setSelectedCourse(course.ref.id)}>{courseTitle(course)}</button>)}
    </div>}
    {items.length ? <ResultList>{items.slice(0, 7).map(item => {
      const due = ifgoDeadlineLabel(item);
      const course = data.courses.find(itemCourse => itemCourse.ref.id === item.course.id);
      return <Result key={item.ref.id} title={item.ref.label} onClick={() => open(item.ref, undefined, item)}
        meta={<>{course ? courseTitle(course) : item.course.label}{due && <> · <DeadlineTime deadline={due} /></>}</>} />;
    })}</ResultList> : <p className="ifgo-action-note">{ui(matching || reading ? "正在读取课程作业…" :
      !data.sessionOk || unavailable ? "暂时无法读取网络学堂" : scopeFailed ? "暂时无法确定课程范围" :
      topic && !courses.length ? "当前学期未找到与「{topic}」匹配的课程" :
      intent.upcoming ? "该范围暂无即将截止的作业" : pendingOnly ? "该范围没有待交作业" : "这门课没有作业", { topic: topic ?? "" })}</p>}
    {courses.length === 1
      ? <button className="pilot-tool ifgo-action-open" onClick={() => open(courses[0]!.ref, "homework")}>{ui("打开课程")}</button>
      : !restricted && <button className="pilot-tool ifgo-action-open" onClick={() => open(hub("homeworks", "作业"))}>{ui("查看全部")}</button>}
  </>;
}

type MailHead = { uid: number; subject?: string; from?: string; dateMs?: number };
type MailBody = MailHead & { text?: string };
function InboxRead({ intent, connected, open }: { intent: ReadIntent; connected: boolean; open: Move }) {
  const [uid, setUid] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const keyword = intent.keyword ?? "";
  const headers = useCampusQuery<{ mails: MailHead[] }>(keyword ? "mail.search" : "mail.list",
    connected ? ["INBOX", keyword || 8] : null, retry);
  const body = useCampusQuery<MailBody>("mail.read", connected && uid ? ["INBOX", uid] : null, retry);
  const selected = body.state === "ready" ? body.value : undefined;
  return <>
    <QueryStatus query={uid ? body : headers} onRetry={() => setRetry(value => value + 1)} loading="正在读取…" error="暂时无法读取邮箱"
      empty={!uid && headers.state === "ready" && headers.value.mails.length === 0 ? "暂无匹配邮件" : undefined} />
    {uid ? <>
      {selected && <div className="ifgo-mail-body"><strong>{selected.subject || ui("无主题")}</strong>
        <p className="ifgo-action-note">{selected.from}</p><p>{selected.text?.slice(0, 4000)}</p></div>}
      <button className="pilot-tool ifgo-action-open" onClick={() => setUid(null)}>{ui("返回收件箱")}</button>
    </> : headers.state === "ready" ? <ResultList>{headers.value.mails.slice(0, 7).map(item => <Result key={item.uid}
      title={item.subject || ui("无主题")} meta={[item.from, item.dateMs && formatCampusDateTime(item.dateMs)].filter(Boolean).join(" · ")}
      onClick={() => setUid(item.uid)} />)}</ResultList> : null}
    <button className="pilot-tool ifgo-action-open" onClick={() => open(hub("mail", "清华邮箱"))}>{ui("打开邮箱")}</button>
  </>;
}

function ServicesRead({ intent, connected, open }: { intent: ReadIntent; connected: boolean; open: Move }) {
  const [retry, setRetry] = useState(0);
  const results = useCampusQuery<Array<{ id: string; name: string; department?: string; url?: string }>>("services.search",
    connected && intent.keyword ? [intent.keyword, 8] : null, retry);
  return <>
    <QueryStatus query={results} onRetry={() => setRetry(value => value + 1)} loading="正在读取…" error="暂时无法读取办事大厅"
      empty={results.state === "ready" && results.value.length === 0 ? "没有匹配的服务" : undefined} />
    {results.state === "ready" && <ResultList>{results.value.map(item => <li key={item.id}>
      <div><strong>{ui(item.name)}</strong>{item.department && <small>{ui(item.department)}</small>}
        {item.url && <CampusLink url={item.url}>{ui("查看官方详情")} ↗</CampusLink>}</div>
    </li>)}</ResultList>}
    <button className="pilot-tool ifgo-action-open" onClick={() => open(hub("services", "校园服务目录", { service: intent.keyword }))}>{ui("打开校园服务目录")}</button>
  </>;
}

const buildingKey = (building: ClassroomBuilding) => building.searchName || building.name;

function ClassroomWeek({ building, week, monday, start, end, room, period, revision }: {
  building: ClassroomBuilding; week: number; monday: string; start: string; end: string;
  room: string; period?: number; revision: number;
}) {
  const [retry, setRetry] = useState(0);
  const query = useCampusQuery<ClassroomAvailability>("info.classroomState", week >= 1 ? [buildingKey(building), week] : null, revision + retry);
  const dates = Array.from({ length: 7 }, (_, index) => ({ date: shiftCampusDate(monday, index), index }))
    .filter(({ date }) => date >= start && date <= end);
  const dateInResults = ({ date, index }: typeof dates[number]) => query.state === "ready" &&
    classroomDateMatches(query.value.datesOfCurrentWeek?.[index], date);
  const roomRow = query.state === "ready" ? query.value.classroomStates.find(row => classroomRoomMatches(row.name, room)) : undefined;
  const periods = period === undefined ? CAMPUS_PERIODS : CAMPUS_PERIODS.filter(slot => slot.index === period);
  const validDates = dates.some(dateInResults);
  if (week < 1) return <p className="ifgo-action-note">{ui("教务未提供这段日期的教室数据")}</p>;
  if (query.state !== "ready" || !roomRow || !validDates) return <QueryStatus query={query} onRetry={() => setRetry(value => value + 1)}
    loading="正在读取…" error="暂时无法读取" empty={validDates ? "教务未返回该教室" : "教务未提供这段日期的教室数据"} />;
  return <table className="ifgo-classroom-week" aria-label={ui("教室使用情况")}>
    <thead><tr><th scope="col">{ui("日期")}</th>{periods.map(slot => <th scope="col" key={slot.index}>
      {ui("第 {period} 大节", { period: slot.index })}<small>{slot.time}</small>
    </th>)}</tr></thead>
    <tbody>{dates.map(day => <tr key={day.date}>
      <th scope="row">{libraryDateLabel(day.date)}</th>
      {periods.map(slot => {
        const status = dateInResults(day) ? roomRow.status?.[day.index * CAMPUS_PERIODS.length + slot.index - 1] : undefined;
        return <td key={slot.index} className={status === CLASSROOM_FREE ? "is-free" : undefined}>
          {ui((status === undefined ? undefined : CLASSROOM_STATUS[status]) ?? "未提供")}
        </td>;
      })}
    </tr>)}</tbody>
  </table>;
}

function ClassroomCalendarDraft({ date, rooms, title, open, write }: {
  date: string; rooms: Array<{ name: string; openPeriods: number[] }>; title?: string; open: Move; write: WriteControls;
}) {
  const [selected, setSelected] = useState("");
  const candidates = CAMPUS_PERIODS.flatMap(slot => rooms.filter(room => room.openPeriods.includes(slot.index))
    .map(room => {
      const location = classroomLocation(room.name);
      return { value: `${location}:${slot.index}`, label: `${location} · ${slot.time}–${slot.end}`, location, slot };
    })).filter(choice => Date.parse(`${date}T${choice.slot.time}:00+08:00`) > Date.now());
  const choice = candidates.find(item => item.value === selected) ?? candidates[0];
  if (!choice) return <p className="ifgo-action-note">{ui("这一天已没有可添加到日程的空闲时段")}</p>;
  return <>
    <Picker label="空闲时段" value={choice.value} options={candidates} onChange={setSelected} />
    <IfgoWrite key={`${date}:${choice.value}`} intent={{
      kind: "calendar", title: title ?? ui("去 {room}", { room: choice.location }), date,
      start: choice.slot.time, end: choice.slot.end, location: choice.location, allDay: false,
    }} allowed={write.allowed} onBusy={write.onBusy} onDone={write.onDone} open={open} />
    {!write.allowed && <AllowCampusWrite onAllow={write.onAllow} />}
  </>;
}

function ClassroomsRead({ intent, connected, open, write }: { intent: ReadIntent; connected: boolean; open: Move; write: WriteControls }) {
  const [selected, setSelected] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [retry, setRetry] = useState(0);
  const roomCode = intent.room;
  const showWeek = roomCode && !intent.after;
  const today = campusDate();
  const firstDate = intent.date || today;
  const lastDate = intent.endDate || firstDate;
  const date = selectedDate >= firstDate && selectedDate <= lastDate ? selectedDate : firstDate;
  const list = useCampusQuery<ClassroomBuilding[]>("info.classroomList", connected ? [] : null, retry);
  const buildings = list.state === "ready" ? list.value.filter(row => row.name) : [];
  const building = buildings.find(row => buildingKey(row) === selected) ??
    resolveClassroomBuilding(buildings, intent.query, roomCode, intent.building);
  const dateWeek = (monday: string) => (building?.weekNumber ?? 0) + Math.round((Date.parse(monday) - Date.parse(campusWeek(today))) / 604_800_000);
  const week = dateWeek(campusWeek(date));
  const data = useCampusQuery<ClassroomAvailability>("info.classroomState", !showWeek && building && week >= 1 ? [buildingKey(building), week] : null, retry);
  const dayIndex = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  const hasDate = data.state === "ready" && classroomDateMatches(data.value.datesOfCurrentWeek?.[dayIndex], date);
  const rooms = data.state === "ready" && hasDate ? data.value.classroomStates.flatMap(room => {
    if (roomCode && !classroomRoomMatches(room.name, roomCode)) return [];
    if (intent.floor !== undefined && !classroomOnFloor(room.name, intent.floor)) return [];
    const openPeriods = CAMPUS_PERIODS.flatMap<number>(({ index }) =>
      (!intent.period || index === intent.period) && room.status?.[dayIndex * CAMPUS_PERIODS.length + index - 1] === CLASSROOM_FREE ? [index] : []);
    return openPeriods.length ? [{ name: room.name, openPeriods }] : [];
  }) : [];
  const range = firstDate === lastDate ? libraryDateLabel(firstDate) : `${libraryDateLabel(firstDate)} – ${libraryDateLabel(lastDate)}`;
  const mondays = [];
  if (showWeek && building) {
    for (let monday = campusWeek(firstDate); monday <= lastDate; monday = shiftCampusDate(monday, 7)) mondays.push(monday);
  }
  const dayOptions = [];
  if (!showWeek && firstDate !== lastDate) {
    for (let day = firstDate; day <= lastDate; day = shiftCampusDate(day, 1)) dayOptions.push({ value: day, label: libraryDateLabel(day) });
  }
  return <>
    <p className="ifgo-action-note">{[building?.name, intent.floor !== undefined && ui("第 {floor} 层", { floor: intent.floor }), range].filter(Boolean).join(" · ")}</p>
    {list.state === "ready" && ((!roomCode && intent.floor === undefined) || !building) && <Picker label="教学楼" value={building ? buildingKey(building) : ""}
      options={buildings.map(row => ({ value: buildingKey(row), label: row.name }))} onChange={setSelected} />}
    <QueryStatus query={list} onRetry={() => setRetry(value => value + 1)} loading="正在读取…" error="暂时无法读取" />
    {showWeek ? building && mondays.map(monday => <ClassroomWeek key={`${buildingKey(building)}:${monday}`} building={building}
      week={dateWeek(monday)} monday={monday} start={firstDate} end={lastDate} room={roomCode} period={intent.period} revision={retry} />) : <>
      {dayOptions.length > 0 && <Picker label="日期" value={date} options={dayOptions} onChange={setSelectedDate} />}
      <QueryStatus query={data} onRetry={() => setRetry(value => value + 1)} loading="正在读取…" error="暂时无法读取"
        empty={!hasDate ? "教务未提供这段日期的教室数据" : !rooms.length ? "该范围暂无空教室" : undefined} />
      {rooms.length > 0 && intent.after && <ClassroomCalendarDraft date={date} rooms={rooms} title={intent.after.title} open={open} write={write} />}
      {rooms.length > 0 && !intent.after && <ResultList>{(intent.floor === undefined ? rooms.slice(0, 7) : rooms).map(room => <Result key={room.name} title={room.name}
        meta={ui("空闲节次 {periods}", { periods: room.openPeriods.join(" · ") })} />)}</ResultList>}
      {!intent.after && intent.floor === undefined && <button className="pilot-tool ifgo-action-open" onClick={() => open(building && week >= 1
        ? { kind: "classroom", id: `${encodeURIComponent(buildingKey(building))}__${week}`, label: building.name, meta: { date } }
        : hub("classrooms", "空教室查询"))}>{ui("查看全部")}</button>}
    </>}
  </>;
}

function BalanceRead({ data, connected, open }: { data: PilotData; connected: boolean; open: Move }) {
  const [retry, setRetry] = useState(0);
  const query = useCampusQuery<{ balance?: number }>("card.info", connected && data.card.loaded === false ? [] : null, retry);
  const balance = query.state === "ready" && typeof query.value?.balance === "number" ? query.value.balance : null;
  const needsSession = query.state === "error" && query.code === "CARD_SESSION_REQUIRED";
  return <>
    {query.state === "idle" && <p className="ifgo-action-balance">{cardBalanceLabel(data.card)}</p>}
    {balance !== null && <p className="ifgo-action-balance">{ui("余额 {amount} 元", { amount: balance.toFixed(2) })}</p>}
    <QueryStatus query={query} empty={balance === null ? "暂时无法读取余额" : undefined}
      onRetry={() => setRetry(value => value + 1)} loading="正在读取…"
      error={needsSession ? CARD_SESSION_HELP : "暂时无法读取余额"} />
    <div className="ifgo-action-buttons">
      {needsSession && <CampusLink url={CARD_PORTAL} className="pilot-tool">{ui("打开 WebVPN")}</CampusLink>}
      <button className="pilot-tool" onClick={() => open(data.card.ref)}>{ui("打开校园卡")}</button>
    </div>
  </>;
}

function ReadPanel({ intent, data, connected, model, open, write }: {
  intent: ReadIntent; data: PilotData; connected: boolean; model: LlmJevEngine | null; open: Move; write: WriteControls;
}) {
  const props = { intent, data, connected, open };
  return <>
    <h2>{intent.room ?? ui(intent.view === "schedule" && intent.next ? "下节课" : intent.classesOnly ? "课程" : READ_TITLES[intent.view])}</h2>
    {intent.view === "balance" ? <BalanceRead {...props} />
      : intent.view === "deadlines" ? <DeadlinesRead {...props} model={model} />
      : intent.view === "schedule" || intent.view === "exams" ? <ScheduleRead {...props} />
      : intent.view === "files" || intent.view === "notices" ? <LearnRead {...props} model={model} />
      : intent.view === "inbox" ? <InboxRead {...props} />
      : intent.view === "classrooms" ? <ClassroomsRead {...props} write={write} />
      : <ServicesRead {...props} />}
  </>;
}

function NavigatePanel({ intent, open }: { intent: NavigateIntent; open: Move }) {
  const { date, view, query } = intent;
  const sports = sportSearchTerm(query);
  const target = view === "rooms" ? hub("bookings", "预约研讨间", { reservationTab: "rooms", reservationRecords: false, date })
    : view === "spaces" ? hub("bookings", "预约公共空间", { reservationTab: "spaces", reservationRecords: false, date })
    : view === "sports" ? hub("venue", "体育场馆预约", { sport: sports, date })
    : view === "visit" ? hub("visit", "入校预约", { visitDraft: /预约|报备|预订/.test(query), date })
    : view === "cloud" ? hub("cloud_repos", "清华云盘") : hub("xk", "选课工作台");
  return <>
    <h2>{ui(target.label)}</h2>
    {(sports || date) && <p className="ifgo-action-note">{[sports && ui(sports), date && libraryDateLabel(date)].filter(Boolean).join(" · ")}</p>}
    <button className="pr-primary ifgo-action-open" onClick={() => open(target)}>{ui("打开")}</button>
  </>;
}

function IfgoWrite({ intent, allowed, onBusy, onDone, open }: {
  intent: WriteIntent; allowed: boolean; onBusy: (value: boolean) => void; onDone: (kind: string) => void; open: Move;
}) {
  const calendar = intent.kind === "calendar";
  const [fields, setFields] = useState(() => calendar
    ? { title: intent.title, date: intent.date, start: intent.start, end: intent.end, location: intent.location, allDay: intent.allDay, to: "", body: "" }
    : { title: intent.subject, date: "", start: "", end: "", location: "", allDay: false, to: intent.to, body: intent.body });
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const flight = useRef(false);
  const valid = Boolean(fields.title.trim()) && (calendar
    ? Boolean(fields.date && (fields.allDay || (fields.start && fields.end > fields.start)))
    : Boolean(fields.body.trim() && fields.to.trim().split(/[,;\s]+/).every(value => /^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$/.test(value))));
  const update = <K extends keyof typeof fields>(key: K, value: typeof fields[K]) => setFields(current => ({ ...current, [key]: value }));
  const send = async () => {
    if (flight.current || state !== "idle" || !allowed || !valid) return;
    flight.current = true;
    onBusy(true);
    setState("busy");
    try {
      const args = calendar ? [fields.title.trim(), fields.date, fields.allDay ? "00:00" : fields.start,
        fields.allDay ? "00:00" : fields.end, { location: fields.location.trim(), allDay: fields.allDay }]
        : [fields.to.trim(), "", fields.title.trim(), fields.body];
      const result = await campusCall<{ sent?: boolean }>(calendar ? "cal.add" : "mail.send", args, { confirm: true });
      const success = result.ok && (calendar || result.value?.sent === true);
      setState(success ? "done" : "error");
      if (success) onDone(intent.kind);
    } catch {
      setState("error");
    } finally {
      flight.current = false;
      onBusy(false);
    }
  };
  return <>
    <h2>{ui(calendar ? "添加日程" : "写邮件")}</h2>
    {intent.kind === "calendar" && intent.publishedHours && fields.start === intent.start && fields.date === intent.date && fields.location === intent.location && !fields.allDay && <p className="ifgo-action-note">
      {ui("开始时间来自 THUBook 公布的时段，临时调整未核实。")}
    </p>}
    <fieldset className="pr-draft-fields" disabled={state !== "idle"}>
      {!calendar && <label className="pr-field">{ui("收件人")}<input type="email" multiple value={fields.to} onChange={event => update("to", event.target.value)} /></label>}
      <label className="pr-field">{ui(calendar ? "事项" : "邮件主题")}<input value={fields.title} onChange={event => update("title", event.target.value)} /></label>
      {calendar ? <>
        <div className="ifgo-action-fields">
          <label className="pr-field">{ui("日期")}<input type="date" value={fields.date} onChange={event => update("date", event.target.value)} /></label>
          {!fields.allDay && <>
            <label className="pr-field">{ui("开始时间")}<input type="time" value={fields.start} onChange={event => update("start", event.target.value)} /></label>
            <label className="pr-field">{ui("结束时间")}<input type="time" value={fields.end} onChange={event => update("end", event.target.value)} /></label>
          </>}
        </div>
        <div className="pr-filters"><label><input type="checkbox" checked={fields.allDay} onChange={event => update("allDay", event.target.checked)} />{ui("全天")}</label></div>
        <label className="pr-field">{ui("地点")}<input value={fields.location} onChange={event => update("location", event.target.value)} /></label>
      </> : <label className="pr-field">{ui("正文")}<textarea rows={3} value={fields.body} onChange={event => update("body", event.target.value)} /></label>}
    </fieldset>
    {state === "done" && <p role="status" className="ifgo-action-note">{ui(calendar ? "日程已添加" : "邮件已发送")}</p>}
    {state === "error" && <p role="status" className="ifgo-action-note">{ui(calendar ? "暂未确认结果，请先核对日历" : "暂未确认发送结果，请先核对已发送邮件")}</p>}
    <div className="ifgo-action-buttons">
      {(state === "idle" || state === "busy") && <button className="pr-primary" disabled={!valid || !allowed || state === "busy"} onClick={() => { void send(); }}>
        {ui(state === "busy" ? "正在提交…" : calendar ? "确认添加日程" : "确认发送邮件")}
      </button>}
      <button className="pilot-tool" disabled={state === "busy"} onClick={() => open(calendar ? calendarRef(fields.date || undefined) : hub("mail", "清华邮箱"))}>
        {ui(calendar ? "打开日历" : "打开邮箱")}
      </button>
    </div>
  </>;
}

export function IfgoEveryday({ intent, data, connected, model, allowed, busy, onBusy, onDone, onLogin, open }: {
  intent: EverydayIntent; data: PilotData; connected: boolean; allowed: boolean; busy?: boolean;
  model: LlmJevEngine | null;
  onBusy: (value: boolean) => void; onDone: (kind: string) => void; onLogin: () => void; open: Move;
}) {
  const [allowedOnce, setAllowedOnce] = useState(false);
  const canWrite = !busy && (allowed || allowedOnce);
  const write = { allowed: canWrite, onAllow: () => setAllowedOnce(true), onBusy, onDone };
  return <div className="ifgo-action pilot-reservations">
    {!connected && intent.kind === "read" && (intent.view === "inbox" || intent.view === "classrooms" || intent.view === "services") ? <>
      <h2>{ui(READ_TITLES[intent.view])}</h2>
      <p className="ifgo-action-note">{ui("登录后继续")}</p>
      <button className="pilot-tool ifgo-action-open" onClick={onLogin}>{ui("登录")}</button>
    </> : intent.kind === "navigate" ? <NavigatePanel intent={intent} open={open} />
      : !connected && intent.kind !== "read" ? <>
        <h2>{ui(intent.kind === "calendar" ? "添加日程" : "写邮件")}</h2>
        <p className="ifgo-action-note">{ui("登录后继续")}</p>
        <button className="pilot-tool ifgo-action-open" onClick={onLogin}>{ui("登录")}</button>
      </> : intent.kind === "read" ? <ReadPanel intent={intent} data={data} connected={connected} model={model} open={open} write={write} />
        : <>
          <IfgoWrite intent={intent} allowed={canWrite} onBusy={onBusy} onDone={onDone} open={open} />
          {!canWrite && <AllowCampusWrite onAllow={write.onAllow} />}
        </>}
  </div>;
}
