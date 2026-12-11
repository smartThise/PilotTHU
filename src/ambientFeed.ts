import {
  computeBalanceUrgency,
  computeDeadlineUrgency,
  type AmbientCandidate,
} from "@pilotthu/brain";
import type { DomainStore } from "./domains.ts";
import { sortHomeworks, type PilotData } from "./pilotData.ts";

export interface WasherAmbientSummary {
  building: string;
  idle: number;
  total: number;
  provider?: string;
}

function formatDeadlinePhrase(hoursLeft: number, fallback: string): string {
  if (!Number.isFinite(hoursLeft)) return fallback ? `${fallback} 截止` : "待提交";
  if (hoursLeft < 0) {
    const past = Math.abs(hoursLeft);
    return past < 24 ? `已过截止 ${Math.max(1, Math.round(past))} 小时` : `已过截止 ${Math.round(past / 24)} 天`;
  }
  if (hoursLeft < 1) return `剩 ${Math.max(5, Math.round(hoursLeft * 60))} 分钟截止`;
  if (hoursLeft < 24) return `剩 ${Math.round(hoursLeft)} 小时截止`;
  if (hoursLeft < 48) return "明天截止";
  const days = Math.round(hoursLeft / 24);
  return `${days} 天后截止`;
}

function shortTimeStart(raw?: string): string {
  if (!raw) return "";
  const m = raw.match(/\b\d{1,2}:\d{2}\b/);
  return m ? m[0] : raw.trim().slice(0, 8);
}

const DAY_PREFIX = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/** 提取真机电费数值（字段命名随学校接口略有波动，仅在解析为有限数字时采用） */
function readElecBalance(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const m = raw.match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["remainder", "balance", "eleRemainder", "quantity", "value", "left"]) {
      const n = readElecBalance(o[k]);
      if (n !== null) return n;
    }
  }
  return null;
}

/**
 * 从当前 PilotData 与已连通的只读校园域汇总动态弹幕候选池。
 * 真机模式下严格只使用真实字段，绝不编造楼栋、房间号、余额或空闲台数；
 * 离线演示模式下与 mockData 同口径补入标明「示例状态」的洗衣机、空教室、余电与座位候选。
 */
export function buildAmbientCandidates(
  data: PilotData,
  domainStore: DomainStore,
  washer: WasherAmbientSummary | null,
  now = new Date(),
): AmbientCandidate[] {
  const out: AmbientCandidate[] = [];
  const seenText = new Set<string>();
  const push = (c: AmbientCandidate) => {
    const text = c.text.replace(/\s*\u00b7\s*/g, ", ").replace(/\s+/g, " ").trim();
    if (!text || seenText.has(text)) return;
    seenText.add(text);
    out.push({ ...c, text });
  };

  const isReal = data.source === "real";
  const todayIdx = (now.getDay() + 6) % 7;

  /* 1. 未交作业截止 */
  const pending = sortHomeworks(data.homeworks.filter((h) => !h.submitted));
  for (const hw of pending.slice(0, 6)) {
    const urgency = computeDeadlineUrgency(hw.hoursLeft, hw.submitted);
    push({
      id: `amb:hw:${hw.ref.id}`,
      targetId: `homework:${hw.ref.id}`,
      category: "deadline",
      text: `${hw.ref.label} ${formatDeadlinePhrase(hw.hoursLeft, hw.deadline)}`,
      detail: `${hw.course.label}, 截止 ${hw.deadline}`,
      urgency,
      prior: 0.56,
      keywords: [hw.course.label, "作业", "截止"],
    });
  }

  /* 2. 近期课程（时间 + 地点）与「前往 xxx」寻迹入口 */
  const seenLoc = new Set<string>();
  const seenCourseSlot = new Set<string>();
  const orderedSlots = [...data.schedule.slots].sort((a, b) => {
    const da = (a.day - todayIdx + 7) % 7;
    const db = (b.day - todayIdx + 7) % 7;
    return da - db || a.start - b.start;
  });
  for (const s of orderedSlots) {
    const deltaDays = (s.day - todayIdx + 7) % 7;
    const startClock = shortTimeStart(s.time) || `第${s.start}大节`;
    const loc = (s.location ?? "").trim();
    const slotKey = `${s.title}|${startClock}|${loc}`;
    if (!seenCourseSlot.has(slotKey) && seenCourseSlot.size < 4) {
      seenCourseSlot.add(slotKey);
      const dayText = deltaDays === 0 ? "今天" : deltaDays === 1 ? "明天" : (DAY_PREFIX[s.day] ?? "");
      const urgency = deltaDays === 0 ? 0.75 : deltaDays === 1 ? 0.54 : 0.32;
      const targetId = s.ref ? `${s.ref.kind}:${s.ref.id}` : "schedule:today";
      push({
        id: `amb:cls:${s.day}:${s.start}:${s.title}`,
        targetId,
        category: "class",
        text: [s.title, dayText, startClock, loc].filter(Boolean).join(" "),
        detail: s.time ? `上课时间 ${s.time}` : "打开课表与课程",
        urgency,
        prior: 0.52,
        keywords: [s.title, loc, "课表", "上课"],
      });
    }
    if (loc && !seenLoc.has(loc) && seenLoc.size < 2) {
      const isFirstLoc = seenLoc.size === 0;
      seenLoc.add(loc);
      const urgency = deltaDays === 0 ? 0.72 : deltaDays === 1 ? 0.5 : isFirstLoc ? 0.44 : 0.3;
      push({
        id: `amb:route:${loc}`,
        targetId: "hub:trace",
        category: "route",
        text: `前往 ${loc}`,
        detail: `${s.title} ${startClock}, 在寻迹中查看路线`,
        urgency,
        prior: 0.52,
        keywords: [loc, s.title, "前往", "导航", "寻迹"],
      });
    }
  }

  /* 3. 校园卡余额（仅在真实拉到余额时展示，绝不把未连通的默认值 0 当紧急提醒） */
  if (data.card && data.card.loaded !== false && Number.isFinite(data.card.balance)) {
    const bal = data.card.balance;
    const urgency = computeBalanceUrgency(bal);
    push({
      id: "amb:card:balance",
      targetId: `card:${data.card.ref.id}`,
      category: "balance",
      text: `校园卡余额 ¥${bal.toFixed(2)}`,
      detail: bal < 30 ? "余额偏低, 点击查看流水" : "查看余额趋势与近期消费",
      urgency,
      prior: 0.46,
      keywords: ["校园卡", "饭卡", "余额"],
    });
  }

  /* 4. 洗衣机余位（真机走公开接口实时数，无楼栋缓存时只给诚实入口；演示标注示例状态） */
  if (washer && washer.total > 0) {
    push({
      id: "amb:washer:live",
      targetId: "hub:washer",
      category: "washer",
      text: washer.idle > 0 ? `${washer.building} ${washer.idle} 台洗衣机空闲` : `${washer.building} 洗衣机当前全忙`,
      detail: `共 ${washer.total} 台设备, 点击查看楼层余时`,
      urgency: washer.idle > 0 ? 0.44 : 0.26,
      prior: 0.44,
      keywords: ["洗衣机", "宿舍", "烘干", washer.building],
    });
  } else if (!isReal) {
    push({
      id: "amb:washer:demo",
      targetId: "hub:washer",
      category: "washer",
      text: "紫荆 2 号楼 3 台洗衣机空闲",
      detail: "示例状态, 点击查看各楼层设备余时",
      urgency: 0.44,
      prior: 0.45,
      keywords: ["洗衣机", "宿舍", "紫荆"],
    });
  } else {
    push({
      id: "amb:washer:entry",
      targetId: "hub:washer",
      category: "washer",
      text: "查看宿舍洗衣机空闲",
      detail: "公开实时余位, 点击选择楼栋",
      urgency: 0.3,
      prior: 0.38,
      keywords: ["洗衣机", "宿舍", "烘干"],
    });
  }

  /* 5. 空教室 */
  const clsEntry = domainStore["hub:classrooms"];
  const clsRows = clsEntry?.status === "ready" && Array.isArray(clsEntry.data) ? clsEntry.data : [];
  if (clsRows.length > 0) {
    const names = clsRows
      .slice(0, 2)
      .map((r) => (r && typeof r === "object" ? String((r as { name?: unknown; building?: unknown }).name ?? (r as { building?: unknown }).building ?? "") : String(r ?? "")))
      .filter(Boolean);
    push({
      id: "amb:classroom:live",
      targetId: "hub:classrooms",
      category: "classroom",
      text: names.length > 0 ? `${names.join("、")} 空教室占用表` : "查看教学楼空教室",
      detail: `已连通 ${clsRows.length} 栋教学楼`,
      urgency: 0.36,
      prior: 0.42,
      keywords: ["空教室", "自习", "教学楼"],
    });
  } else if (!isReal) {
    push({
      id: "amb:classroom:demo",
      targetId: "hub:classrooms",
      category: "classroom",
      text: "六教 6A201 等 6 间空教室空闲",
      detail: "示例状态, 点击查看全校教学楼占用表",
      urgency: 0.42,
      prior: 0.44,
      keywords: ["空教室", "自习", "六教"],
    });
  } else {
    push({
      id: "amb:classroom:entry",
      targetId: "hub:classrooms",
      category: "classroom",
      text: "查询当前节次空教室",
      detail: "按教学楼查看今日占用情况",
      urgency: 0.3,
      prior: 0.4,
      keywords: ["空教室", "自习", "教学楼"],
    });
  }

  /* 6. 宿舍电费 */
  const dormData = domainStore["hub:dorm"]?.status === "ready" ? (domainStore["hub:dorm"]?.data as { remainder?: unknown } | undefined) : undefined;
  const elec = readElecBalance(dormData?.remainder);
  if (elec !== null) {
    push({
      id: "amb:dorm:elec",
      targetId: "hub:dorm",
      category: "balance",
      text: `宿舍余电 ${elec.toFixed(1)} 度`,
      detail: elec < 20 ? "电量偏低, 注意购电" : "查看购电记录与卫生分",
      urgency: elec < 15 ? 0.84 : elec < 30 ? 0.56 : 0.24,
      prior: 0.38,
      keywords: ["电费", "宿舍", "电量"],
    });
  } else if (!isReal) {
    push({
      id: "amb:dorm:demo",
      targetId: "hub:dorm",
      category: "service",
      text: "宿舍余电 42.6 度",
      detail: "示例状态, 点击查看电费与卫生",
      urgency: 0.24,
      prior: 0.35,
      keywords: ["电费", "宿舍"],
    });
  }

  /* 7. 未读课程公告 */
  for (const c of data.courses) {
    const unread = (c.noticeItems ?? []).filter((n) => n.unread).slice(0, 1);
    for (const n of unread) {
      if (!n.ref) continue;
      push({
        id: `amb:notice:${n.id}`,
        targetId: `notice:${n.ref.id}`,
        category: "notice",
        text: `${c.ref.label} ${n.title}`,
        detail: `${n.meta}, 未读课程公告`,
        urgency: 0.4,
        prior: 0.38,
        keywords: [c.ref.label, "公告", "通知"],
      });
    }
  }

  /* 8. 课程入口与近期云盘课件 */
  for (const c of data.courses.slice(0, 4)) {
    push({
      id: `amb:course:${c.ref.id}`,
      targetId: `course:${c.ref.id}`,
      category: "course",
      text: `${c.ref.label} ${c.location}`,
      detail: `${c.files} 份课件, ${c.notices} 条公告`,
      urgency: 0.2,
      prior: 0.34,
      keywords: [c.ref.label, c.location, "课程"],
    });
  }
  if (!isReal) {
    for (const ch of data.cloud.children.slice(0, 3)) {
      push({
        id: `amb:cloud:${ch.id}`,
        targetId: `cloud_node:${ch.ref.id}`,
        category: "cloud",
        text: ch.title,
        detail: `清华云盘, ${ch.meta}`,
        urgency: 0.22,
        prior: 0.34,
        keywords: [ch.title, "云盘", "课件"],
      });
    }
  }

  /* 9. 其余高频生活/学业入口（参与同一学习池竞争，按点击习惯自然升沉） */
  push({
    id: "amb:svc:bookings",
    targetId: "hub:bookings",
    category: "service",
    text: isReal ? "图书馆座位与研讨间预约" : "北馆三层研讨间可预约",
    detail: isReal ? "查看我的预约与空间余位" : "示例状态, 查看座位与研讨间",
    urgency: 0.24,
    prior: 0.36,
    keywords: ["图书馆", "座位", "预约"],
  });
  push({
    id: "amb:svc:exams",
    targetId: "hub:exams",
    category: "exam",
    text: "考试安排与考场倒计时",
    detail: "查看近期考试时间与地点",
    urgency: 0.28,
    prior: 0.36,
    keywords: ["考试", "期末", "考场"],
  });
  push({
    id: "amb:svc:homeworks",
    targetId: "hub:homeworks",
    category: "deadline",
    text: pending.length > 0 ? `共 ${pending.length} 项待交作业总览` : "全部作业已清空",
    detail: "按课程与状态筛选",
    urgency: pending.length >= 3 ? 0.5 : 0.24,
    prior: 0.38,
    keywords: ["作业", "待交", "ddl"],
  });
  push({
    id: "amb:svc:schedule",
    targetId: "schedule:today",
    category: "class",
    text: "本周六大节课表",
    detail: data.schedule.next ? `下一节 ${data.schedule.next}` : "查看完整周课表",
    urgency: 0.22,
    prior: 0.34,
    keywords: ["课表", "日程"],
  });
  push({
    id: "amb:svc:cloud",
    targetId: "hub:cloud_repos",
    category: "cloud",
    text: "清华云盘",
    detail: "浏览全部资料库",
    urgency: 0.16,
    prior: 0.3,
    keywords: ["云盘", "资料"],
  });
  push({
    id: "amb:svc:report",
    targetId: "hub:report",
    category: "service",
    text: "成绩单与 GPA",
    detail: "按学期查看绩点与学分",
    urgency: 0.14,
    prior: 0.28,
    keywords: ["成绩", "gpa"],
  });
  push({
    id: "amb:svc:exthw",
    targetId: "hub:exthw",
    category: "deadline",
    text: "雨课堂与 OJ 作业",
    detail: "外部作业源汇总",
    urgency: 0.2,
    prior: 0.28,
    keywords: ["雨课堂", "oj"],
  });
  push({
    id: "amb:svc:news",
    targetId: "hub:news",
    category: "notice",
    text: "校园新闻与教务公告",
    detail: "信息门户最新通知",
    urgency: 0.14,
    prior: 0.26,
    keywords: ["新闻", "公告"],
  });

  return out;
}
