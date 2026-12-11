import { pilotFetch } from "./diagnostics.ts";
import { formatCampusDateTime, ui } from "@pilotthu/gui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { campusDate, shiftCampusDate } from "./campusAgenda.ts";
import { AllowCampusWrite, campusCall, Picker, QueryStatus, useCampusQuery } from "./CampusControls.tsx";
import {
  activeLibraryArea as activeArea, libraryAreaArg, libraryAreaName as areaName, libraryAreaOptions as areaOptions,
  libraryDateLabel as dateLabel, librarySeatArgs, type LibraryArea as Area, type LibrarySeat as Seat,
} from "./libraryAreas.ts";
import { SportsSchedule, SportsRecords } from "./SportsReservations.tsx";
import "./reservations.css";

export type ReservationTab = "seats" | "rooms" | "spaces" | "sports";

const TABS: Record<ReservationTab, string> = {
  seats: "图书馆座位",
  rooms: "研讨间",
  spaces: "公共空间",
  sports: "体育场馆",
};

const OPERATIONS: Record<string, ReservationTab> = {
  "library.book": "seats",
  "library.cancel": "seats",
  "libroom.book": "rooms",
  "libroom.cancel": "rooms",
  "kongjian.book": "spaces",
  "kongjian.cancel": "spaces",
  "venue.jump": "sports",
  "venue.cancel": "sports",
};

export function reservationTabForOp(name: string) {
  return Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name] : undefined;
}

type ReservationAction = {
  method: string;
  args: unknown[];
  title: string;
  summary: string;
  cancel?: true;
  includeSelf?: true;
};

export interface BookingProps {
  revision: number;
  initialDate?: string;
  onRetry: () => void;
  onAction: (action: ReservationAction) => void;
  allowMutations: boolean;
}

function LibraryMap({ area, kind, label }: { area: number; kind: "floor" | "seat-free"; label: string }) {
  const [expanded, setExpanded] = useState(false);
  const [map, setMap] = useState<"failed" | string | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const abort = new AbortController();
    let image: string | undefined;
    setMap(null);
    void pilotFetch(`/__pilot/library/map?area=${area}&kind=${kind}`, { signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error("LIBRARY_MAP_UNAVAILABLE");
        return response.blob();
      }).then(blob => {
        if (abort.signal.aborted) return;
        image = URL.createObjectURL(blob);
        setMap(image);
      }).catch(() => { if (!abort.signal.aborted) setMap("failed"); });
    return () => { abort.abort(); if (image) URL.revokeObjectURL(image); };
  }, [area, kind, expanded]);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{ui(label)}</summary>
    {expanded && (map === "failed" ? <p className="pr-note">{ui("暂无校方分布图")}</p>
      : map ? <img src={map} alt={ui(label)} onError={() => setMap("failed")} /> : null)}
  </details>;
}

function LibrarySeats({ revision, onRetry, onAction, allowMutations }: BookingProps) {
  const [day, setDay] = useState<0 | 1>(0);
  const [libraryId, setLibrary] = useState(0);
  const [floorId, setFloor] = useState(0);
  const [sectionId, setSection] = useState(0);
  const [needle, setNeedle] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [powerOnly, setPowerOnly] = useState(false);
  const libraries = useCampusQuery<Area[]>("library.list", [], revision);
  const libraryList = libraries.state === "ready" ? libraries.value : [];
  const library = activeArea(libraryList, libraryId);
  const floors = useCampusQuery<Area[]>("library.floors", library ? [library.id, day] : null, revision);
  const floorList = floors.state === "ready" ? floors.value : [];
  const floor = activeArea(floorList, floorId);
  const sections = useCampusQuery<Area[]>(
    "library.sections", floor ? [libraryAreaArg(floor), day] : null, revision,
  );
  const sectionList = sections.state === "ready" ? sections.value : [];
  const section = activeArea(sectionList, sectionId);
  const seats = useCampusQuery<Seat[]>(
    "library.seats", section ? [libraryAreaArg(section), day] : null, revision,
  );
  const seatList = seats.state === "ready" ? seats.value : [];
  const visibleSeats = seatList.filter(seat =>
    (!freeOnly || seat.valid) && (!powerOnly || seat.hasPower) &&
    areaName(seat).toLowerCase().includes(needle.trim().toLowerCase()));
  const date = shiftCampusDate(campusDate(), day);
  const pending = [libraries, floors, sections, seats].find(query => query.state === "error" || query.state === "loading") ?? seats;

  return <>
    <div className="pr-pickers">
      <Picker label="预约日期" value={day} options={[0, 1].map(offset => ({
        value: offset,
        label: `${ui(offset === 0 ? "今天" : "明天")} · ${dateLabel(shiftCampusDate(campusDate(), offset))}`,
      }))} onChange={value => setDay(value === "1" ? 1 : 0)} />
      <Picker label="馆舍" value={library?.id ?? ""} options={areaOptions(libraryList)} onChange={value => {
        setLibrary(Number(value));
        setFloor(0);
        setSection(0);
      }} />
      <Picker label="楼层" value={floor?.id ?? ""} options={areaOptions(floorList)} onChange={value => {
        setFloor(Number(value));
        setSection(0);
      }} />
      <Picker label="区域" value={section?.id ?? ""} options={areaOptions(sectionList)} onChange={value => setSection(Number(value))} />
    </div>
    <QueryStatus query={pending} onRetry={onRetry} />
    {pending.state === "idle" && <p className="pr-note">{ui("该日期没有开放区域")}</p>}
    {seats.state === "ready" && section && <section className="pr-content" aria-label={ui("座位列表")}>
      <div className="pr-list-head">
        <div>
          <h2>{areaName(section)}</h2>
          <p>{ui("{available} 个空闲 / {total} 个座位", { available: seatList.filter(seat => seat.valid).length, total: seatList.length })}</p>
        </div>
        <div className="pr-filters">
          <input type="search" aria-label={ui("搜座位编号")} placeholder={ui("搜座位编号")} value={needle}
            onChange={event => setNeedle(event.target.value)} />
          <label><input type="checkbox" checked={freeOnly} onChange={event => setFreeOnly(event.target.checked)} />{ui("只看空闲")}</label>
          <label><input type="checkbox" checked={powerOnly} onChange={event => setPowerOnly(event.target.checked)} />{ui("有插座")}</label>
        </div>
      </div>
      <div className="pr-maps">
        <LibraryMap key={`seats:${section.id}`} area={section.id} kind="seat-free" label="座位分布图" />
        {floor && <LibraryMap key={`floor:${floor.id}`} area={floor.id} kind="floor" label="楼层平面图" />}
      </div>
      {visibleSeats.length ? <div className="pr-seats">{visibleSeats.map(seat => {
        const status = seat.valid ? "空闲" : seat.availability === "booked" ? "已预约" :
          seat.availability === "maintain" ? "维护中" : "不可预约";
        const choose = () => onAction({
          method: "library.book",
          args: [...librarySeatArgs(seat, section, day)],
          title: ui("确认预约座位"),
          summary: [dateLabel(date), library && areaName(library), floor && areaName(floor), areaName(section), areaName(seat)].filter(Boolean).join(" · "),
        });
        return <button key={seat.id} type="button" className="pr-seat" data-available={seat.valid}
          disabled={!seat.valid || !allowMutations} onClick={choose}>
          <strong>{areaName(seat)}</strong>
          <small>{ui(status)}{seat.hasPower ? ` · ${ui("有插座")}` : ""}</small>
        </button>;
      })}</div> : <p className="pr-note">{ui(seatList.length ? "没有符合筛选条件的座位" : "该区域暂无座位")}</p>}
    </section>}
  </>;
}

type RoomKind = { kindId: number; kindName: string };
type Room = {
  devId: number;
  devName: string;
  kindId: number;
  roomId: number;
  roomName: string;
  labName: string;
  openStart: string | null;
  openEnd: string | null;
  minMinute: number;
  maxMinute: number;
  minUser: number;
  maxUser: number;
  usage: Array<{ start: string; end: string }>;
};
type RoomMember = { id: number; label: string; department: string };

function dayMinutes(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 24 && minutes < 60 && (hours < 24 || minutes === 0) ? hours * 60 + minutes : NaN;
}

const campusClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function roomClock(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? campusClock.format(timestamp) : "";
}

function minuteLabel(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function roomTimes(room: Room, date: string) {
  const open = dayMinutes(room.openStart ?? "");
  const close = dayMinutes(room.openEnd ?? "");
  if (!(open < close)) return [];
  const occupied = room.usage.map(usage => [dayMinutes(roomClock(usage.start)), dayMinutes(roomClock(usage.end))] as const)
    .filter(([start, end]) => start < end).sort(([left], [right]) => left - right);
  const gaps: Array<[number, number]> = [];
  let boundary = open;
  for (const [start, end] of occupied) {
    if (end <= boundary || start >= close) continue;
    if (start > boundary) gaps.push([boundary, start]);
    boundary = Math.max(boundary, end);
  }
  if (boundary < close) gaps.push([boundary, close]);
  const now = new Date();
  const minimum = Math.max(5, room.minMinute);
  const maximum = room.maxMinute > 0 ? room.maxMinute : close - open;
  const elapsed = date === campusDate(now) ? dayMinutes(campusClock.format(now)) : -1;
  return gaps.flatMap(([from, until]) => {
    const times: Array<{ start: string; ends: string[] }> = [];
    for (let start = from; start + minimum <= until; start += 5) {
      if (start <= elapsed) continue;
      const ends: string[] = [];
      for (let end = start + minimum; end <= Math.min(until, start + maximum); end += 5) ends.push(minuteLabel(end));
      if (ends.length) times.push({ start: minuteLabel(start), ends });
    }
    return times;
  });
}

function RoomBooking({ room, date, revision, onAction, allowMutations }: BookingProps & { room: Room; date: string }) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [memberNeedle, setMemberNeedle] = useState("");
  const [search, setSearch] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<RoomMember[]>([]);
  const members = useCampusQuery<RoomMember[]>("libroom.fuzzyMember", search ? [search] : null, revision);
  const times = roomTimes(room, date);
  const time = times.find(time => time.start === start) ?? times[0];
  const finish = time?.ends.find(value => value === end) ?? time?.ends[0];
  const enoughMembers = selectedMembers.length + 1 >= Math.max(1, room.minUser);
  const memberLimit = room.maxUser > 0 && selectedMembers.length + 1 >= room.maxUser;

  if (!time || !finish) return <p className="pr-note">{ui("该房间没有可预约时段")}</p>;
  return <section className="pr-content">
    <h2>{room.roomName || room.devName}</h2>
    <div className="pr-pickers">
      <Picker label="开始时间" value={time.start} options={times.map(value => ({ value: value.start, label: value.start }))}
        onChange={value => { setStart(value); setEnd(""); }} />
      <Picker label="结束时间" value={finish} options={time.ends.map(value => ({ value, label: value }))} onChange={setEnd} />
    </div>
    {(room.maxUser !== 1 || room.minUser > 1) && <div className="pr-members">
      <p className="pr-note">{ui("预约包含本人，至少 {count} 人", { count: Math.max(1, room.minUser) })}</p>
      {selectedMembers.length > 0 && <ul className="pr-member-list">{selectedMembers.map(member => <li key={member.id}>
        {member.label} <button className="pilot-tool" onClick={() => setSelectedMembers(list => list.filter(item => item.id !== member.id))}>{ui("移除")}</button>
      </li>)}</ul>}
      {!memberLimit && <form className="pr-inline-form" onSubmit={event => {
        event.preventDefault();
        setSearch(memberNeedle.trim());
      }}>
        <input type="search" aria-label={ui("搜索成员姓名或学号")} placeholder={ui("搜索成员姓名或学号")} value={memberNeedle}
          onChange={event => { setMemberNeedle(event.target.value); setSearch(""); }} />
        <button className="pilot-tool" disabled={!memberNeedle.trim()}>{ui("搜索")}</button>
      </form>}
      {members.state === "loading" && <p className="pr-note" role="status">{ui("正在搜索…")}</p>}
      {members.state === "error" && <p className="pr-note">{ui("暂时无法搜索成员")}</p>}
      {members.state === "ready" && !memberLimit && <ul className="pr-member-list">
        {!members.value.length && <li>{ui("没有匹配的成员")}</li>}
        {members.value.filter(member => !selectedMembers.some(item => item.id === member.id)).map(member =>
          <li key={member.id}><span>{member.label}{member.department ? ` · ${member.department}` : ""}</span>
            <button className="pilot-tool" onClick={() => { setSelectedMembers(list => [...list, member]); setSearch(""); setMemberNeedle(""); }}>{ui("添加")}</button>
          </li>)}
      </ul>}
    </div>}
    <button className="pr-primary" disabled={!allowMutations || !enoughMembers} onClick={() => onAction({
      method: "libroom.book",
      args: [{ devId: room.devId, devName: room.devName, kindId: room.kindId, roomId: room.roomId }, `${date} ${time.start}:00`, `${date} ${finish}:00`, selectedMembers.map(member => member.id)],
      title: ui("确认预约研讨间"),
      summary: [dateLabel(date), `${time.start}–${finish}`, room.roomName || room.devName, ...selectedMembers.map(member => member.label)].join(" · "),
      includeSelf: true,
    })}>{ui("预约此时段")}</button>
  </section>;
}

function SeminarRooms(props: BookingProps) {
  const { revision, onRetry } = props;
  const today = campusDate();
  const [date, setDate] = useState(() => props.initialDate && props.initialDate >= today && props.initialDate <= shiftCampusDate(today, 4) ? props.initialDate : today);
  const [kindId, setKind] = useState("");
  const [roomId, setRoom] = useState("");
  const kinds = useCampusQuery<RoomKind[]>("libroom.list", [], revision);
  const kindList = kinds.state === "ready" ? kinds.value : [];
  const kind = kindList.find(value => String(value.kindId) === kindId) ?? kindList[0];
  const rooms = useCampusQuery<Room[]>("libroom.resources", kind ? [date.replaceAll("-", ""), kind.kindId] : null, revision);
  const roomList = rooms.state === "ready" ? rooms.value : [];
  const room = roomList.find(value => String(value.devId) === roomId);
  return <>
    <div className="pr-pickers">
      <Picker label="预约日期" value={date} options={Array.from({ length: 5 }, (_, day) => {
        const value = shiftCampusDate(today, day);
        return { value, label: dateLabel(value) };
      })} onChange={value => { setDate(value); setRoom(""); }} />
      <Picker label="房间类型" value={kind?.kindId ?? ""} options={kindList.map(value => ({ value: value.kindId, label: value.kindName }))}
        onChange={value => { setKind(value); setRoom(""); }} />
    </div>
    <QueryStatus query={kinds} empty={!kindList.length ? "暂无可查看的研讨间" : undefined} onRetry={onRetry} />
    <QueryStatus query={rooms} empty={!roomList.length ? "该日期没有开放房间" : undefined} onRetry={onRetry} />
    {roomList.length > 0 && <div className="pr-rooms">{roomList.map(item => {
      const canBook = roomTimes(item, date).length > 0;
      return <button key={item.devId} className="pr-room" aria-pressed={room?.devId === item.devId} disabled={!canBook}
        onClick={() => setRoom(String(item.devId))}>
        <strong>{item.roomName || item.devName}</strong>
        <small>{[item.labName, canBook ? `${item.openStart}–${item.openEnd}` : ui("无可预约时段")].filter(Boolean).join(" · ")}</small>
      </button>;
    })}</div>}
    {room && <RoomBooking key={`${date}:${room.devId}`} {...props} room={room} date={date} />}
  </>;
}

type SpaceOption = { id: string; name: string };
type SpaceSlot = { date: string; time: string; state: string; bookUrl?: string };
type SpacePage = {
  spaces: SpaceOption[];
  rooms: SpaceOption[];
  dates: string[];
  selectedRoom?: string;
  selectedDate?: string;
  slots: SpaceSlot[];
};

function SpaceBooking({ slot, location, onAction }: { slot: SpaceSlot; location: string; onAction: BookingProps["onAction"] }) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const read = (key: string) => String(values.get(key) ?? "").trim();
    onAction({
      method: "kongjian.book",
      args: [slot.bookUrl, { name: read("name"), sid: read("sid"), tel: read("tel"), other: read("other") }],
      title: ui("确认预约公共空间"),
      summary: [location, slot.date, slot.time].join(" · "),
    });
  };
  return <form className="pr-content" onSubmit={handleSubmit}>
    <h2>{slot.date} · {slot.time}</h2>
    <div className="pr-pickers">
      <label className="pr-field">{ui("姓名")}<input name="name" autoComplete="name" /></label>
      <label className="pr-field">{ui("学号")}<input name="sid" /></label>
      <label className="pr-field">{ui("联系电话")}<input name="tel" type="tel" autoComplete="tel" /></label>
      <label className="pr-field">{ui("使用用途")}<input name="other" required /></label>
    </div>
    <p className="pr-note">{ui("姓名、学号和电话留空时使用校方已有信息")}</p>
    <button className="pr-primary">{ui("核对预约")}</button>
  </form>;
}

function PublicSpaces({ revision, onRetry, onAction, allowMutations }: BookingProps) {
  const [spaceId, setSpace] = useState("");
  const [roomId, setRoom] = useState("");
  const [date, setDate] = useState("");
  const [slot, setSlot] = useState<SpaceSlot | null>(null);
  const catalog = useCampusQuery<SpacePage>("kongjian.page", [], revision);
  const selected = useCampusQuery<SpacePage>("kongjian.page", spaceId ? [{ spaceId, roomId: roomId || undefined, date: date || undefined }] : null, revision);
  const spaceList = catalog.state === "ready" ? catalog.value.spaces : [];
  const page = selected.state === "ready" ? selected.value : undefined;
  const options = (list: SpaceOption[]) => list.map(item => ({ value: item.id, label: item.name }));
  const location = [
    spaceList.find(item => item.id === spaceId)?.name,
    page?.rooms.find(item => item.id === (roomId || page.selectedRoom))?.name,
  ].filter(Boolean).join(" · ");
  return <>
    <div className="pr-pickers">
      <Picker label="公共空间" value={spaceId} options={options(spaceList)}
        onChange={value => { setSpace(value); setRoom(""); setDate(""); setSlot(null); }} />
      <Picker label="房间" value={roomId || page?.selectedRoom || ""} options={options(page?.rooms ?? [])}
        onChange={value => { setRoom(value); setDate(""); setSlot(null); }} />
      <Picker label="预约日期" value={date || page?.selectedDate || ""} options={(page?.dates ?? []).map(value => ({ value, label: value }))}
        onChange={value => { setDate(value); setSlot(null); }} />
    </div>
    <QueryStatus query={catalog} empty={!spaceList.length ? "暂无开放的公共空间" : undefined} onRetry={onRetry} />
    <QueryStatus query={selected} empty={!page?.slots.length ? "该日期暂无场次" : undefined} onRetry={onRetry} />
    {page && page.slots.length > 0 && <div className="pr-rooms">{page.slots.map((item, index) =>
      <button key={`${item.date}:${item.time}:${index}`} className="pr-room" aria-pressed={slot === item}
        disabled={!item.bookUrl || !allowMutations} onClick={() => setSlot(item)}>
        <strong>{item.time}</strong><small>{ui(item.state || (item.bookUrl ? "可预约" : "不可预约"))}</small>
      </button>)}</div>}
    {slot && allowMutations && page?.slots.includes(slot) &&
      <SpaceBooking key={slot.bookUrl} slot={slot} location={location} onAction={onAction} />}
  </>;
}

type RecordRow = { id: string; title: string; time: string; status?: string; cancelId?: string };

function localDateTime(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? formatCampusDateTime(timestamp) : value;
}

function ReservationRecords({ tab, revision, onRetry, onAction, allowMutations }: BookingProps & { tab: Exclude<ReservationTab, "sports"> }) {
  const method = tab === "seats" ? "library.records" : tab === "rooms" ? "libroom.records" : "kongjian.my";
  const query = useCampusQuery<Array<Record<string, string>>>(method, [], revision);
  const rows: RecordRow[] = query.state !== "ready" ? [] : query.value.map((record): RecordRow => {
    if (tab === "seats") return { id: record.id ?? "", title: record.pos || ui("图书馆座位"), time: record.time ?? "", status: record.status, cancelId: record.delId };
    if (tab === "rooms") return {
      id: record.uuid ?? "", title: record.devName || record.kindName || ui("研讨间预约"),
      time: [record.begin && localDateTime(record.begin), record.end && roomClock(record.end)].filter(Boolean).join("–"),
      cancelId: record.begin && Date.parse(record.begin) > Date.now() ? record.uuid : undefined,
    };
    return { id: `${record.space}:${record.time}`, title: record.space || ui("公共空间"), time: record.time ?? "", status: record.status, cancelId: record.cancelTarget };
  });
  const cancelMethod = tab === "seats" ? "library.cancel" : tab === "rooms" ? "libroom.cancel" : "kongjian.cancel";
  return <>
    <QueryStatus query={query} empty={!rows.length ? "暂无预约记录" : undefined} onRetry={onRetry} />
    {rows.length > 0 && <ul className="pr-records">{rows.map((row, index) => <li key={`${row.id}:${index}`}>
      <div><strong>{row.title}</strong><small>{[row.time, row.status && ui(row.status)].filter(Boolean).join(" · ")}</small></div>
      {row.cancelId && <button className="pilot-tool" disabled={!allowMutations} onClick={() => onAction({
        method: cancelMethod, args: [row.cancelId], title: ui("取消这条预约？"), summary: [row.title, row.time].filter(Boolean).join(" · "), cancel: true,
      })}>{ui("取消预约")}</button>}
    </li>)}</ul>}
  </>;
}

export function PilotReservations({ initialTab = "seats", initialRecords, connected, allowMutations, refreshKey, initialSport, initialDate, onNeedLogin }: {
  initialTab?: ReservationTab;
  initialRecords: boolean;
  connected: boolean;
  allowMutations: boolean;
  refreshKey: number;
  initialSport?: string;
  initialDate?: string;
  onNeedLogin: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [records, setRecords] = useState(initialRecords);
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<ReservationAction | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [pageAllowed, setPageAllowed] = useState(false);
  const canWrite = allowMutations || pageAllowed;
  const requestInFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const refresh = () => setReload(value => value + 1);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (action && connected && !element.open) element.showModal();
    if ((!action || !connected) && element.open) element.close();
  }, [action, connected]);

  const submit = async () => {
    if (!action || !connected || !canWrite || requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    const complete = async () => {
      try {
        const reply = await campusCall<unknown>(action.method, action.args, { confirm: true, includeSelf: action.includeSelf });
        if (reply.ok) {
          if (action.cancel) return ui("已取消预约");
          if (action.method === "kongjian.book" && reply.value !== "预约成功") return ui("已提交，请在预约记录中核对。");
          return ui("预约成功");
        }
        if (reply.code === "LIBROOM_MEMBER_REQUIRED") return ui("请刷新研讨间列表后再提交。");
      } catch { /* The request may already have reached the booking service. */ }
      return ui("暂未确认结果，请在预约记录中核对后再操作。");
    };
    try {
      setNotice(await complete());
      setRecords(true);
      setAction(null);
      refresh();
    } finally {
      setBusy(false);
      requestInFlight.current = false;
    }
  };

  const props: BookingProps = {
    revision: refreshKey + reload,
    initialDate,
    onRetry: refresh,
    allowMutations: canWrite,
    onAction: value => { setNotice(""); setAction(value); },
  };
  return <section className="pilot-reservations">
    <header className="pr-heading">
      <h1>{ui(tab === "sports" ? "体育场馆预约" : "校园预约")}</h1>
    </header>
    <nav className="pr-toolbar" aria-label={ui("预约类别")}>
      <div className="pr-tabs">{(Object.keys(TABS) as ReservationTab[]).map(value =>
        <button key={value} type="button" aria-pressed={tab === value} onClick={() => { setTab(value); setNotice(""); }}>
          {ui(TABS[value])}
        </button>)}</div>
      <button type="button" className="pilot-tool" onClick={() => { setRecords(value => !value); setNotice(""); }}>
        {ui(records ? "去预约" : "我的预约")}
      </button>
    </nav>
    {notice && <p role="status" className="pr-note pr-notice">{notice}</p>}
    {!connected ? <div className="pr-note">
      {ui("登录校园账号后查看预约")} <button type="button" className="pilot-tool" onClick={onNeedLogin}>{ui("登录")}</button>
    </div> : <>
      {!canWrite && <AllowCampusWrite scope="page" onAllow={() => setPageAllowed(true)} />}
      {tab === "sports" ? (records ? <SportsRecords {...props} /> : <SportsSchedule {...props} initialSport={initialSport} />)
        : records ? <ReservationRecords {...props} tab={tab} />
        : tab === "seats" ? <LibrarySeats {...props} />
        : tab === "rooms" ? <SeminarRooms {...props} />
        : <PublicSpaces {...props} />}
    </>}
    <dialog ref={dialog} className="pr-dialog" aria-labelledby="reservation-confirm-title"
      onCancel={event => { event.preventDefault(); if (!requestInFlight.current) setAction(null); }}>
      {action && <>
        <h2 id="reservation-confirm-title">{action.title}</h2>
        <p>{action.summary}</p>
        <div>
          <button type="button" className="pilot-tool" onClick={() => setAction(null)} disabled={busy} autoFocus>{ui("返回")}</button>
          <button type="button" className="pr-primary" disabled={busy || !canWrite} onClick={() => { void submit(); }}>
            {ui(busy ? "正在提交…" : action.cancel ? "确认取消" : "确认预约")}
          </button>
        </div>
      </>}
    </dialog>
  </section>;
}
