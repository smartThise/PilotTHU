import { ui } from "@pilotthu/gui";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { campusDate, shiftCampusDate } from "./campusAgenda.ts";
import { AllowCampusWrite, CampusLink, Picker, QueryStatus, campusCall, useCampusQuery, type CampusQuery } from "./CampusControls.tsx";
import { libraryFloorNumber, libraryNames, validRechargeAmount, type CampusIntent, type CardChannel } from "./campusIntent.ts";
import { CARD_PORTAL, CARD_SESSION_HELP, inCampusCardBankWindow, requestCampusCardRecharge } from "./cardRecharge.ts";
import {
  libraryAreaArg, libraryAreaName, libraryAreaOptions, libraryDateLabel, librarySeatArgs,
  libraryVisitWindow, type LibraryArea, type LibraryBooking, type LibrarySeat, type LibraryWindow,
} from "./libraryAreas.ts";
import "./ifgoActions.css";

type ActionProps = {
  allowed: boolean;
  onBusy: (state: boolean) => void;
  onDone: (kind: CampusIntent["kind"]) => void;
  onBooked?: (booking: LibraryBooking) => void;
  onOpen: (records?: boolean) => void;
};

const CHANNELS: Record<CardChannel, string> = { alipay: "支付宝扫码", wechat: "微信扫码", bank: "绑定银行卡圈存" };

function IfgoRecharge({ intent, allowed, onBusy, onDone, onOpen }: ActionProps & { intent: Extract<CampusIntent, { kind: "recharge" }> }) {
  const [amountText, setAmount] = useState(intent.amount ?? "");
  const [channel, setChannel] = useState(intent.channel);
  const [result, setResult] = useState<"idle" | "busy" | "bank" | "qr" | "session" | "error">("idle");
  const [qr, setQr] = useState("");
  const flight = useRef(false);
  const amount = validRechargeAmount(amountText);
  const bankClosed = channel === "bank" && !inCampusCardBankWindow();
  const formatted = amount?.toFixed(2);

  const confirm = async () => {
    if (flight.current || result !== "idle" || !allowed || amount === undefined || !channel || bankClosed) return;
    flight.current = true;
    setResult("busy");
    onBusy(true);
    try {
      const reply = await requestCampusCardRecharge(amount, channel);
      if (!reply.ok || (channel !== "bank" && !reply.url)) {
        setResult(reply.code === "CARD_SESSION_REQUIRED" ? "session" : "error");
      } else if (channel === "bank") {
        setResult("bank");
        onDone("recharge");
      } else {
        setQr(reply.url!);
        setResult("qr");
      }
    } catch {
      setResult("error");
    } finally {
      flight.current = false;
      onBusy(false);
    }
  };

  return <>
    <h2>{ui("校园卡充值")}</h2>
    <div className="ifgo-action-fields">
      <label className="pr-field">{ui("充值金额（元）")}
        <input inputMode="decimal" value={amountText} onChange={event => setAmount(event.target.value)} disabled={result !== "idle"} />
      </label>
      {result === "idle" ? <Picker label="支付方式" value={channel} onChange={value => setChannel(value as CardChannel)}
        options={Object.entries(CHANNELS).map(([value, label]) => ({ value, label: ui(label) }))} />
        : <div className="pr-field">{ui("支付方式")}<strong>{channel && ui(CHANNELS[channel])}</strong></div>}
    </div>
    {result === "idle" && <p className="ifgo-action-note" role="status">
      {bankClosed ? ui("银行卡圈存开放时间为 06:00–20:40") : amount === undefined ? ui("请输入 10 至 5000 元的充值金额")
        : !channel ? ui("选择一种支付方式") : channel === "bank" ? ui("确认后将从绑定的银行卡扣款")
        : ui("扫码确认后完成支付")}
    </p>}
    {result === "bank" && <p className="ifgo-action-note" role="status">{ui("已提交圈存请求，正在刷新校园卡余额")}</p>}
    {result === "session" && <p className="ifgo-action-note" role="status">{ui(CARD_SESSION_HELP)}</p>}
    {result === "error" && <p className="ifgo-action-note" role="status">{ui("暂未确认充值结果，请先核对校园卡流水")}</p>}
    {result === "qr" && <div className="ifgo-action-qr">
      <QRCodeSVG value={qr} size={144} level="M" title={ui("校园卡支付二维码")} />
      <button type="button" className="pilot-tool" onClick={() => { onDone("recharge"); onOpen(); }}>{ui("已扫码支付，查看余额")}</button>
    </div>}
    <div className="ifgo-action-buttons">
      {result === "session" && <>
        <CampusLink url={CARD_PORTAL} className="pilot-tool">{ui("打开 WebVPN")}</CampusLink>
        <button type="button" className="pilot-tool" onClick={() => setResult("idle")}>{ui("返回充值")}</button>
      </>}
      {(result === "idle" || result === "busy") && <button type="button" className="pr-primary"
        disabled={!allowed || amount === undefined || !channel || bankClosed || result === "busy"} onClick={() => { void confirm(); }}>
        {ui(result === "busy" ? "正在提交…" : amount === undefined ? "确认充值" : channel === "bank" ? "确认扣款 {amount} 元" : "确认生成 {amount} 元支付码", { amount: formatted ?? "—" })}
      </button>}
      {result !== "qr" && <button type="button" className="pilot-tool" onClick={() => onOpen()} disabled={result === "busy"}>{ui("打开校园卡")}</button>}
    </div>
  </>;
}

type SeatTarget = { floor: LibraryArea; section: LibraryArea; seat: LibrarySeat };
const roomToken = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s|[-_]/g, "");
const areaToken = (value: string) => roomToken(value).replace(/[()（）]/g, "");
const floorToken = (value: string) => areaToken(value).replace(/楼/g, "层")
  .replace(/([1-9])层/g, (_, digit: string) => `${"零一二三四五六七八九"[Number(digit)]}层`);
function exactBranch(libraries: LibraryArea[], text: string) {
  const query = areaToken(text);
  const matches = libraries.flatMap(area => {
    const names = [...libraryNames(area.zhName), area.enName, ...area.zhName.split(/[()（）]/)].filter(Boolean) as string[];
    const length = Math.max(0, ...names.map(areaToken).filter(name => name.length > 1 && query.includes(name)).map(name => name.length));
    return length ? [{ area, length }] : [];
  }).sort((a, b) => b.length - a.length);
  return matches[0] && matches[0].length !== matches[1]?.length ? matches[0].area : undefined;
}

export async function warmLibrarySeat(intent: Extract<CampusIntent, { kind: "seat" }>, signal: AbortSignal) {
  if (intent.day === null) return;
  const libraries = await campusCall<LibraryArea[]>("library.list", [], { signal });
  if (!libraries.ok) return;
  const library = exactBranch(libraries.value.filter(item => item.valid), intent.query);
  if (library) await campusCall("library.floors", [library.id, intent.day], { signal });
}

async function libraryList<T>(method: string, args: unknown[], signal: AbortSignal): Promise<T[]> {
  const result = await campusCall<T[]>(method, args, { signal });
  if (!result.ok || !Array.isArray(result.value)) throw new Error("LIBRARY_LOOKUP_FAILED");
  return result.value;
}

function sectionHint(sections: LibraryArea[], query: string) {
  const full = areaToken(query);
  const short = /([A-Z])(?:阅览)?区/i.exec(query)?.[1]?.toLowerCase();
  return sections.find(section => full.includes(areaToken(section.zhName)) || (short && areaToken(section.zhName).startsWith(short)));
}

async function locateSeats(floors: LibraryArea[], day: 0 | 1, code: string, query: string, sectionId: number, signal: AbortSignal) {
  const targets: SeatTarget[] = [];
  const encoded = /^([a-z]+)f([g1-9])([a-z])\d+$/i.exec(roomToken(code));
  const encodedFloor = encoded && floors.find(floor => floorToken(floor.zhName).startsWith(
    encoded[2] === "g" ? "g层" : floorToken(`${encoded[2]}层`),
  ));
  for (const floor of (encodedFloor ? [encodedFloor, ...floors.filter(item => item.id !== encodedFloor.id)] : floors)) {
    signal.throwIfAborted();
    const areas = (await libraryList<LibraryArea>("library.sections", [libraryAreaArg(floor), day], signal)).filter(area => area.valid);
    const named = sectionId ? areas.find(area => area.id === sectionId) : sectionHint(areas, query);
    const encodedArea = encoded && floor.id === encodedFloor?.id && areas.find(area => areaToken(area.zhName).startsWith(encoded[3]!));
    const scoped = sectionId > 0 || /[A-Z](?:阅览)?区|连廊/i.test(query);
    const scopes = named ? [named] : scoped ? [] : encodedArea ? [encodedArea, ...areas.filter(area => area.id !== encodedArea.id)] : areas;
    for (const section of scopes) {
      if (sectionId && section.id !== sectionId) continue;
      signal.throwIfAborted();
      const seats = await libraryList<LibrarySeat>("library.seats", [libraryAreaArg(section), day], signal);
      const hits = seats.filter(seat => roomToken(seat.zhName) === roomToken(code));
      targets.push(...hits.map(seat => ({ floor, section, seat })));
      // The campus identifier encodes floor and section. A match in that scope needs only this one seat lookup.
      if (encodedArea && section.id === encodedArea.id && hits.length) return targets;
    }
  }
  return targets;
}

function useSeatTargets(floors: LibraryArea[], day: 0 | 1 | null, code: string, query: string, section: number, revision: number) {
  const scope = floors.length && day !== null && code ? JSON.stringify({ floors, day, code, query, section, revision }) : "";
  const [found, setFound] = useState<{ scope: string; query: CampusQuery<SeatTarget[]> }>();

  useEffect(() => {
    if (!scope) return;
    const input = JSON.parse(scope) as { floors: LibraryArea[]; day: 0 | 1; code: string; query: string; section: number };
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void locateSeats(input.floors, input.day, input.code, input.query, input.section, controller.signal).then(value => {
        if (!controller.signal.aborted) setFound({ scope, query: { state: "ready", value } });
      }).catch(() => {
        if (!controller.signal.aborted) setFound({ scope, query: { state: "error" } });
      });
    }, 420);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope]);

  return !scope ? { state: "idle" } as const : found?.scope === scope ? found.query : { state: "loading" } as const;
}

function IfgoSeat({ intent, allowed, onBusy, onDone, onBooked, onOpen }: ActionProps & { intent: Extract<CampusIntent, { kind: "seat" }> }) {
  const [libraryId, setLibrary] = useState(0);
  const [floorId, setFloor] = useState(0);
  const [sectionId, setSection] = useState(0);
  const [chosen, setChosen] = useState(0);
  const [date, setDate] = useState(intent.date);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<"idle" | "busy" | "done" | "error" | "date">("idle");
  const flight = useRef(false);
  const today = campusDate();
  const tomorrow = shiftCampusDate(today, 1);
  const day = date === today ? 0 : date === tomorrow ? 1 : null;
  const rooms = useCampusQuery<LibraryArea[]>("library.list", [], revision);
  const libraries = rooms.state === "ready" ? rooms.value.filter(item => item.valid) : [];
  const library = libraries.find(item => item.id === libraryId) ?? exactBranch(libraries, intent.query);
  const levels = useCampusQuery<LibraryArea[]>("library.floors", library && day !== null ? [library.id, day] : null, revision);
  const floors = levels.state === "ready" ? levels.value.filter(item => item.valid) : [];
  const requestedFloor = libraryFloorNumber(intent.query);
  const floor = floors.find(item => item.id === floorId) ?? (requestedFloor !== undefined
    ? floors.find(item => libraryFloorNumber(item.zhName) === requestedFloor)
    : floors.length === 1 ? floors[0] : undefined);
  const missingFloor = requestedFloor !== undefined && levels.state === "ready" && !floor;
  const areas = useCampusQuery<LibraryArea[]>("library.sections", floor && day !== null && (!intent.seat || floorId > 0)
    ? [libraryAreaArg(floor), day] : null, revision);
  const sections = areas.state === "ready" ? areas.value.filter(item => item.valid) : [];
  const section = sections.find(item => item.id === sectionId) ?? sectionHint(sections, intent.query) ??
    (sections.length === 1 ? sections[0] : intent.autoPick ? [...sections].sort((a, b) => (b.available ?? 0) - (a.available ?? 0))[0] : undefined);
  const scanned = useSeatTargets(floor ? [floor] : requestedFloor !== undefined ? [] : floors, day, intent.seat, intent.query, sectionId, revision);
  const seatList = useCampusQuery<LibrarySeat[]>("library.seats", !intent.seat && section && day !== null
    ? [libraryAreaArg(section), day] : null, revision);
  const candidates = intent.seat ? (scanned.state === "ready" ? scanned.value : [])
    : seatList.state === "ready" && floor && section ? seatList.value.filter(seat => seat.valid).slice(0, 24).map(seat => ({ seat, floor, section })) : [];
  const selected = candidates.find(item => item.seat.id === chosen) ?? (intent.seat && candidates.length === 1 ? candidates[0]
    : intent.autoPick ? candidates.find(item => item.seat.valid) : undefined);
  const needsTime = intent.timeRequested || Boolean(intent.visit) || intent.needCalendar;
  const expectedSection = selected?.section ?? section;
  const windowQuery = useCampusQuery<LibraryWindow | null>("library.window", needsTime && expectedSection && day !== null
    ? [expectedSection.id, date] : null, revision);
  const officialWindow = windowQuery.state === "ready" ? windowQuery.value : null;
  const visit = officialWindow && libraryVisitWindow(officialWindow, intent.visit);
  const status = [rooms, levels, areas, scanned, seatList, windowQuery].find(value => value.state === "error" || value.state === "loading");
  const keepChoice = result === "idle" || result === "busy";

  const confirm = async () => {
    if (flight.current || !allowed || !selected?.seat.valid || day === null || result !== "idle" || (needsTime && !visit)) return;
    if (shiftCampusDate(campusDate(), day) !== date) { setResult("date"); return; }
    flight.current = true;
    setResult("busy");
    onBusy(true);
    try {
      const reply = await campusCall("library.book", [...librarySeatArgs(selected.seat, selected.section, day)], { confirm: true });
      setResult(reply.ok ? "done" : "error");
      if (reply.ok) {
        if (visit && library) onBooked?.({ ...visit,
          location: [libraryAreaName(library), libraryAreaName(selected.floor), libraryAreaName(selected.section), libraryAreaName(selected.seat)].join(" · ") });
        onDone("seat");
      }
    } catch {
      setResult("error");
    } finally {
      flight.current = false;
      onBusy(false);
    }
  };

  return <>
    <h2>{ui("预约图书馆座位")}</h2>
    {selected && library && <div className="ifgo-action-summary">
      <strong>{libraryAreaName(selected.seat)}</strong>
      <span>{[libraryAreaName(library), libraryAreaName(selected.floor), libraryAreaName(selected.section)].join(" · ")}</span>
      {day !== null && <time dateTime={date}>{libraryDateLabel(date)}</time>}
    </div>}
    {officialWindow && <p className="ifgo-action-note">{ui("校方预约时段 {time}", { time: officialWindow.start + "–" + officialWindow.end })}
      {visit && (visit.start !== officialWindow.start || visit.end !== officialWindow.end) && <> · {ui("计划到馆 {time}", { time: visit.start + "–" + visit.end })}</>}
    </p>}
    {windowQuery.state === "ready" && !visit && <p className="ifgo-action-note">{ui("该区域没有符合要求的开放时段")}</p>}
    {!selected && intent.seat && <p className="ifgo-action-note">{ui("座位 {seat}", { seat: intent.seat })}</p>}
    {result === "idle" && <div className="ifgo-action-fields">
      {(!selected || !intent.date || day === null) && <Picker label="预约日期" value={day === null ? "" : date}
        options={[today, tomorrow].map(value => ({ value, label: libraryDateLabel(value) }))}
        onChange={value => { setDate(value); setChosen(0); setSection(0); }} />}
      {!selected && <Picker label="馆舍" value={library?.id ?? ""} options={libraryAreaOptions(libraries)}
        onChange={value => { setLibrary(Number(value)); setFloor(0); setSection(0); setChosen(0); }} />}
      {library && !selected && floors.length > 0 &&
        <Picker label="楼层" value={floor?.id ?? ""} options={libraryAreaOptions(floors)}
          onChange={value => { setFloor(Number(value)); setSection(0); setChosen(0); }} />}
      {sections.length > 0 && (!selected || intent.autoPick) && <Picker label="区域" value={section?.id ?? ""} options={libraryAreaOptions(sections)}
        onChange={value => { setSection(Number(value)); setChosen(0); }} />}
      {candidates.length > (intent.seat ? 1 : 0) && <Picker label="座位编号" value={selected?.seat.id ?? ""} options={candidates.map(item => ({
        value: item.seat.id,
        label: [libraryAreaName(item.floor), libraryAreaName(item.section), libraryAreaName(item.seat)].join(" · "),
        disabled: !item.seat.valid,
      }))} onChange={value => setChosen(Number(value))} />}
    </div>}
    {keepChoice && status && <QueryStatus query={status} loading="正在核对座位…" error="暂时无法核对座位"
      onRetry={() => setRevision(value => value + 1)} />}
    {result === "idle" && missingFloor && floors.length > 0 && <p className="ifgo-action-note" role="status">
      {ui("所选楼层不在预约系统当日开放范围。可选楼层：{floors}", { floors: floors.map(libraryAreaName).join(" · ") })}
    </p>}
    {result === "idle" && levels.state === "ready" && floors.length === 0 && <p className="ifgo-action-note" role="status">
      {ui("预约系统当天没有开放楼层")}
    </p>}
    {result === "idle" && day === null && <p className="ifgo-action-note">{ui("目前可选今天或明天，请确认日期")}</p>}
    {result === "idle" && scanned.state === "ready" && !candidates.length && <p className="ifgo-action-note">{ui("该范围没有找到这个座位")}</p>}
    {result === "idle" && candidates.length > 1 && !selected && <p className="ifgo-action-note">{ui("请确认具体区域和座位")}</p>}
    {result === "idle" && seatList.state === "ready" && !candidates.length && <p className="ifgo-action-note">{ui("该区域暂无空闲座位")}</p>}
    {result === "idle" && selected && !selected.seat.valid && <p className="ifgo-action-note">{ui("该座位当前不可预约")}</p>}
    {result === "done" && <p className="ifgo-action-note" role="status">{ui("预约成功")}</p>}
    {result === "error" && <p className="ifgo-action-note" role="status">{ui("暂未确认结果，请在预约记录中核对后再操作。")}</p>}
    {result === "date" && <p className="ifgo-action-note" role="status">{ui("日期已变更，请重新核对后预约")}</p>}
    <div className="ifgo-action-buttons">
      {keepChoice && selected?.seat.valid && <button type="button" className="pr-primary" disabled={!allowed || result === "busy" || (needsTime && !visit)}
        onClick={() => { void confirm(); }}>{ui(result === "busy" ? "正在提交…" : "确认预约")}</button>}
      <button type="button" className="pilot-tool" onClick={() => onOpen(result === "done" || result === "error")} disabled={result === "busy"}>
        {ui(result === "done" || result === "error" ? "我的预约" : "打开选座页")}
      </button>
    </div>
  </>;
}

export function IfgoAction({ intent, connected, busy, ...props }: ActionProps & { intent: CampusIntent; connected: boolean; busy?: boolean }) {
  const [allowedOnce, setAllowedOnce] = useState(false);
  const writeProps = { ...props, allowed: !busy && (props.allowed || allowedOnce) };
  return <div className="ifgo-action pilot-reservations">
    {!connected ? <>
      <h2>{ui(intent.kind === "seat" ? "预约图书馆座位" : "校园卡充值")}</h2>
      <p className="ifgo-action-note">{ui("登录后继续")}</p>
      <button type="button" className="pilot-tool" onClick={() => props.onOpen()}>{ui("登录")}</button>
    </> : <>
      {intent.kind === "seat" ? <IfgoSeat {...writeProps} intent={intent} /> : <IfgoRecharge {...writeProps} intent={intent} />}
      {!busy && !writeProps.allowed && <AllowCampusWrite onAllow={() => setAllowedOnce(true)} />}
    </>}
  </div>;
}
