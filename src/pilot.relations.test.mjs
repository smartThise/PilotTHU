import assert from "node:assert/strict";
import test from "node:test";
import { cardManifest, cloudManifest, cloudNodeView, courseManifest, encodeCloudDirId, findManifest, homeworkManifest, ifgoOptions, scheduleManifest } from "./manifests.ts";
import { cleanCopy, computeWeightedGpa, DOMAIN_KINDS, domainManifest, HUB_CATALOG } from "./domains.ts";
import { optionPath, pointerCatalog, resolveCourseId, scheduleNextLabel } from "./pilotData.ts";
import { UI_ENGLISH } from "./i18n/english.ts";
import { ONETHU_ENGLISH } from "./i18n/onethuEnglish.ts";
import { registerUiEnglish, setUiLocale } from "../packages/pilot-gui/src/i18n.ts";
import { collectPointers } from "./pointers.ts";
import { formatLearnGrade, mapScheduleWindow, mapSnapshot, matchCourseForRepo } from "./realData.ts";
import { buildCampusAgenda, calendarRef, campusDate, examsForCourse, scheduleWeekStart, traceRef } from "./campusAgenda.ts";
import { buildHomeSnapshot } from "./androidSurfaces.ts";
import { solveStageCombinations } from "./lib/selectionCombinations.ts";
import { selectionMeetings, selectionBlock, selectionOverlap } from "./lib/selectionTime.ts";
import { allowedSelectionFlags, estimateSelection, externalSelectionCampus, isSportsSelectionCourse } from "./lib/selectionRules.ts";
import { smartSelectionMessages, validateSmartSelection, SMART_SELECTION_MODEL } from "./lib/smartSelection.ts";
import { automaticTimeWindow, timedSlots, timelineLanes } from "../packages/pilot-gui/src/atoms/weekTimeline.ts";
import { nextIfgoPage } from "../packages/pilot-gui/src/chrome/ifgoFeed.ts";
import { ifgoDeadlineLabel, ifgoDeadlineLearningWeight, ifgoDeadlinePriority, prioritizeIfgoDeadlines } from "./ifgoDeadline.ts";
import { parseThubookIndex, rankThubook, thubookDefinition, thubookLocation } from "./thubookSearch.ts";

test("Android home snapshot includes next week's class and keeps it distinct from exams", () => {
  const data = mapSnapshot({ ok: true });
  const course = { title: "计算机网络", kind: "course", date: "2026-12-14", time: "08:00 - 09:35", day: 0, start: 1, span: 1, location: "六教" };
  const now = Date.parse("2026-12-11T22:00:00+08:00");
  const snapshot = buildHomeSnapshot({ data, active: true, demo: false, capsule: false, now, agenda: {
    schedule: { first: "2026-12-14", last: "2026-12-20", slots: [
      course, { ...course, title: "超出本周窗口", date: "2026-12-20", day: 6 },
    ] },
    exams: [{ courseName: "周末考试", date: "2026-12-12", startTime: "09:00", endTime: "10:00" }],
  } });
  assert.deepEqual(snapshot.events.map(event => [event.kind, event.date]), [
    ["exam", "2026-12-12"], ["course", "2026-12-14"],
  ]);
  assert.equal(snapshot.events[1].start, Date.parse("2026-12-14T08:00:00+08:00"));
});

test("THUBook preserves terms and distinguishes named facilities from mentions in other sections", () => {
  const record = (path, fields) => 'path:' + JSON.stringify(path) + ',pathLocale:"/",extraFields:' + JSON.stringify(fields);
  const index = parseThubookIndex([
    record("/term.html", ["词典\x1f# 词典", "院系别称\x1f# 院系别称 贵系：计算机系。"]),
    record("/dining.html", ["食堂\x1f# 食堂", "清芬园\x1f# 清芬园 晚餐 17:00–19:00"]),
    record("/market.html", ["超市\x1f# 超市", "清芬店\x1f# 清芬店 营业至23:30"]),
    record("/cafe.html", ["咖啡\x1f# 咖啡", "咖啡店\x1f# 咖啡店 清芬一楼 营业至20:00"]),
  ].join(";"));
  const meaning = rankThubook(index, "贵系什么意思");
  assert.equal(meaning[0].anchor, "院系别称");
  const hours = rankThubook(index, "清芬几点下班");
  assert.deepEqual(hours.map(result => result.anchor).sort(), ["清芬园", "清芬店"]);
  assert.deepEqual(thubookLocation("https://thubook.help/thubook/term.html#院系别称"), { path: "/thubook/term", anchor: "院系别称" });
  assert.equal(thubookLocation("https://example.com/thubook/term"), null);
  assert.equal(thubookDefinition("贵系", rankThubook(index, "贵系")).answer, "贵系 · 计算机系");
});

test("every search directory title, hint, description and breadcrumb has English text", () => {
  const messages = { ...ONETHU_ENGLISH, ...UI_ENGLISH };
  for (const { label, sublabel, description, path, group } of HUB_CATALOG) {
    for (const text of [label, sublabel, description, group, ...path.split(" › ")]) {
      if (/\p{Script=Han}/u.test(text)) assert.ok(messages[text] && messages[text] !== text, text);
    }
  }
  assert.equal(messages["网络学堂"], "Web Learning");
  assert.equal(messages["全部课程"], "All courses");
  assert.equal(messages["选课结果"], "Course selection");
});

test("timetable search summary localizes the weekday, official course name and classroom", () => {
  const data = mapSnapshot({ ok: true, courses: [
    { id: "same-title-a", name: "数据结构", englishName: "Wrong section", courseNumber: "101" },
    { id: "same-title-b", name: "数据结构", englishName: "Data Structures", courseNumber: "102" },
  ] });
  data.schedule.next = "周一 09:50, 数据结构, 六教6A314";
  data.schedule.nextClass = { day: "周一", time: "09:50", title: "数据结构", courseNumber: "102", location: "六教6A314" };
  registerUiEnglish({ ...ONETHU_ENGLISH, ...UI_ENGLISH });
  try {
    setUiLocale("en-US");
    assert.equal(scheduleNextLabel(data), "Mon 09:50, Data Structures, Teaching Building 6 · 6A314");
  } finally {
    setUiLocale("zh-CN");
  }
  assert.equal(scheduleNextLabel(data), "周一 09:50, 数据结构, 六教6A314");
});

test("course exam shortcuts match the registrar number and keep multiple exam dates", () => {
  const data = mapSnapshot({ ok: true, courses: [
    { id: "learn-a", name: "计算方法", courseNumber: "1001" },
    { id: "learn-b", name: "计算方法", courseNumber: "2001" },
    { id: "learn-c", name: "实践课", courseNumber: "3001" },
  ] });
  const slots = mapScheduleWindow([
    { courseName: "计算方法", raw: { KCH: "1001" }, date: "2026-12-11", startTime: "10:00" },
    { courseName: "实践课", date: "2026-12-11", startTime: "14:00" },
  ], "2026-12-07", "2026-12-13");
  const events = buildCampusAgenda(data, { schedule: { first: "2026-12-07", last: "2026-12-13", slots }, exams: [
    { courseName: "计算方法", date: "20261216", startTime: "08:00", raw: { kch: "1001" }, location: "一教" },
    { courseName: "计算方法", date: "2026-12-16", startTime: "08:00", raw: { kch: "2001" }, location: "二教" },
    { courseName: "计算方法（第二场）", date: "2026-12-21", startTime: "19:00", raw: { kch: "1001" }, location: "三教" },
  ] }, "2026-12-11");
  const course = events.find(event => event.kind === "course" && event.title === "计算方法");
  const other = events.find(event => event.kind === "course" && event.title === "实践课");
  assert.equal(course.ref.id, "learn-a");
  assert.deepEqual(examsForCourse(course, events).map(exam => [exam.date, exam.location]), [["2026-12-16", "一教"], ["2026-12-21", "三教"]]);
  assert.deepEqual(examsForCourse(other, events), []);
  assert.equal(examsForCourse({ ...course, courseNumber: undefined, ref: undefined }, [
    { kind: "exam", title: "计算方法", date: "2026-12-17", time: "", location: "" },
  ]).length, 1);
});

test("selection preview places official periods and partner course clock times without false weekly overlaps", () => {
  const official = selectionMeetings({ timeText: "2-2(单周); 5-6(1-8周)" });
  assert.deepEqual(official.map(({ day, start, end }) => [day, start, end]), [[2, 590, 735], [5, 1160, 1305]]);
  const external = selectionMeetings({ timeText: "", note: "周二、四 10:15–11:45(双周); 星期五19:40-20:25(9-16周)" });
  assert.deepEqual(external.map(({ day, start, end }) => [day, start, end]), [[2, 615, 705], [4, 615, 705], [5, 1180, 1225]]);
  assert.equal(selectionOverlap(official[0], external[0]), false);
  assert.equal(selectionOverlap(official[1], external[2]), false);
  assert.equal(selectionOverlap(official[0], selectionBlock(2, 720, 740)), true);
  assert.equal(externalSelectionCampus("BW3w0007"), "北外");
});

test("selection combination solver checks exact meeting intervals for partner and alternating-week courses", () => {
  const make = (code, time) => ({ code, seq: "01", name: code, teacher: "", time, note: "", credits: 2,
    flag: "rx", remaining: 10, capacity: 20, prob: 1, available: true, meetings: selectionMeetings({ timeText: time }) });
  const candidates = [make("one", "周二10:00-11:00(单周)"), make("two", "周二10:30-11:30(双周)"),
    make("three", "周二10:50-12:00(单周)")];
  const result = solveStageCombinations(candidates, [], {
    requiredCodes: ["one", "two"], objective: "max_credits", lockedMeetings: [selectionBlock(2, 11 * 60 + 45, 12 * 60 + 5)],
  });
  assert.deepEqual(result.solutions[0].courses.map(item => item.code).sort(), ["one", "two"]);
});

test("course selection probabilities cascade through required, elective, optional, and priority preferences", () => {
  const vol = { capacity: 12, applied: 30, volRequired: "2,3,1", volElective: "1,1,0", volOptional: "(1)6", volSports: "" };
  assert.equal(estimateSelection(vol, "rx", 3).chance, 0.5);
  assert.equal(estimateSelection(vol, "ty", 3), null);
  assert.equal(estimateSelection({ ...vol, volElective: "" }, "xx", 1), null);
  assert.deepEqual(allowedSelectionFlags("bx"), ["bx", "xx", "rx"]);
});

test("sports enrolment follows the official type or department, including sections with generic catalog labels", () => {
  assert.equal(isSportsSelectionCourse("篮球", "体育部", "007"), true);
  assert.equal(isSportsSelectionCourse("游泳", undefined, "007", "体育"), true);
  assert.equal(isSportsSelectionCourse("Swimming", "Department of Physical Education", "Elective"), true);
  assert.equal(isSportsSelectionCourse("航空体育", "072", "ty"), false);
  assert.equal(isSportsSelectionCourse("体育社会学", "社会科学学院", "007"), false);
  const sports = { capacity: 24, applied: 42, volSports: "4,8,30", volRequired: "", volElective: "", volOptional: "" };
  assert.equal(estimateSelection(sports, "ty", 3).chance, 0.4);
});

test("smart selection accepts only real sections and validates after model output", () => {
  const section = (id, code, time) => ({ id, code, meetings: selectionMeetings({ timeText: time }) });
  const pool = [section("A-01", "A", "2-2(单周)"), section("A-02", "A", "2-2(双周)"),
    section("B-01", "B", "周二10:00-11:00(单周)"), section("C-01", "C", "6-1(全周)")];
  const raw = JSON.stringify({ courses: [
    { id: "unknown", reason: "invented" }, { id: "A-01", zy: 2, reason: "fits" },
    { id: "A-02" }, { id: "B-01" }, { id: "C-01" },
  ], suggestions: ["选修课"] });
  const occupied = [selectionBlock(6, 480, 510)];
  const parsed = validateSmartSelection(String.fromCharCode(96).repeat(3) + "json\n" + raw, pool, occupied, "schedule");
  assert.deepEqual(parsed.courses.map(({ course }) => course.id), ["A-01"]);
  assert.equal(parsed.courses[0].zy, 2);
  assert.equal(parsed.suggestions[0], "选修课");
  assert.equal(validateSmartSelection("invalid", pool, occupied, "schedule"), null);
  assert.deepEqual(validateSmartSelection(raw, pool, occupied, "search").courses.map(({ course }) => course.id), ["A-01", "A-02", "B-01"]);
  assert.equal(SMART_SELECTION_MODEL, "qwen3.8-27b");
  assert.equal(JSON.parse(smartSelectionMessages("schedule", "周五留空", { term: "test" })[1].content).preferences, "周五留空");
});

test("timetable badges count deadlines and unread Learn items without counting the entire file list", () => {
  const data = mapSnapshot({
    ok: true,
    courses: [
      { id: "course", name: "数据结构", summary: { unreadNotices: 2, unreadFiles: 3, pendingHomework: 9 } },
      { id: "quiet", name: "线性代数", summary: { unreadNotices: 0, unreadFiles: 0 } },
    ],
    homework: { course: [
      { id: "due", title: "待交", deadline: "2099-01-01 23:59", submitted: false },
      { id: "late", title: "过期", deadline: "2000-01-01 00:00", submitted: false },
      { id: "done", title: "已交", deadline: "2099-01-01 23:59", submitted: true },
    ] },
    files: { quiet: [{ id: "known-file", title: "旧课件" }] },
    schedule: [
      { courseName: "数据结构", dayOfWeek: 1 },
      { courseName: "线性代数", dayOfWeek: 2 },
    ],
  });
  const { slots } = findManifest(data.schedule.ref, data).atoms.find(atom => atom.id === "week").props;
  assert.equal(slots[0].alertCount, 6);
  assert.equal(slots[0].alertLabel, "1 个待交作业，2 条未读通知，3 个新文件");
  assert.equal(slots[1].alertCount, undefined);
});

test("timetable retains actual start and end times even when registrar section numbers differ", () => {
  const data = mapSnapshot({
    ok: true,
    schedule: [{ courseName: "示例课", date: campusDate(), startSection: 3, endSection: 4, startTime: "09:50", endTime: "11:25" }],
  });
  const { props } = findManifest(data.schedule.ref, data).atoms.find(atom => atom.id === "week");
  assert.deepEqual(props.slots.map(({ start, span, time }) => ({ start, span, time })), [{ start: 2, span: 1, time: "09:50 - 11:25" }]);
  assert.equal(props.weekStart, scheduleWeekStart("0"));
});

test("timetable holds actual minute lengths, side-by-side overlaps and midnight segments", () => {
  const slots = [
    ...timedSlots(2, "09:10 - 10:40", "course"),
    ...timedSlots(2, "10:00 - 10:30", "exam"),
    ...timedSlots(2, "10:40 - 11:00", "appointment"),
  ];
  const placed = timelineLanes(slots, { from: 570, to: 675 });
  assert.deepEqual(placed.map(({ start, end, lane, lanes }) => [start, end, lane, lanes]), [
    [570, 640, 0, 2], [600, 630, 1, 2], [640, 660, 0, 1],
  ]);
  const overnight = timedSlots(4, "23:40 - 01:05", "overnight");
  assert.deepEqual(overnight.map(({ day, start, end }) => [day, start, end]), [[4, 1420, 1440], [5, 0, 65]]);
  assert.deepEqual(automaticTimeWindow(overnight), { from: 0, to: 1440 });
});

test("far timetable weeks display only their own fetched classes and share them with Trace", () => {
  const week = scheduleWeekStart("2027-03-17");
  assert.equal(week, "2027-03-15");
  const data = buildFixture();
  const ui = { filter: () => "", pill: (key, fallback) => key === "weekSwitch" ? week : fallback };
  const bare = findManifest(data.schedule.ref, data, { ui }).atoms.find(atom => atom.id === "week").props;
  assert.equal(bare.loading, true);
  assert.equal(bare.slots.length, 0);
  const schedule = { first: week, last: "2027-03-28", slots: mapScheduleWindow([
    { date: "2027-03-17", courseName: "计算机系统概论", startTime: "09:10", endTime: "10:40", location: "六教" },
    { date: "20270322", courseName: "大学物理B(2)", startTime: "15:10", endTime: "16:25" },
  ], week, "2027-03-28") };
  const domainStore = { [`hub:agenda:${week}`]: { status: "ready", data: { schedule } } };
  const props = findManifest(data.schedule.ref, data, { ui, domainStore }).atoms.find(atom => atom.id === "week").props;
  assert.equal(props.loading, false);
  assert.deepEqual(props.slots.map(item => item.title), ["计算机系统概论"]);
  assert.equal(props.slots[0].ref.meta.event.ref.id, "c3");
  assert.equal(buildCampusAgenda(data, { schedule }).find(item => item.date === "2027-03-22").ref.id, "c2");
});

test("Learn file and notice hubs open actionable rows and preserve partial read errors", () => {
  const data = buildFixture();
  const course = data.courses.find(item => item.ref.id === "c3");
  course.noticeItems = [{ id: "notice-a", title: "实验通知", meta: "", unread: true, ref: { kind: "notice", id: "c3__notice-a", label: "实验通知" } }];
  course.noticesLoaded = true;
  data.courses[0].noticesError = true;
  const filter = { filter: () => "计算机系统", pill: (_id, fallback) => fallback };
  const files = domainManifest({ kind: "hub", id: "learn_files", label: "文件" }, data, {}, filter);
  assert.deepEqual(files.atoms.find(a => a.id === "list").props.items.map(item => item.ref.kind), ["learn_file"]);
  const notices = domainManifest({ kind: "hub", id: "learn_notices", label: "通知" }, data, {}, filter);
  assert.equal(notices.atoms.find(a => a.id === "readWarning").props.action, "retry-learn");
  assert.equal(notices.atoms.find(a => a.id === "list").props.items[0].ref.id, "c3__notice-a");
});

test("IFGO favors approaching deadlines and expands beyond the first result page", () => {
  const data = buildFixture();
  const homework = data.homeworks.find(item => item.ref.id === "c2__h2");
  const near = Date.parse("2026-12-20T21:00:00+08:00");
  const far = Date.parse("2026-12-17T21:00:00+08:00");
  assert(ifgoDeadlinePriority(homework.ref, data, near) > ifgoDeadlinePriority(homework.ref, data, far));
  assert.equal(ifgoDeadlinePriority(homework.ref, data, Date.parse("2026-12-21T08:00:00+08:00")), 0);
  assert.equal(ifgoDeadlinePriority(data.homeworks.find(item => item.submitted).ref, data, near), 0);
  const pool = Array.from({length: 23}, (_, index) => ({ id: String(index) }));
  let history = [];
  for (let n = 0; n < 8; n++) {
    const page = nextIfgoPage(pool, history);
    assert.equal(page.length, 6);
    assert(!page.some(id => history.slice(-5).includes(id)));
    history = [...history, ...page];
  }
  assert.equal(new Set(history).size, pool.length);
  assert.deepEqual(history.slice(0, pool.length), pool.map(item => item.id));
});

test("IFGO puts unsubmitted work inside 72 hours ahead of learned preferences", () => {
  const data = buildFixture();
  const now = Date.parse("2026-12-20T12:00:00+08:00");
  const original = data.homeworks[0];
  const withDeadline = (id, deadline, submitted = false) => ({
    ...original, ref: { kind: "homework", id, label: id }, deadline, deadlineAt: undefined, submitted,
  });
  const closest = withDeadline("closest", "2026-12-20T05:00:00Z");
  const at72h = withDeadline("72h", "2026-12-23 12:00:00");
  const later = withDeadline("over72h", "2026-12-23 12:00:01");
  const overdue = withDeadline("overdue", "2026-12-20 11:59:59");
  const submitted = withDeadline("submitted", "2026-12-20 12:10", true);
  data.homeworks = [closest, at72h, later, overdue, submitted];
  const choices = [data.schedule.ref, later.ref, overdue.ref, submitted.ref, at72h.ref, closest.ref]
    .map((ref, index) => ({ option: { ref }, prob: 1 / (index + 1) }));
  const ranked = prioritizeIfgoDeadlines(choices, data, now);
  assert.deepEqual(ranked.map(choice => choice.option.ref.id), ["closest", "72h", ...choices.slice(0, 4).map(choice => choice.option.ref.id)]);
  assert(ifgoDeadlineLearningWeight(closest.ref, data, now) > ifgoDeadlineLearningWeight(at72h.ref, data, now));
  assert(ifgoDeadlineLearningWeight(at72h.ref, data, now) >= 1.75);
  assert(ifgoDeadlineLearningWeight(later.ref, data, now) < 1.25);
  assert.equal(ifgoDeadlineLearningWeight(overdue.ref, data, now), 1);
  assert.equal(ifgoDeadlineLearningWeight(submitted.ref, data, now), 1);
});

test("IFGO deadline labels switch to red at 48 hours and use campus time", () => {
  const now = Date.parse("2026-12-20T12:00:00+08:00");
  const item = { ...buildFixture().homeworks[0], deadlineAt: undefined, submitted: false };
  const label = (deadline) => ifgoDeadlineLabel({ ...item, deadline }, now);

  assert.equal(label("2026-12-20 12:00").tone, "red");
  assert.equal(label("2026-12-22 12:00").tone, "red");
  assert.equal(label("2026-12-22 12:00:01").tone, "yellow");
  assert.equal(label("2026-12-27 12:00").tone, "yellow");
  assert.equal(label("2026-12-27 12:01").tone, "gray");
  assert.deepEqual(label("2026-12-20 11:59"), {
    dateTime: "2026-12-20T03:59:00.000Z", text: "2026-12-20 11:59", tone: "gray", overdue: true,
  });
  assert.equal(label("—"), undefined);
  assert.equal(ifgoDeadlineLabel({ ...item, deadline: "2026-12-22 12:00", submitted: true }, now), undefined);
});

function buildFixture() {
  return mapSnapshot({
    ok: true,
    fetchedAt: 1_796_900_000_000,
    courses: [
      { id: "c1", name: "清洁生产导论", teacherName: "张老师", timeAndLocation: ["周三第6节"] },
      { id: "c2", name: "大学物理B(2)", teacherName: "李老师", timeAndLocation: ["周四第1节"] },
      { id: "c3", name: "计算机系统概论", teacherName: "王老师", timeAndLocation: ["周五第2节"], summary: { unreadNotices: 2 } },
    ],
    homework: {
      c2: [
        { id: "h2", courseId: "c2", title: "第二次作业", deadline: "2026-12-20 23:59", submitted: false, graded: false, content: "" },
      ],
      c3: [
        { id: "h3", courseId: "c3", title: "第二次作业", deadline: "2026-12-21 23:59", submitted: true, graded: true, grade: -99, gradeContent: "做得不错" },
        { id: "h4", courseId: "c3", title: "实验一", deadline: "2026-12-22 23:59", submitted: true, graded: true, grade: -100 },
        { id: "h5", courseId: "c3", title: "实验二", deadline: "2026-12-23 23:59", submitted: true, graded: true, grade: 95 },
      ],
    },
    files: {
      c1: [],
      c2: [{ id: "f2", courseId: "c2", title: "波动光学讲义.pdf", fileType: "pdf", size: "3.2M", uploadTime: "2026-12-01 10:00" }],
      c3: [{ id: "f3", courseId: "c3", title: "LC3 手册.pdf", fileType: "pdf", size: "1.5M", uploadTime: "2026-12-02 11:00" }],
    },
    details: {
      "c2:h2": {
        descriptionHtml: "<p>请按时提交本次作业,参考波动光学讲义完成推导,详见课件。</p>",
        attachments: [{ resourceId: "a1", filename: "题面.pdf", size: "120 KB", attachmentRole: "teacher" }],
      },
    },
    card: { balance: 42.5 },
    transactions: [{ id: "t1", summary: "食堂消费", amount: 12.5, balance: 42.5, timestamp: "2026-12-10T04:00:00Z" }],
    schedule: [{ courseName: "计算机系统概论", dayOfWeek: 5, startTime: "09:50", endTime: "11:25", location: "六教", date: "2026-12-11" }],
    cloud: {
      status: { configured: true },
      listedRepoId: "r-generic",
      repos: [
        { id: "r-app", name: "OneTHU" },
        { id: "r-generic", name: "课程资料" },
        { id: "r-os", name: "OS" },
        { id: "r-cs", name: "计算机系统概论" },
        { id: "r-other", name: "紫荆书院共享云盘" },
      ],
      entries: [
        { name: "总表.xlsx", kind: "file", size: 2048 },
        { name: "归档", kind: "dir" },
      ],
    },
  });
}

test("calendar and Trace share course identity, date and place", () => {
  const data = buildFixture();
  const course = data.courses.find(item => item.ref.id === "c2").ref;
  const date = "2026-12-20";
  const slot = { ref: course, title: course.label, date, time: "09:50 - 11:25", location: "三教", day: 6, start: 2, span: 1 };
  data.schedule = { ...data.schedule, weeks: undefined, slots: [slot, slot] };
  const rows = buildCampusAgenda(data, { agenda: [{ uid: "local-test", title: "校内碰面", date, start: "14:00", end: "15:00", location: "三教" }] }, date);
  const courses = rows.filter(item => item.kind === "course");
  assert.equal(courses.length, 1);
  assert.deepEqual(courses[0].ref, course);
  assert.deepEqual(traceRef(courses[0]).meta, { date, stopId: courses[0].id });
  assert.equal(calendarRef(date).meta.date, date);
  assert.equal(rows.some(item => item.kind === "homework" && item.date === date), true);
});

test("week and day calendars include late deadlines at the campus-local time and link to the homework", () => {
  const data = mapSnapshot({ ok: true, courses: [{ id: "c01", name: "数据结构" }], homework: { c01: [
    { id: "late", title: "PA3", deadline: "2026-12-12T15:59:00Z" },
    { id: "next", title: "PA4", deadline: "2026-12-12T16:30:00Z" },
    { id: "done", title: "PA2", deadline: "2026-12-12 23:59", submitted: true },
  ] } });
  const due = buildCampusAgenda(data, {}, "2026-12-12").filter(event => event.kind === "homework");
  assert.deepEqual(due.map(event => [event.date, event.time, event.ref.id, event.homeworkCourse.label]), [
    ["2026-12-12", "23:59", "c01__late", "数据结构"],
    ["2026-12-13", "00:30", "c01__next", "数据结构"],
  ]);
  const { props } = scheduleManifest(data, "2026-12-07").atoms[0];
  assert.deepEqual(props.slots.filter(slot => slot.deadline).map(slot => [slot.day, slot.time, slot.ref.kind]), [
    [5, "23:59", "homework"], [6, "00:30", "homework"],
  ]);
  assert.equal(props.dayCalendars[5].meta.date, "2026-12-12");
  const axis = automaticTimeWindow(props.slots.filter(slot => slot.deadline).flatMap(slot => timedSlots(slot.day, slot.time, slot)));
  assert.deepEqual(axis, { from: 0, to: 1440 });
});

test("selection combinations keep one section per course and respect occupied periods", () => {
  const offering = (code, seq, time) => ({ code, seq, time, name: code, teacher: "", note: "", credits: 2, flag: "rx", remaining: 1, capacity: 5, available: true, prob: -1 });
  const result = solveStageCombinations([
    offering("course-a", "01", "1-1(全周)"),
    offering("course-a", "02", "2-2(全周)"),
    offering("course-b", "01", "2-2(全周)"),
    offering("course-b", "02", "3-2(全周)"),
  ], [{ day: 1, slot: 1 }], { requiredCodes: ["course-a", "course-b"] });
  assert.deepEqual(result.solutions[0].courses.map(c => [c.code, c.seq]), [["course-a", "02"], ["course-b", "02"]]);
});

test("decodes negative OneTHU grade codes without adding 分 unit", () => {
  assert.equal(formatLearnGrade(-100), "已阅");
  assert.equal(formatLearnGrade(-99), "A+");
  assert.equal(formatLearnGrade(-98), "A");
  assert.equal(formatLearnGrade(-92), "A-");
  assert.equal(formatLearnGrade(95), "95");
  assert.equal(formatLearnGrade(undefined), undefined);

  const data = buildFixture();
  const hGradeAPlus = data.homeworks.find((h) => h.ref.id === "c3__h3");
  const hGradeNum = data.homeworks.find((h) => h.ref.id === "c3__h5");
  assert.ok(hGradeAPlus && hGradeNum);
  const tileA = homeworkManifest(hGradeAPlus).atoms.find((a) => a.id === "grade");
  const tileN = homeworkManifest(hGradeNum).atoms.find((a) => a.id === "grade");
  assert.equal(tileA?.props.value, "A+");
  assert.equal(tileA?.props.unit, "");
  assert.equal(tileN?.props.value, "95");
  assert.equal(tileN?.props.unit, "分");
});

test("cloud node does not fall back to courses[0] when repo name is generic", () => {
  const data = buildFixture();
  assert.equal(data.cloud.course, undefined);
  assert.equal(matchCourseForRepo("课程资料", data.courses), undefined);
  assert.equal(matchCourseForRepo("OS", data.courses), undefined);
  assert.equal(matchCourseForRepo("紫荆书院共享云盘", data.courses), undefined);
  assert.equal(matchCourseForRepo("计算机系统概论", data.courses)?.id, "c3");

  const cm = cloudManifest(data.cloud);
  assert.notEqual(cm.atoms.find((a) => a.id === "title")?.props.kickerRef?.kind, "course");
  assert.equal(cm.atoms.find((a) => a.id === "title")?.props.kickerRef?.id, "cloud_repos");
  const cmActions = cm.atoms.find((a) => a.id === "title")?.props.actions ?? [];
  assert.ok(!cmActions.some((r) => r.kind === "course"));

  // App repo OneTHU excluded, non-app repos kept and resolvable
  assert.ok(!(data.cloudRepos ?? []).some((r) => r.name === "OneTHU"));
  const matchedView = cloudNodeView(data, encodeCloudDirId("r-cs", "/"));
  assert.equal(matchedView?.course?.id, "c3");
});

test("course manifest lists only that course's real files and matched cloud repo", () => {
  const data = buildFixture();
  const phys = data.courses.find((c) => c.ref.id === "c2");
  const cs = data.courses.find((c) => c.ref.id === "c3");
  assert.ok(phys && cs);

  const physM = courseManifest(phys, data);
  const physFiles = physM.atoms.find((a) => a.id === "files")?.props.items;
  assert.equal(physFiles.length, 1);
  assert.equal(physFiles[0].title, "波动光学讲义.pdf");
  assert.deepEqual(physFiles[0].ref, { kind: "learn_file", id: "c2__f2", label: "波动光学讲义.pdf" });
  const physActions = physM.atoms.find((a) => a.id === "title")?.props.actions ?? [];
  assert.ok(!physActions.some((r) => r.kind === "cloud_node"));

  const csM = courseManifest(cs, data);
  const csActions = csM.atoms.find((a) => a.id === "title")?.props.actions ?? [];
  assert.equal(csActions.find((r) => r.kind === "cloud_node")?.id, "repo-r-cs");
  const csNotices = csM.atoms.find((a) => a.id === "notices")?.props.items;
  assert.notEqual(csNotices[0].meta, "查看");
});

test("textOptions and ifgoOptions have zero hardcoded fallbacks or dead capabilities", () => {
  const data = buildFixture();
  const hw = data.homeworks.find((h) => h.ref.id === "c2__h2");
  assert.ok(hw);
  assert.deepEqual(ifgoOptions(hw.ref, { kind: "text", id: "t-1", label: "还没有评语。" }, data), []);
  assert.deepEqual(ifgoOptions(hw.ref, { kind: "text", id: "t-2", label: "请按时提交本次作业" }, data), []);
  // Course material keyword inside a homework links only to that homework's own course
  const matOpts = ifgoOptions(hw.ref, { kind: "text", id: "t-3", label: "详见第三章课件" }, data);
  assert.deepEqual(matOpts.map((o) => o.ref.id), ["c2"]);
  // Card has no fabricated link to schedule
  assert.deepEqual(ifgoOptions(data.card.ref, data.card.ref, data), []);
  // Unmatched cloud root does not link to courses[0]
  const cloudOpts = ifgoOptions(data.cloud.ref, data.cloud.ref, data);
  assert.ok(!cloudOpts.some((o) => o.ref.kind === "course"));
  // Course IFGO omits dead capability:notice and unmatched global cloud
  const courseOpts = ifgoOptions(data.card.ref, { kind: "course", id: "c2", label: "大学物理B(2)" }, data);
  assert.ok(courseOpts.every((o) => findManifest(o.ref, data) !== null));
  assert.ok(!courseOpts.some((o) => o.ref.id === "notice" || o.ref.id === data.cloud.ref.id));
});

test("duplicate labels disambiguate inside course context and open IFGO mist outside", () => {
  const data = buildFixture();
  const catalog = pointerCatalog(data);
  const phys = data.courses.find((c) => c.ref.id === "c2");
  const physHw = data.homeworks.find((h) => h.ref.id === "c2__h2");
  assert.ok(phys && physHw);

  const insidePhys = collectPointers(courseManifest(phys, data), catalog, {
    currentCourseId: "c2",
    courseIdOf: (r) => resolveCourseId(data, r),
    isValidRef: (r) => (r.kind === "text" || r.kind === "ambig" ? ifgoOptions(phys.ref, r, data).length > 0 : findManifest(r, data) !== null),
  });
  const dupInside = insidePhys.find((c) => c.label === "第二次作业");
  assert.equal(dupInside?.ref.kind, "homework");
  assert.equal(dupInside?.ref.id, "c2__h2");

  // Inside c1 (neither c2 nor c3), mentioning 「第二次作业」 emits an ambig pointer with both courses in IFGO
  const syntheticManifest = {
    entity: { kind: "course", id: "c1", label: "清洁生产导论" },
    stateBucket: "active",
    atoms: [{ id: "doc", type: "RichDoc", minW: 200, minH: 100, variants: ["standard"], props: { text: "请参考第二次作业,还没有评语。" } }],
  };
  const outside = collectPointers(syntheticManifest, catalog, {
    currentCourseId: "c1",
    courseIdOf: (r) => resolveCourseId(data, r),
    isValidRef: (r) => (r.kind === "text" || r.kind === "ambig" ? ifgoOptions(syntheticManifest.entity, r, data).length > 0 : findManifest(r, data) !== null),
  });
  assert.ok(!outside.some((c) => c.label.includes("还没有评语")));
  const ambig = outside.find((c) => c.label === "第二次作业");
  assert.equal(ambig?.ref.kind, "ambig");
  const opts = ifgoOptions(syntheticManifest.entity, ambig.ref, data);
  assert.deepEqual(opts.map((o) => o.ref.id).sort(), ["c2__h2", "c3__h3"]);
  assert.deepEqual(opts.map((o) => o.sublabel).sort(), ["大学物理B(2)", "计算机系统概论"]);
});

test("card amount selection and cloud quick filter update manifests cleanly", () => {
  const data = buildFixture();
  const card100 = cardManifest(data.card, "100");
  const topup = card100.atoms.find((a) => a.id === "topup");
  assert.equal(topup?.props.label, "充值 100 元");
  assert.equal(topup?.props.choices?.atomId, "amounts");
  assert.equal(card100.atoms.find((a) => a.id === "stats")?.props.stats?.length, 3);
  assert.equal(card100.atoms.find((a) => a.id === "tx")?.props.tabs?.atomId, "txFilter");
  assert.ok(!card100.atoms.some((a) => a.type === "OptionPills"));
  const filtered = cloudManifest(data.cloud, "总表");
  const childrenAtom = filtered.atoms.find((a) => a.id === "children");
  assert.equal(childrenAtom?.props.filter?.atomId, "filter");
  const items = childrenAtom?.props.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "总表.xlsx");
});

test("short ASCII repo names respect word boundaries so POS does not link to OS", () => {
  const data = buildFixture();
  const catalog = pointerCatalog(data);
  const card = {
    entity: data.card.ref,
    stateBucket: "active",
    atoms: [{ id: "tx", type: "ItemStream", minW: 200, minH: 100, variants: ["standard"], props: { items: [{ id: "1", title: "水控POS消费流水", meta: "-0.02" }] } }],
  };
  const found = collectPointers(card, catalog, {
    isValidRef: (r) => (r.kind === "text" || r.kind === "ambig" ? ifgoOptions(data.card.ref, r, data).length > 0 : findManifest(r, data) !== null),
  });
  assert.ok(!found.some((c) => c.label === "OS"));
});

test("homework and course manifests adapt to real state with zero fake countdowns", () => {
  const data = buildFixture();
  const unsub = data.homeworks.find((h) => h.ref.id === "c2__h2");
  const graded = data.homeworks.find((h) => h.ref.id === "c3__h3");
  const c1NoHw = data.courses.find((c) => c.ref.id === "c1");
  assert.ok(unsub && graded && c1NoHw);

  const um = homeworkManifest(unsub);
  assert.equal(um.atoms.find((a) => a.id === "grade"), undefined);
  assert.equal(um.atoms.find((a) => a.id === "comment"), undefined);
  assert.equal(um.atoms.find((a) => a.id === "richdoc")?.essential, true);

  const gm = homeworkManifest(graded);
  assert.equal(gm.atoms.find((a) => a.id === "countdown"), undefined);
  assert.equal(gm.atoms.find((a) => a.id === "grade")?.essential, true);
  assert.equal(gm.atoms.find((a) => a.id === "comment")?.essential, true);
  assert.equal(gm.atoms.find((a) => a.id === "dropzone"), undefined);
  assert.equal(gm.atoms.find((a) => a.id === "gate"), undefined);
  assert.ok(!gm.atoms.some((a) => String(a.props.warning ?? "").includes("只读演示阶段")));

  // Unloaded card balance displays 待读取 instead of fake 0.00 元 urgent alert
  const unloadedCard = cardManifest({ ref: { kind: "card", id: "card-main", label: "校园卡" }, balance: 0, loaded: false, transactions: [], trend: [] });
  assert.equal(unloadedCard.urgent, false);
  assert.equal(unloadedCard.atoms.find((a) => a.id === "stats")?.props.stats?.[0]?.value, "待读取");

  // Organizations and contacts hubs are completely removed
  assert.ok(!HUB_CATALOG.some((h) => h.id === "organizations" || h.id === "contacts" || h.id === "ops"));
  assert.ok(!DOMAIN_KINDS.has("org"));

  const cm = courseManifest(c1NoHw, data);
  assert.equal(cm.atoms.find((a) => a.id === "countdown"), undefined);
  assert.ok((cm.atoms.find((a) => a.id === "title")?.props.actions ?? []).some((r) => r.kind === "bbs"));

  // Cloud directory omits useless stub preview
  const dirM = cloudManifest(data.cloud);
  assert.equal(dirM.atoms.find((a) => a.id === "preview"), undefined);
});

test("computeWeightedGpa, cleanCopy, and card txFilter work accurately", () => {
  const gpa = computeWeightedGpa([
    { credit: 4, point: 4.0 },
    { credit: 2, point: 3.6 },
    { credit: 1, point: null },
    { credit: 1, point: "" },
  ]);
  assert.equal(gpa.gpa, "3.867");
  assert.equal(gpa.gradedCredits, 6);
  assert.equal(gpa.totalCredits, 8);
  assert.equal(cleanCopy("作业截止 \u00b7 计算机系统概论 第4次作业"), "作业截止, 计算机系统概论 第4次作业");

  const data = buildFixture();
  const onlyIn = cardManifest(data.card, "50", "in").atoms.find((a) => a.id === "tx")?.props.items;
  const onlyOut = cardManifest(data.card, "50", "out").atoms.find((a) => a.id === "tx")?.props.items;
  assert.equal(onlyIn.length, 0);
  assert.equal(onlyOut.length, 1);
});

test("gateway, finance, and news manifests format nested objects and dedup cross-channel rows", () => {
  const data = buildFixture();
  const ui = { filter: () => "", pill: (_id, fb) => fb };

  const gw = domainManifest(
    { kind: "hub", id: "gateway", label: "校园网关" },
    data,
    {
      "hub:gateway": {
        status: "ready",
        data: {
          running: true,
          endpoint: { host: "127.0.0.1", port: 55575 },
          account: { account: "***3332", state: "ready", authenticated: true },
          systemProxy: { proxyEnabled: true, activeServices: ["Wi-Fi", "Ethernet"] },
          certificate: { ready: true, trusted: true },
          systemTraffic: { requests: 12, clientDiagnostics: { verifiedConnections: 3, otherConnections: 2, tlsFailures: 0 } },
        },
      },
    },
    ui,
  );
  const gwRows = gw.atoms.find((a) => a.id === "kv").props.rows;
  assert.ok(gwRows.every((r) => !String(r.value).includes("[object Object]")));
  assert.equal(gwRows.find((r) => r.key === "本地端点").value, "127.0.0.1:55575");
  assert.equal(gwRows.find((r) => r.key === "CA 证书").value, "已信任");

  const fin = domainManifest(
    { kind: "hub", id: "finance", label: "财务与票据" },
    data,
    {
      "hub:finance": {
        status: "ready",
        data: {
          bank: [{ month: "2026年8月", payment: [{ department: "计算机系", usage: "助研补助", bank: "中行", actual: "1200.00" }] }],
          invoices: [],
          grad: [],
        },
      },
    },
    ui,
  );
  const finItems = fin.atoms.find((a) => a.id === "list").props.items;
  assert.equal(finItems.length, 1);
  assert.equal(finItems[0].title, "助研补助");
  assert.equal(finItems[0].meta, "1200.00 元");
  assert.ok(!finItems[0].title.includes("{") && !finItems[0].meta.includes("{"));

  const news = domainManifest(
    { kind: "hub", id: "news", label: "校园新闻与公告" },
    data,
    {
      "hub:news": {
        status: "ready",
        data: {
          latest: [
            { xxid: "id-1", name: "教改通知", source: "教务处", date: "2026-12-10 18:18" },
            { xxid: "id-2", name: "教改通知", source: "教务处", date: "2026-12-10 18:18" },
            { xxid: "id-3", name: "另一条通知", source: "研究生院", date: "2026-12-10 17:00" },
          ],
          sub: [],
        },
      },
    },
    ui,
  );
  assert.equal(news.atoms.find((a) => a.id === "list").props.items.length, 2);
});

test("search breadcrumbs name the owning campus service and course", () => {
  const data = buildFixture();
  assert.equal(optionPath(data, "schedule:today"), "教务");
  assert.equal(optionPath(data, "card:card-main"), "校园生活");
  assert.equal(optionPath(data, "hub:all"), undefined);
  assert.equal(optionPath(data, `cloud_node:${data.cloud.ref.id}`), "清华云盘");
  assert.equal(optionPath(data, "homework:c2__h2"), "网络学堂 / 大学物理B(2)");
  assert.equal(optionPath(data, "learn_file:c3__f3"), "网络学堂 / 计算机系统概论");
  assert.equal(cloudManifest(data.cloud).atoms.find((a) => a.id === "path"), undefined);
  // Prose clause mentioning keyword "余额" without an exact entity name is not turned into a fuzzy text pointer
  const prose = {
    entity: { kind: "course", id: "c1", label: "清洁生产导论" },
    stateBucket: "active",
    atoms: [{ id: "doc", type: "RichDoc", minW: 200, minH: 100, variants: ["standard"], props: { text: "请及时核对本学期余额变更说明。" } }],
  };
  assert.deepEqual(collectPointers(prose, pointerCatalog(data)), []);
});

test("IFGO actions retain literal amounts, targets and dates and avoid informational queries", async () => {
  const { parseCampusIntent, applyCampusModel, libraryFloorNumber, libraryNames, literalModelSeat, validRechargeAmount } = await import("./campusIntent.ts");
  const today = "2026-12-11";
  assert.deepEqual(parseCampusIntent("IFGO 给校园卡微信充值一百零五元", today),
    { kind: "recharge", amount: "105", channel: "wechat" });
  assert.deepEqual(parseCampusIntent("充值20元", today), { kind: "recharge", amount: "20", channel: "alipay" });
  assert.equal(parseCampusIntent("手机充值20元", today), null);
  assert.equal(parseCampusIntent("美术图书馆预约1楼", today)?.kind, "seat");
  for (const floor of ["预约1楼", "预约第一层", "floor 1", "一层（北侧）"]) assert.equal(libraryFloorNumber(floor), 1);
  assert.equal(parseCampusIntent("校园卡充值 -50 元", today)?.amount, undefined);
  assert.equal(parseCampusIntent("IFGO 给校园卡充值一万五十元", today)?.amount, undefined);
  assert.equal(parseCampusIntent("IFGO 给校园卡充值1e50元", today)?.amount, undefined);
  assert.equal(parseCampusIntent("校园卡充值 30-50 元", today)?.amount, undefined);
  assert.equal(parseCampusIntent("我想查校园卡充值记录", today), null);
  assert.equal(parseCampusIntent("怎么预约图书馆座位", today), null);
  assert.equal(parseCampusIntent("预约图书馆座位", today), null);
  assert.equal(parseCampusIntent("预定法图座位", today)?.kind, "seat");
  assert.equal(parseCampusIntent("订一下文图", today)?.kind, "seat");
  assert.equal(parseCampusIntent("预约美院图书馆", today)?.kind, "seat");
  assert.equal(parseCampusIntent("怎么预定法图座位", today), null);
  assert(libraryNames("法律图书馆").includes("法图"));
  assert.equal(parseCampusIntent("不要给校园卡充值50元", today), null);
  assert.equal(parseCampusIntent("IFGO 预约北馆12月12号 NF2A001 座位", today)?.seat, "NF2A001");
  assert.equal(parseCampusIntent("我想预约明天北馆NF2A001", today)?.date, "2026-12-12");
  assert.equal(parseCampusIntent("预约北馆后天NF2A001", today)?.day, null);
  assert.equal(parseCampusIntent("我想预约明晚北馆NF2A001", today)?.timeRequested, true);
  assert.equal(literalModelSeat("预约北馆 12月12日的座位", "12"), "");
  assert.equal(literalModelSeat("预约北馆 第2层 256", "2"), "");
  assert.equal(literalModelSeat("预约北馆 第2层 256", "256"), "256");
  assert.equal(applyCampusModel("请给我的校园卡添 35 元", "recharge", { kind: "recharge", amount: 500 }, null)?.amount, "35");
  assert.equal(validRechargeAmount("10.001"), undefined);
});

test("IFGO can route common OH tasks into queries, drafts and prefilled pages", async () => {
  const { parseEverydayIntent, applyCampusReadPlan, coursesByTopic } = await import("./everydayIntent.ts");
  const today = "2026-12-11";
  assert.deepEqual(parseEverydayIntent("我想明天下午两点到三点添加日程 组会", today),
    { kind: "calendar", title: "组会", date: "2026-12-12", start: "14:00", end: "15:00", location: "", allDay: false });
  assert.deepEqual(parseEverydayIntent("写邮件给 test@example.org 主题：组会 正文：好的", today),
    { kind: "mail", to: "test@example.org", subject: "组会", body: "好的" });
  const addressed = parseEverydayIntent("写邮件给 test@example.org 主题：联系 正文：抄写 other@example.org 到文档", today);
  assert.equal(addressed?.to, "test@example.org");
  assert.equal(parseEverydayIntent("查下周的考试", today)?.endDate, "2026-12-20");
  assert.equal(parseEverydayIntent("三天内还有哪些作业", today)?.nextDays, 3);
  assert.equal(parseEverydayIntent("我想查明天六教空教室", today)?.view, "classrooms");
  assert.equal(parseEverydayIntent("我想预约明天气膜馆羽毛球", today)?.view, "sports");
  for (const text of ["下周二第一节课", "下周二第 1 大节", "next Tuesday first class"]) {
    const intent = parseEverydayIntent(text, today);
    assert.equal(intent?.view, "schedule");
    assert.equal(intent?.date, "2026-12-15");
    assert.equal(intent?.period, 1);
    assert.equal(intent?.classesOnly, true);
  }
  for (const subject of ["数学", "math", "复变函数", "实变函数", "微积分", "代数", "李代数", "几何", "complex analysis", "编程", "软件工程", "面向对象"]) {
    const intent = parseEverydayIntent(`最近的${subject}作业`, today);
    assert.equal(intent?.courseTopic, subject);
    assert.equal(intent?.upcoming, true);
  }
  const roster = ["复变函数引论", "线性代数", "大学物理"].map((label, id) => ({
    ref: { kind: "course", id: String(id), label },
    englishName: id === 0 ? "Introduction to Complex Analysis" : undefined,
  }));
  assert.deepEqual(coursesByTopic(roster, "introduction to complex analysis"), [roster[0]]);
  assert.deepEqual(coursesByTopic(roster, "李代数"), []);
  const planned = applyCampusReadPlan("十二月十五号早八要去哪里", { view: "schedule", date: "2026-12-15", period: 1 }, today);
  assert.equal(planned?.date, "2026-12-15");
  assert.equal(planned?.period, 1);
  assert.equal(applyCampusReadPlan("给我看看", { view: "card.recharge", amount: 50 }, today), null);
  assert.equal(applyCampusReadPlan("我要看看", { view: "schedule", date: "2026-02-30", period: 800 }, today)?.date, undefined);
});

test("IFGO keeps the exact registrar room and requested date range", async () => {
  const { parseEverydayIntent, applyCampusReadPlan } = await import("./everydayIntent.ts");
  const { CLASSROOM_STATUS, CLASSROOM_FREE, resolveClassroomBuilding, classroomRoomMatches, classroomDateMatches } =
    await import("./classroomAvailability.ts");
  const today = "2026-12-11";
  const text = "查询6教学楼6A102下周情况";
  for (const intent of [parseEverydayIntent(text, today),
    applyCampusReadPlan(text, { view: "classrooms", room: "6C102", date: "2026-12-14" }, today)]) {
    assert.equal(intent?.view, "classrooms");
    assert.equal(intent?.room, "6A102");
    assert.equal(intent?.date, "2026-12-14");
    assert.equal(intent?.endDate, "2026-12-20");
  }
  const single = parseEverydayIntent("查六教6a102下周二第2节是不是空的", today);
  assert.equal(single?.room, "6A102");
  assert.equal(single?.date, "2026-12-15");
  assert.equal(single?.endDate, undefined);
  assert.equal(single?.period, 2);
  assert.equal(parseEverydayIntent("添加日程明天六教6A102", today)?.kind, "calendar");
  const rows = [{ name: "二教", searchName: "二教", weekNumber: 13 }, { name: "六教", searchName: "六教", weekNumber: 13 }];
  assert.equal(resolveClassroomBuilding(rows, text, "6A102"), rows[1]);
  assert.equal(resolveClassroomBuilding(rows, "6a102", "6A102"), rows[1]);
  assert.equal(resolveClassroomBuilding(rows, "查第七教学楼6A102", "6A102"), undefined);
  assert.equal(classroomRoomMatches("六教6A102 : 40(人)", "6A102"), true);
  assert.equal(classroomRoomMatches("六教6C102 : 200(人)", "6A102"), false);
  assert.equal(classroomDateMatches("12.14", "2026-12-14"), true);
  assert.equal(classroomDateMatches("12.07", "2026-12-14"), false);
  assert.equal(CLASSROOM_STATUS[0], "上课中");
  assert.equal(CLASSROOM_STATUS[CLASSROOM_FREE], "空闲");
  assert.equal(CLASSROOM_STATUS[2], "借用");
});

test("IFGO composes scoped reads and independent drafts, and grounds a selected slot in registrar and agenda data", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const day = "2026-12-15";
  const query = "查下周二六教三楼至少能坐50人的教室，下午两点后四点半前，选一小时别和我的日历冲突，日程写读书会，顺便圈存充值20元，再看看最近的数学作业";
  const ref = (step, field) => ({ step, field });
  const plan = parseIfgoPlan({
    steps: [
      { id: "room", tool: "classrooms", input: { building: "六教", floor: 3, capacity: 50, date: day, from: "14:00", until: "16:30" } },
      { id: "busy", tool: "agenda", input: { date: day, kinds: ["course", "agenda"] } },
      { id: "slot", tool: "pick", input: { options: ref("room", "slots"), busy: ref("busy", "busy"), duration: 60 } },
      { id: "draft", tool: "calendar", input: { slot: ref("slot", "slot"), title: "读书会" } },
      { id: "card", tool: "recharge", input: { quote: "圈存充值20元" } },
      { id: "work", tool: "read", input: { view: "deadlines", courseTopic: "数学", upcoming: true } },
    ], show: ["draft", "card", "work"],
  });
  const statuses = indexes => Array.from({ length: 42 }, (_, index) => indexes.includes(index) ? 5 : 0);
  const calls = [];
  const read = async (method, args) => {
    calls.push([method, args]);
    if (method === "info.classroomList") return [{ name: "六教", searchName: "六教", weekNumber: 13 }];
    if (method === "info.classroomState") return {
      datesOfCurrentWeek: ["12.14", "12.15", "12.16", "12.17", "12.18", "12.19", "12.20"],
      classroomStates: [
        { name: "六教6A210 : 80(人)", status: statuses([8]) },
        { name: "六教6A301 : 30(人)", status: statuses([8]) },
        { name: "六教6A309 : 80(人)", status: statuses([8, 9]) },
      ],
    };
    if (method === "cal.agenda") return [{ uid: "1", title: "占用", date: day, start: "14:00", end: "14:45" }];
    if (method === "info.schedule") return [];
    throw Error("unexpected method " + method);
  };
  const env = { query, today: "2026-12-11", now: Date.parse("2026-12-11T14:00:00+08:00"), data: MOCK_DATA,
    signal: new AbortController().signal, read };
  const results = {};
  await runIfgoPlan(plan, env, (id, result) => { results[id] = result; });
  assert.deepEqual(results.draft.card.intent, {
    kind: "calendar", title: "读书会", date: day, start: "15:20", end: "16:20", location: "六教6A309", allDay: false,
  });
  assert.deepEqual(results.card.card.intent, { kind: "recharge", amount: "20", channel: "bank" });
  assert.equal(results.work.card.intent.courseTopic, "数学");
  assert.deepEqual(calls.find(([method]) => method === "info.classroomState")?.[1], ["六教", 14]);
  assert(calls.some(([method]) => method === "cal.agenda"));
  const failure = {};
  await runIfgoPlan(plan, { ...env, read: (method, args) => method === "info.classroomState" ? Promise.reject(Error("OFFLINE")) : read(method, args) },
    (id, result) => { failure[id] = result; });
  assert.equal(failure.draft.status, "error");
  assert.deepEqual(failure.card, results.card);
  assert.deepEqual(failure.work, results.work);
});

test("upstream errors retain a diagnostic code without exposing service messages in IFGO", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const { campusFailureText, diagnosticsSnapshot, reportPilotError } = await import("./diagnostics.ts");
  const error = Object.assign(new Error("上游失败 INTERNAL_EXCEPTION /private/test"), { code: "IFGO_TEST_UPSTREAM_ERROR" });
  const plan = parseIfgoPlan({ steps: [{ id: "agenda", tool: "agenda", input: { date: "2026-12-11" } }] });
  const results = [];
  await runIfgoPlan(plan, {
    query: "今天的日程", today: "2026-12-11", now: Date.parse("2026-12-11"), data: MOCK_DATA,
    signal: new AbortController().signal, read: async () => { throw error; },
    onError: (tool, problem) => reportPilotError(`ifgo.${tool}`, problem),
  }, (_id, result) => results.push(result));
  assert.deepEqual(results, [{ status: "error", tool: "agenda", reason: "暂时无法读取" }]);
  assert.equal(diagnosticsSnapshot().at(-1).code, error.code);
  assert.equal(campusFailureText(error, "请重试"), "请重试");
});

test("IFGO can create a follow-up draft after a campus event and rejects invented tool data", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const date = "2026-12-15";
  const plan = parseIfgoPlan({
    steps: [
      { id: "a", tool: "agenda", input: { kinds: ["exam"], date, from: "09:00", until: "17:00" } },
      { id: "b", tool: "pick", input: { options: { step: "a", field: "events" } } },
      { id: "c", tool: "calendar", input: { after: { step: "b", field: "slot" }, delay: 15, duration: 30, title: "复盘" } },
      { id: "d", tool: "calendar", input: { title: "猜的", slot: { date, start: "10:00", end: "11:00" } } },
      { id: "e", tool: "recharge", input: { quote: "圈存500元" } },
      { id: "f", tool: "card.recharge", input: {} },
    ], show: ["c", "d", "e", "f"],
  });
  assert.deepEqual(plan.show, ["c", "d", "e"]);
  const result = {};
  await runIfgoPlan(plan, { query: "第一门考试结束15分钟后记30分钟复盘", today: "2026-12-11", now: Date.parse("2026-12-11"),
    data: MOCK_DATA, signal: new AbortController().signal, read: async method => {
      assert.equal(method, "info.exams");
      return [{ courseName: "示例考试", date, startTime: "10:00", endTime: "12:00", location: "一教101" }];
    } }, (id, card) => { result[id] = card; });
  assert.equal(result.c.card.intent.start, "12:15");
  assert.equal(result.c.card.intent.end, "12:45");
  assert.equal(result.d.status, "error");
  assert.equal(result.e.status, "error");
});

test("single-course homework stays in assignments while mixed requests stay in the planner", async () => {
  const { parseEverydayIntent, isDirectHomeworkRequest } = await import("./everydayIntent.ts");
  const today = "2026-12-11";
  const single = "去看看dsa作业";
  const intent = parseEverydayIntent(single, today);
  assert.equal(intent?.view, "deadlines");
  assert.equal(intent?.courseTopic, "dsa");
  assert.equal(isDirectHomeworkRequest(single, intent), true);
  const mixed = single + "，顺便圈存20元";
  assert.equal(isDirectHomeworkRequest(mixed, parseEverydayIntent(mixed, today)), false);
  assert.equal(parseEverydayIntent("看看数据结构的作业附件", today)?.view, "files");
});

test("a library calendar draft waits for a confirmed seat and independent work stays visible", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const query = "给校园卡充20块钱，然后预约一个明天早上文正馆二楼的座位，顺便记录这个日程";
  const plan = parseIfgoPlan({ s: [
    ["recharge", { quote: "给校园卡充20块钱" }],
    ["seat", { quote: "预约一个明天早上文正馆二楼的座位", part: "morning", from: "08:00", until: "12:00" }],
    ["calendar", { booking: "$b.booking", title: "图书馆预约" }],
  ], show: ["c"] });
  assert.deepEqual(plan.show, ["a", "b", "c"]);
  const env = { query, today: "2026-12-11", now: Date.parse("2026-12-11T19:00:00+08:00"), data: MOCK_DATA,
    signal: new AbortController().signal, read: async () => { throw Error("Drafts must not write"); } };
  const results = {};
  await runIfgoPlan(plan, env, (id, item) => { results[id] = item; });
  assert.equal(results.a.card.intent.amount, "20");
  assert.equal(results.b.card.intent.date, "2026-12-12");
  assert.equal(results.b.card.intent.visit.part, "morning");
  assert.equal(results.b.card.intent.visit.from, undefined);
  assert.equal(results.c.status, "waiting");
  const booking = { date: "2026-12-12", start: "08:00", end: "12:00", location: "北馆(李文正馆) · 二层 · A01" };
  await runIfgoPlan(plan, { ...env, bookings: { b: booking } }, (id, item) => { results[id] = item; });
  assert.deepEqual(results.c.card.intent, { kind: "calendar", title: "图书馆预约", ...booking, allDay: false });
});

test("explicit Xiaoda entry is a navigation target and does not consume compound campus requests", async () => {
  const { parseXiaodaEntry } = await import("./everydayIntent.ts");
  for (const query of ["看看清华智能体", "IFGO 打开清小搭", "我想看看清华大学智能体平台。", "show me Tsinghua AI agents"]) {
    assert.deepEqual(parseXiaodaEntry(query), { kind: "browse" }, query);
  }
  assert.deepEqual(parseXiaodaEntry("问清小搭：培养方案在哪？"), { kind: "ask", question: "培养方案在哪？" });
  assert.deepEqual(parseXiaodaEntry("ask Xiaoda"), { kind: "ask", question: "" });
  for (const query of ["看看清华智能体，顺便查余额", "看看清华智能体的最新公告", "智能体课程的最新通知"]) {
    assert.equal(parseXiaodaEntry(query), null, query);
  }
});

test("IFGO uses source-verified opening hours for a calendar draft without blocking an independent recharge", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { verifyPublishedHours } = await import("./ifgoKnowledgeLookup.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const query = "我想查询一下清芬园关门时间，然后明天定一个他开门时间的日程，然后给校园卡充值20";
  const date = "2026-12-12";
  const sources = [
    { title: "食堂", path: "/thubook/dining", anchor: "清芬园", excerpt: "# 清芬园 早餐 6:30 - 9:00 晚餐 17:00 - 19:00" },
    { title: "超市", path: "/thubook/market", anchor: "清芬店", excerpt: "# 清芬店 营业时间 8:30 - 23:30" },
  ];
  const modelEvidence = { venue: "清芬园", source: 0, opening: "6:30 - 9:00", closing: "17:00 - 19:00" };
  const verified = verifyPublishedHours(modelEvidence, date, sources);
  assert.ok(verified);
  assert.equal(verifyPublishedHours({ ...modelEvidence, source: 1 }, date, sources), undefined);
  assert.equal(verifyPublishedHours({ ...modelEvidence, opening: "7:00 - 9:00" }, date, sources), undefined);

  const plan = parseIfgoPlan({ s: [
    ["knowledge", { question: "清芬园关门时间", hoursOn: date }],
    ["calendar", { hours: "$a.hours", at: "opening", title: "清芬园开门" }],
    ["recharge", { quote: "给校园卡充值20" }],
  ], show: ["b", "c"] });
  assert.deepEqual(plan.show, ["a", "b", "c"]);
  const env = { query, today: "2026-12-11", now: Date.parse("2026-12-11T12:00Z"), data: MOCK_DATA,
    signal: new AbortController().signal, read: async () => assert.fail("drafts must neither write nor query the calendar"),
  };
  async function run(hours) {
    const cards = {};
    const order = [];
    let allowEvidence;
    const evidence = new Promise(resolve => { allowEvidence = resolve; });
    const flight = runIfgoPlan(plan, {
      ...env,
      lookupKnowledge: async (question, onDate) => {
        assert.equal(question, "清芬园关门时间");
        assert.equal(onDate, date);
        await evidence;
        return { sources, hours };
      },
    }, (id, result) => { order.push(id); cards[id] = result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, ["c"]);
    assert.equal(cards.c.card.intent.amount, "20");
    allowEvidence();
    await flight;
    return cards;
  }
  const ready = await run(verified.hours);
  assert.deepEqual(ready.b.card.intent, { kind: "calendar", title: "清芬园开门", date, start: "06:30", end: "07:00",
    location: "清芬园", allDay: false, publishedHours: true });
  assert.equal(ready.a.card.result.hours.closesAt, "19:00");
  const unverified = await run(undefined);
  assert.equal(unverified.b.status, "error");
  assert.equal(unverified.c.status, "ready");

  const older = parseIfgoPlan({ s: [
    ["knowledge", { question: "清芬园关门时间" }],
    ["calendar", { date, start: "$a.start", end: "$a.end" }],
  ] });
  assert.equal(older.steps[0].input.hoursOn, date);
  assert.equal(older.steps[1].input.hours, "$a.hours");
  assert.equal(older.steps[1].input.at, "opening");
});

test("IFGO calendar uses the same published interval shown in the answer", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { verifyPublishedHours } = await import("./ifgoKnowledgeLookup.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const date = "2026-12-11";
  const sources = [{ title: "食堂", anchor: "紫荆园", path: "/dining", excerpt:
    "# 紫荆园 早餐 6:30 - 9:00 午餐 11:00 - 13:00 晚餐 17:00 - 19:00" }];
  const evidence = { venue: "紫荆园", source: 0, opening: "6:30 - 9:00", closing: "17:00 - 19:00" };
  const result = verifyPublishedHours(evidence, date, sources, "午餐营业时间为 11:00 至 13:00。");
  assert.deepEqual(result.hours, { date, venue: "紫荆园", opensAt: "11:00", firstClosesAt: "13:00", closesAt: "13:00" });
  assert.equal(verifyPublishedHours(evidence, date, sources, "午餐营业时间为 10:00–12:00。"), undefined);

  const collect = async (extra = {}) => {
    const plan = parseIfgoPlan({ s: [
      ["knowledge", { question: "紫荆园午餐营业时间", hoursOn: date }],
      ["calendar", { hours: "$a.hours", at: "opening", title: "去吃饭", ...extra }],
    ] });
    const cards = {};
    await runIfgoPlan(plan, {
      query: "查紫荆园午餐营业时间，然后加日程去吃饭", today: date, now: Date.parse(date),
      data: MOCK_DATA, signal: new AbortController().signal,
      lookupKnowledge: async () => ({ sources, hours: result.hours }),
      read: async () => assert.fail("a calendar draft must not make a write"),
    }, (id, card) => { cards[id] = card; });
    return cards.b;
  };
  assert.deepEqual((await collect()).card.intent, {
    kind: "calendar", title: "去吃饭", date, start: "11:00", end: "11:30",
    location: "紫荆园", allDay: false, publishedHours: true,
  });
  assert.equal((await collect({ duration: 180 })).status, "error");
});

test("campus refresh recognizes a fresh empty timetable or course list despite other failures", async () => {
  const { campusSnapshotHasFreshData, mapSnapshot } = await import("./realData.ts");
  const emptyWeek = { ok: true, schedule: [], errors: { courses: "LEARN_SESSION_UNAVAILABLE" } };
  assert.equal(campusSnapshotHasFreshData(emptyWeek), true);
  assert.equal(mapSnapshot(emptyWeek).sessionOk, true);
  assert.equal(campusSnapshotHasFreshData({ ok: true, courses: [], errors: { user: "AUTH_PROBE_UNAVAILABLE" } }), true);
  assert.equal(campusSnapshotHasFreshData({ ok: true, courses: [{ id: "cached" }], staleLearn: true,
    schedule: [], errors: { courses: "LEARN_SESSION_UNAVAILABLE", schedule: "NETWORK_REQUEST_FAILED" } }), false);
  assert.equal(campusSnapshotHasFreshData({ ok: false, schedule: [] }), false);
});

test("IFGO laundry reads use the device catalog, preserve floors and keep both wings of a shorthand building", async () => {
  const { parseIfgoPlan, runIfgoPlan } = await import("./ifgoPlan.ts");
  const { namedWasherKind, resolveNamedWasherBuilding, washerBuildingMatches, washerReportStale, washerTypeMatches } = await import("./washerData.ts");
  const { MOCK_DATA } = await import("./pilotData.ts");
  const east = { id: "east", name: "南区14号楼东", provider: "jieli" };
  const west = { id: "west", name: "南区14号楼西", provider: "jieli" };
  const adjacent = { id: "other", name: "南区140号楼" };
  const another = { id: "south13", name: "南区13号楼" };
  const groups = [{ name: "南区宿舍", buildings: [east, west, adjacent, another] }];
  assert.equal(namedWasherKind("看看南13的洗衣机"), "washer");
  assert.equal(namedWasherKind("南13 附近的洗衣店"), undefined);
  assert.deepEqual(resolveNamedWasherBuilding(groups, "看看南区十三号楼的三层滚筒"), { building: "南13", floor: 3 });
  assert.deepEqual(resolveNamedWasherBuilding(groups, "查南１４西楼的三层烘干机"), { building: "南14西", floor: 3 });
  assert.deepEqual(resolveNamedWasherBuilding(groups, "南13楼的洗衣机"), { building: "南13", floor: undefined });
  assert.equal(resolveNamedWasherBuilding(groups, "看看南99的洗衣机"), undefined);
  assert.equal(resolveNamedWasherBuilding(groups, "南13和南14的洗衣机"), undefined);
  assert.deepEqual(washerBuildingMatches(groups, "南14"), [east, west]);
  assert.deepEqual(washerBuildingMatches(groups, "南14西楼"), [west]);
  assert.deepEqual(washerBuildingMatches(groups, "南99", east), []);
  const supportingDevice = { type: "烘干机", status: "idle", updateTime: "2025-08-31" };
  assert.equal(washerTypeMatches(supportingDevice, "washer"), false);
  assert.equal(washerReportStale(supportingDevice.updateTime, Date.parse("2026-12-11")), true);
  const plan = parseIfgoPlan({ s: [["washers", { building: "南14", floor: 3, kind: "washer" }]] });
  const calls = [], result = {};
  await runIfgoPlan(plan, {
    query: "查一下南14三楼洗衣机", today: "2026-12-11", now: Date.parse("2026-12-11"), data: MOCK_DATA,
    signal: new AbortController().signal,
    read: () => assert.fail("laundry status must not use the authenticated campus call"),
    readWashers: async (target, options) => {
      calls.push(target?.id ?? "catalog");
      if (options?.catalog) return { groups };
      if (target.id === "west") throw Error("provider error");
      return { rooms: [{ floor: "二层", washers: [{ type: "洗衣机" }] }, { floor: "三层", washers: [supportingDevice] }] };
    },
  }, (id, row) => { result[id] = row; });
  assert.deepEqual(calls, ["catalog", "east", "west"]);
  assert.equal(result.a.card.device, "washer");
  assert.deepEqual(result.a.card.sections[0].rooms, [{ floor: "三层", washers: [supportingDevice] }]);
  assert.equal(result.a.card.sections[1].failed, true);
});

test("washer directory resolves numbered units, campus shorthand and records from multiple providers", async () => {
  const { resolveNamedWasherBuilding, washerBuildingMatches, washerFloorMatches } = await import("./washerData.ts");
  const second = { id: "8-2", name: "紫荆8号楼2单元" };
  const third = { id: "8-3", name: "紫荆8号楼3单元" };
  const ten = { id: "10", name: "紫荆10号楼" };
  const nearby = { id: "80", name: "紫荆80号楼" };
  const base = { id: "s10", name: "南区10号楼", provider: "jieli" };
  const wing = { id: "s10n", name: "南区10号楼北", provider: "jieli" };
  const otherProvider = { id: "s10", name: "清华大学南区10号楼", provider: "haile" };
  const onFloor = { id: "chem2", name: "清华大学化学系2层", provider: "haile" };
  const groups = [
    { name: "紫荆公寓", buildings: [second, third, ten, nearby] },
    { name: "南区宿舍", buildings: [base, wing] },
    { name: "海乐生活", buildings: [otherProvider, onFloor] },
  ];
  assert.deepEqual(washerBuildingMatches(groups, "紫荆8"), [second, third]);
  assert.deepEqual(washerBuildingMatches(groups, "紫荆8号楼2单元"), [second]);
  assert.deepEqual(washerBuildingMatches(groups, "紫十"), [ten]);
  assert.deepEqual(washerBuildingMatches(groups, "南10"), [base, wing, otherProvider]);
  assert.deepEqual(washerBuildingMatches(groups, "南10北楼"), [wing]);
  assert.deepEqual(washerBuildingMatches(groups, "化学系二层"), [onFloor]);
  assert.deepEqual(resolveNamedWasherBuilding(groups, "看看紫八二单元三楼的洗衣机"),
    { building: "紫荆8号楼2单元", floor: 3 });
  assert.equal(resolveNamedWasherBuilding(groups, "看看紫八一单元的洗衣机"), undefined);
  assert.equal(resolveNamedWasherBuilding(groups, "看看紫8二单元和紫8三单元的洗衣机"), undefined);
  assert.equal(washerFloorMatches({ floor: "海乐生活" }, 2, onFloor), true);
  assert.equal(washerFloorMatches({ floor: "海乐生活" }, 3, onFloor), false);
});
