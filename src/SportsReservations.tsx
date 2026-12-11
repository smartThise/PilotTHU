import { getUiLocale, ui } from "@pilotthu/gui";
import { useEffect, useRef, useState } from "react";
import { campusDate, shiftCampusDate } from "./campusAgenda.ts";
import { CampusLink, Picker, QueryStatus, useCampusQuery } from "./CampusControls.tsx";
import type { BookingProps } from "./Reservations.tsx";

const SPORTS_HOME = "https://www.sports.tsinghua.edu.cn/venue/index.html";
const USES = {
  NORMAL: "普通预约",
  SPORT_GROUP: "团体包场",
  SPORT_PERSON: "个人预约",
} as const;
const SPORT_TERMS = [
  ["羽毛球", "badminton"], ["乒乓球", "ping pong", "table tennis", "兵乓球"],
  ["游泳", "swimming", "pool"], ["网球", "tennis"], ["篮球", "basketball"],
  ["足球", "football", "soccer"], ["排球", "volleyball"], ["健身", "gym", "fitness"],
];

export function sportSearchTerm(query: string) {
  const text = query.normalize("NFKC").toLowerCase();
  return SPORT_TERMS.find(terms => terms.some(term => text.includes(term)))?.[0] ??
    /气膜馆|西体|综体|北体/.exec(text)?.[0];
}

function venueSearchText(value: string) {
  return value.normalize("NFKC").toLowerCase().replaceAll("兵乓", "乒乓");
}

const TIMES = { all: "全天", am: "上午", pm: "下午", evening: "晚上" } as const;
type Use = keyof typeof USES;
type Period = keyof typeof TIMES;

type Scene = { uuid: string; sceneName: string; relatedType?: string | null };
type NamedSite = { uuid: string; siteName?: string | null };
type Facilities = { buildings: NamedSite[]; kinds: Array<{ uuid: string; devKindName?: string | null }>; uses: Use[] };
type Session = {
  uuid: string;
  beginTime: string;
  endTime: string;
  allowUserNum: number;
  resvUserNum: number;
  reserveStatus?: { reserveStatus?: string; reserveStatusReason?: string } | null;
  userFeeDetails?: { chargingUnitPrice?: number } | null;
};
type Site = NamedSite & {
  siteLocation?: { campusName?: string; buildingName?: string; location?: string } | null;
  sessionVo?: Session[] | null;
};
type Picked = { site: Site; session: Session };

function availability(session: Session) {
  const remaining = session.allowUserNum > 0 ? Math.max(0, session.allowUserNum - session.resvUserNum) : null;
  const status = session.reserveStatus?.reserveStatus;
  const available = (!status || status === "Y") && remaining !== 0;
  const label = available ? (remaining === null ? ui("可预约") : ui("余 {count}", { count: remaining }))
    : remaining === 0 ? ui("已约满") : ui(session.reserveStatus?.reserveStatusReason || "不可预约");
  return { available, label };
}

function price(session: Session) {
  const fen = session.userFeeDetails?.chargingUnitPrice;
  if (typeof fen !== "number" || !Number.isFinite(fen) || fen < 0) return "";
  return fen === 0 ? ui("免费") : new Intl.NumberFormat(getUiLocale(), { style: "currency", currency: "CNY" }).format(fen / 100);
}

function inPeriod(time: string, period: Period) {
  const hour = Number(time.slice(0, 2));
  return period === "all" || (period === "am" && hour < 12) || (period === "pm" && hour >= 12 && hour < 17) || (period === "evening" && hour >= 17);
}

function location(site: Site) {
  return [...new Set([site.siteLocation?.campusName, site.siteLocation?.buildingName, site.siteLocation?.location].filter(Boolean))].join(" · ");
}

function siteOptions(sites: NamedSite[]) {
  return sites.map(site => ({ value: site.uuid, label: site.siteName || ui("未命名场地") }));
}

export function SportsSchedule({ revision, onRetry, initialSport, initialDate }: BookingProps & { initialSport?: string }) {
  const [search, setSearch] = useState("");
  const [sceneId, setScene] = useState("");
  const [date, setDate] = useState(() => {
    const today = campusDate();
    return initialDate && initialDate >= today && initialDate <= shiftCampusDate(today, 6) ? initialDate : today;
  });
  const [buildingId, setBuilding] = useState("");
  const [roomId, setRoom] = useState("");
  const [device, setDevice] = useState("");
  const [use, setUse] = useState<Use | "">("");
  const [period, setPeriod] = useState<Period>("all");
  const [openOnly, setOpenOnly] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const scenes = useCampusQuery<Scene[]>("venue.scenes", [], revision);
  const sceneList = scenes.state === "ready" ? scenes.value : [];
  const input = venueSearchText(search.trim());
  const directMatches = sceneList.filter(item => venueSearchText(item.sceneName).includes(input));
  const alias = sportSearchTerm(search);
  const matches = directMatches.length || !alias ? directMatches : sceneList.filter(item => venueSearchText(item.sceneName).includes(alias));
  const scene = matches.find(item => item.uuid === sceneId) ??
    (initialSport && !input ? matches.find(item => venueSearchText(item.sceneName).includes(venueSearchText(initialSport))) : undefined) ??
    matches[0];
  const facets = useCampusQuery<Facilities>("venue.facets", scene ? [scene.uuid] : null, revision);
  const facilities = facets.state === "ready" ? facets.value : undefined;
  const building = facilities?.buildings.find(item => item.uuid === buildingId) ?? facilities?.buildings[0];
  const rooms = useCampusQuery<NamedSite[]>("venue.rooms", scene && building ? [building.uuid, scene.uuid] : null, revision);
  const roomList = rooms.state === "ready" ? rooms.value : [];
  const room = roomList.find(item => item.uuid === roomId);
  const kinds = facilities?.kinds ?? [];
  const selectedKind = kinds.find(item => item.uuid === device) ?? kinds[0];
  const uses: Use[] = facilities?.uses.length ? facilities.uses : ["SPORT_PERSON"];
  const useType = use && uses.includes(use) ? use : uses[0];
  const sites = useCampusQuery<Site[]>("venue.currentPage", scene && facilities ? [{
    sceneUuid: scene.uuid,
    reserveDate: date,
    classTypeUuid: room?.uuid ?? building?.uuid,
    classTypeEnum: room ? "ROOM" : "BUILDING",
    devKindUuid: selectedKind?.uuid,
    sceneUseType: useType,
    siteType: scene.relatedType || "DEV",
  }] : null, revision);
  const siteList = sites.state === "ready" ? sites.value : [];
  const blocks = siteList.map(site => ({
    site,
    sessions: (site.sessionVo ?? []).filter(session => inPeriod(session.beginTime, period) && (!openOnly || availability(session).available))
      .sort((a, b) => a.beginTime.localeCompare(b.beginTime)),
  })).filter(block => block.sessions.length);
  const selected = picked && siteList.some(site => site === picked.site) ? picked : null;
  const official = scene ? `${SPORTS_HOME}#/reserveList?uuid=${encodeURIComponent(scene.uuid)}` : SPORTS_HOME;

  useEffect(() => {
    const element = dialog.current;
    if (selected && element && !element.open) element.showModal();
    if (!selected && element?.open) element.close();
  }, [selected]);

  const changeScene = (value: string) => {
    setScene(value);
    setBuilding("");
    setRoom("");
    setDevice("");
    setUse("");
    setPicked(null);
  };
  const today = campusDate();
  return <>
    <div className="pr-pickers">
      <label className="pr-field">{ui("查找运动或场馆")}<input type="search" value={search} onChange={event => {
        setSearch(event.target.value);
        changeScene("");
      }} /></label>
      <Picker label="运动与场馆" value={scene?.uuid ?? ""} options={matches.map(item => ({ value: item.uuid, label: item.sceneName }))} onChange={changeScene} />
      <label className="pr-field">{ui("预约日期")}<input type="date" min={today} max={shiftCampusDate(today, 6)} value={date}
        onChange={event => {
          if (event.target.validity.valid && event.target.value) setDate(event.target.value);
        }} /></label>
    </div>
    {facilities && <div className="pr-pickers">
      {facilities.buildings.length > 0 && <Picker label="楼栋" value={building?.uuid ?? ""} options={siteOptions(facilities.buildings)}
        onChange={value => { setBuilding(value); setRoom(""); }} />}
      {roomList.length > 0 && <Picker label="房间" value={room?.uuid ?? "all"}
        options={[{ value: "all", label: ui("全部房间") }, ...siteOptions(roomList)]} onChange={setRoom} />}
      {kinds.length > 1 && <Picker label="场地类型" value={selectedKind?.uuid ?? ""} options={kinds.map(item => ({
        value: item.uuid, label: item.devKindName || ui("未命名场地"),
      }))} onChange={setDevice} />}
      {uses.length > 1 && <Picker label="预约类型" value={useType ?? ""} options={uses.map(item => ({ value: item, label: ui(USES[item]) }))}
        onChange={value => setUse(value as Use)} />}
    </div>}
    <QueryStatus query={scenes} onRetry={onRetry} empty={!matches.length ? "没有匹配的体育场馆" : undefined} />
    <QueryStatus query={facets} onRetry={onRetry} />
    {rooms.state === "error" && <QueryStatus query={rooms} onRetry={onRetry} error="暂时无法读取房间，仍可按楼栋查看" />}
    {sites.state === "ready" && siteList.length > 0 && <div className="pr-filters">
      <Picker label="时段" value={period} options={Object.entries(TIMES).map(([value, label]) => ({ value, label: ui(label) }))}
        onChange={value => setPeriod(value as Period)} />
      <label><input type="checkbox" checked={openOnly} onChange={event => setOpenOnly(event.target.checked)} />{ui("只看可预约")}</label>
    </div>}
    <QueryStatus query={sites} onRetry={onRetry} empty={!blocks.length ? (siteList.length ? "没有符合筛选条件的场次" : "该日期暂无场次") : undefined} />
    {blocks.map(({ site, sessions }) => <section className="pr-content" key={site.uuid}>
      <div className="pr-list-head">
        <h2>{site.siteName || ui("未命名场地")}</h2>
        {location(site) && <p>{location(site)}</p>}
      </div>
      <div className="pr-rooms">{sessions.map(session => {
        const status = availability(session);
        return <button key={session.uuid} type="button" className="pr-room" disabled={!status.available}
          data-available={status.available} onClick={() => setPicked({ site, session })}>
          <strong>{session.beginTime}–{session.endTime}</strong>
          <small>{[status.label, price(session)].filter(Boolean).join(" · ")}</small>
        </button>;
      })}</div>
    </section>)}
    <CampusLink className="pilot-tool pr-link" url={official}>{ui("打开官方订场页")} ↗</CampusLink>
    <dialog ref={dialog} className="pr-dialog" aria-labelledby="pr-sports-confirm"
      onCancel={event => { event.preventDefault(); setPicked(null); }}>
      {selected && <><h2 id="pr-sports-confirm">{selected.site.siteName || ui("场次详情")}</h2>
        <p>{[scene?.sceneName, date, `${selected.session.beginTime}–${selected.session.endTime}`, price(selected.session)].filter(Boolean).join(" · ")}</p>
        <p>{ui("校方页面会打开对应场馆，请选择同一日期和时段完成预约。")}</p>
        <div><button type="button" className="pilot-tool" onClick={() => setPicked(null)} autoFocus>{ui("返回")}</button>
          <CampusLink className="pr-primary pr-link" url={official}>{ui("前往官方预约")} ↗</CampusLink></div>
      </>}
    </dialog>
  </>;
}

type SportRecord = {
  uuid?: string;
  resvUuid?: string;
  sceneName?: string;
  siteName?: string;
  resvDate?: string | number;
  beginTime?: string;
  endTime?: string;
  statusName?: string;
  resvStatusName?: string;
  orderAmount?: number | string;
  canCancel?: boolean;
};

function recordDate(value: SportRecord["resvDate"]): string {
  const date = String(value ?? "");
  return /^\d{8}$/.test(date) ? date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3") : date;
}

export function SportsRecords({ revision, onRetry, allowMutations, onAction }: BookingProps) {
  const [page, setPage] = useState(1);
  const query = useCampusQuery<SportRecord[]>("venue.myRecords", [page], revision);
  const records = query.state === "ready" ? query.value : [];
  return <>
    <QueryStatus query={query} onRetry={onRetry} empty={!records.length ? "暂无预约记录" : undefined} />
    {records.length > 0 && <ul className="pr-records">{records.map((row, index) => {
      const id = row.resvUuid || row.uuid;
      const title = [row.sceneName, row.siteName].filter(Boolean).join(" · ") || ui("体育场馆预约");
      const day = recordDate(row.resvDate);
      const time = [row.beginTime, row.endTime].filter(Boolean).join("–");
      const status = row.resvStatusName || row.statusName || "";
      const start = Date.parse(`${day}T${row.beginTime || "23:59"}+08:00`);
      const cancellable = row.canCancel !== false && !/取消|结束|完成|失效|cancel|completed/i.test(status) &&
        (!Number.isFinite(start) || start > Date.now());
      return <li key={id || index}>
        <div><strong>{title}</strong><small>{[day, time, status && ui(status), row.orderAmount ? `¥${row.orderAmount}` : ""].filter(Boolean).join(" · ")}</small></div>
        {id && cancellable && <button type="button" className="pilot-tool" disabled={!allowMutations} onClick={() => onAction({
          method: "venue.cancel", args: [id], title: ui("取消这条预约？"), summary: [title, day, time].filter(Boolean).join(" · "), cancel: true,
        })}>{ui("取消预约")}</button>}
      </li>;
    })}</ul>}
    {(page > 1 || records.length === 10) && <div className="pr-paging">
      <button className="pilot-tool" disabled={page === 1} onClick={() => setPage(value => value - 1)}>{ui("上一页")}</button>
      <span>{ui("第 {page} 页", { page })}</span>
      <button className="pilot-tool" disabled={records.length < 10} onClick={() => setPage(value => value + 1)}>{ui("下一页")}</button>
    </div>}
  </>;
}
