import { ui } from "@pilotthu/gui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { campusDate } from "./campusAgenda.ts";
import { campusCall } from "./CampusControls.tsx";
import { reportPilotError } from "./diagnostics.ts";
import { CLASSROOM_FREE, CLASSROOM_STATUS } from "./classroomAvailability.ts";
import type { KnowledgeLookup } from "./ifgoKnowledgeLookup.ts";
import { ifgoToolLabel, isPublicIfgoTool, runIfgoPlan, type IfgoCard, type IfgoPlan, type IfgoRead, type IfgoResult, type TimeSlot } from "./ifgoPlan.ts";
import { readSavedWasherBuilding } from "./washerView.tsx";
import { libraryDateLabel, type LibraryBooking } from "./libraryAreas.ts";
import type { PilotData } from "./pilotData.ts";

const read: IfgoRead = async (method, args, signal) => {
  const reply = await campusCall<never>(method, args, { signal });
  if (!reply.ok) throw new Error(reply.code ?? "IFGO_READ_FAILED");
  return reply.value;
};

function dates(first: string, last: string) {
  return first === last ? libraryDateLabel(first) : libraryDateLabel(first) + " – " + libraryDateLabel(last);
}

function timeLabel(slot: TimeSlot) {
  return [libraryDateLabel(slot.date), slot.start + "–" + slot.end, slot.location].filter(Boolean).join(" · ");
}

function ResultCard({ card, render, open }: {
  card: IfgoCard; render: (card: IfgoCard) => ReactNode; open: (slot: TimeSlot) => void;
}) {
  if (card.kind === "action" || card.kind === "everyday" || card.kind === "knowledge" || card.kind === "washers") return render(card);
  return <div className="ifgo-action pilot-reservations">
    {card.kind === "classrooms" ? <>
      <h2>{card.room || ui("空教室查询")}</h2>
      <p className="ifgo-action-note">{[card.building, card.floor === undefined ? "" : ui("第 {floor} 层", { floor: card.floor }),
        dates(card.date, card.endDate)].filter(Boolean).join(" · ")}</p>
      {card.rows.length ? <ul className="ifgo-action-results">
        {card.rows.map(row => <li key={row.date + row.name}><div>
          <strong>{card.room ? libraryDateLabel(row.date) : row.name}</strong>
          <small>{!card.room && card.date !== card.endDate ? libraryDateLabel(row.date) + " · " : ""}
            {card.room ? ui("节次状态 {periods}", { periods: card.periods.map((period, index) => period + " " +
              ui(CLASSROOM_STATUS[row.statuses[index] ?? -1] ?? "未提供")).join(" · ") })
              : ui("空闲节次 {periods}", { periods: card.periods.filter((_, index) => row.statuses[index] === CLASSROOM_FREE).join(" · ") })}</small>
        </div></li>)}
      </ul> : <p className="ifgo-action-note">{ui(card.room ? "教务未返回该教室" : "该范围暂无空教室")}</p>}
    </> : card.kind === "events" ? <>
      <h2>{ui("日程")}</h2>
      <p className="ifgo-action-note">{dates(card.date, card.endDate)}</p>
      {card.events.length ? <ul className="ifgo-action-results">{card.events.map((slot, index) => <li key={slot.ref?.id ?? index}>
        <button type="button" onClick={() => open(slot)}><strong>{slot.title}</strong><small>{timeLabel(slot)}</small></button>
      </li>)}</ul> : <p className="ifgo-action-note">{ui("该范围暂无内容")}</p>}
    </> : <>
      <h2>{card.slot.title || card.slot.location || ui("选择时段")}</h2>
      <p className="ifgo-action-note">{timeLabel(card.slot)}</p>
    </>}
  </div>;
}

export function IfgoPlanCards({ plan, query, data, connected, lookupKnowledge, open, onLogin, render }: {
  plan: IfgoPlan; query: string; data: PilotData; connected: boolean;
  lookupKnowledge: KnowledgeLookup;
  open: (slot: TimeSlot) => void; onLogin: () => void; render: (card: IfgoCard, id: string, onBooked: (booking: LibraryBooking) => void) => ReactNode;
}) {
  const [revision, setRevision] = useState(0);
  const [results, setResults] = useState<Record<string, IfgoResult>>({});
  const [bookings, setBookings] = useState<Record<string, LibraryBooking>>({});
  const dataRef = useRef(data);
  dataRef.current = data;
  useEffect(() => {
    const publicSteps = plan.steps.filter(step => isPublicIfgoTool(step.tool));
    if (!connected && !publicSteps.length) return;
    const executable = connected ? plan : {
      ...plan, steps: publicSteps, show: plan.show.filter(id => publicSteps.some(step => step.id === id)),
    };
    const controller = new AbortController();
    void runIfgoPlan(executable, {
      query, data: dataRef.current, today: campusDate(), now: Date.now(), signal: controller.signal, read, bookings, lookupKnowledge,
      washerBuilding: readSavedWasherBuilding(),
      onError: (tool, error) => reportPilotError(`ifgo.${tool}`, error),
    }, (id, result) => setResults(current => {
      const old = current[id];
      if (old?.status === "ready" && (old.card.kind === "action" ||
          (old.card.kind === "everyday" && old.card.intent.kind !== "read"))) return current;
      return { ...current, [id]: result };
    }));
    return () => controller.abort();
  }, [connected, plan, query, revision, bookings, lookupKnowledge]);
  const login = <div className="ifgo-action pilot-reservations">
    <p className="ifgo-action-note">{ui("登录后继续")}</p>
    <button type="button" className="pilot-tool" onClick={onLogin}>{ui("登录")}</button>
  </div>;
  return <div className="ifgo-plan-results">{plan.show.map(id => {
    if (!connected && !isPublicIfgoTool(plan.steps.find(step => step.id === id)?.tool)) return null;
    const result = results[id];
    if (!result) return <p className="ifgo-action-note ifgo-action" key={id} role="status">
      {ui(ifgoToolLabel(plan.steps.find(step => step.id === id)!.tool))} · {ui("正在读取…")}
    </p>;
    if (result.status === "ready") return <ResultCard key={id} card={result.card} open={open}
      render={card => render(card, id, booking => setBookings(current => ({ ...current, [id]: booking })))} />;
    if (result.status === "waiting") return <p className="ifgo-action-note ifgo-action" key={id} role="status">
      {ui("预约成功后，自动填好日程时间和座位")}
    </p>;
    return <div className="ifgo-action pilot-reservations" key={id}>
      <h2>{ui(ifgoToolLabel(result.tool))}</h2>
      <p className="ifgo-action-note" role="status">{ui(result.reason)}</p>
      <button type="button" className="pilot-tool" onClick={() => {
        setResults(current => Object.fromEntries(Object.entries(current).filter(([, item]) => item.status === "ready")));
        setRevision(value => value + 1);
      }}>{ui("重试")}</button>
    </div>;
  })}{!connected && plan.steps.some(step => !isPublicIfgoTool(step.tool)) && login}
    {plan.needs.map((message, index) => <p className="ifgo-action ifgo-action-note" key={index} role="status">{message}</p>)}</div>;
}
