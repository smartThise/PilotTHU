import { ui } from "@pilotthu/gui";
import { estimateSelection, formatVolunteerLine, type SelectionFlag, type VolunteerCounts } from "./lib/selectionRules.ts";

const labels: Record<SelectionFlag, string> = { bx: "必修", xx: "限选", rx: "任选", ty: "体育" };

export function SelectionRating({ avg, count, onClick }: { avg: number; count: number; onClick: () => void }) {
  const tone = avg >= 4.5 ? "green" : avg >= 4 ? "blue" : avg >= 3 ? "amber" : "red";
  return <button className="xk-rating" type="button" data-tone={tone} onClick={onClick} title={ui("THU选课社区")}>
    ★ {avg.toFixed(1)} <small>{ui("{count} 评", { count })}</small>
  </button>;
}

export function SelectionStats({ phase, sports, volunteer, capacity, remaining, queue, position, total, flag, zy, onChoice }: {
  phase: boolean | null;
  sports: boolean;
  volunteer?: VolunteerCounts;
  capacity?: number;
  remaining?: number;
  queue?: number;
  position?: number;
  total?: number;
  flag?: SelectionFlag;
  zy?: number;
  onChoice?: (flag: SelectionFlag, zy: number) => void;
}) {
  const cap = phase === true ? capacity : volunteer?.capacity;
  const used = phase === true ? cap !== undefined && remaining !== undefined ? Math.max(0, cap - remaining) : undefined : volunteer?.applied;
  const ratio = cap && used !== undefined ? used / cap : undefined;
  const tone = phase === true ? remaining && remaining > 0 ? "green" : queue ? "amber" : "red" :
    ratio === undefined ? "neutral" : ratio <= .8 ? "green" : ratio <= 1.2 ? "amber" : "red";
  const rows: SelectionFlag[] = sports ? ["ty"] : ["bx", "xx", "rx"];
  const priority = !sports ? estimateSelection(volunteer, "rx", 0) : null;
  const raw = rows.map(type => [type, formatVolunteerLine({ bx: volunteer?.volRequired, xx: volunteer?.volElective,
    rx: volunteer?.volOptional, ty: volunteer?.volSports }[type])] as const).filter(([, text]) => text);
  return <div className="xk-stats" aria-label={ui(phase === true ? "余量与候补" : "志愿统计")}>
    {ratio !== undefined && <div className="xk-occupancy" data-tone={tone}>
      <progress max={100} value={Math.min(100, Math.round(ratio * 100))} aria-label={ui(phase === true ? "名额占用" : "报名竞争")} />
      <span>{phase === true ? ui("已选 {used}/{capacity} · 余 {remaining}", { used: used ?? "—", remaining: remaining ?? "—", capacity: cap ?? "—" }) :
        ui("已报 {used}/{capacity} · {heat}", { used: used ?? "—", capacity: cap ?? "—",
          heat: ui(tone === "green" ? "宽松" : tone === "amber" ? "适中" : "激烈") })}</span>
    </div>}
    {phase === true ? <>
      {position ? <span className="xk-tag" data-tone="amber">{ui("候补第 {place} 位 / {total} 人", { place: position, total: total ?? "—" })}</span> :
        queue !== undefined ? <span className="xk-queue-line">{ui("候补 {count} 人", { count: queue })}</span> : null}
      {!cap && queue === undefined && !position && <span className="xk-stats-empty">{ui("暂无余量或排队明细")}</span>}
    </> : <>
      {raw.length > 0 && <div className="xk-volunteer-line">{raw.map(([type, text]) =>
        <span key={type} title={ui("依次为第一、第二、第三志愿报名人数")}>{ui(labels[type])} <b>{text}</b></span>)}</div>}
      <table className="xk-prob-grid" aria-label={ui("志愿概率")}>
        <thead><tr><th scope="col">{ui("志愿")}</th>{[1, 2, 3].map(rank => <th scope="col" key={rank}>{ui("{rank} 志愿", { rank })}</th>)}</tr></thead>
        <tbody>{rows.map(type => <tr key={type}><th scope="row">{ui(labels[type])}</th>
          {[1, 2, 3].map(rank => {
            const p = estimateSelection(volunteer, type, rank);
            const level = !p ? "neutral" : p.chance >= .8 ? "green" : p.chance >= .5 ? "amber" : "red";
            const content = p ? <>{Math.round(p.chance * 100)}%<small>{p.applicants}/{p.seats}</small></> : "—";
            return <td key={rank}><div className="xk-prob-cell" data-tone={level} data-active={flag === type && zy === rank}>
              {onChoice && p ? <button type="button" onClick={() => onChoice(type, rank)}>{content}</button> : content}
            </div></td>;
          })}</tr>)}</tbody>
      </table>
      {priority && <div className="xk-volunteer-line">
        {ui("任选优先志愿")} <b>{Math.round(priority.chance * 100)}%</b> ({priority.applicants}/{priority.seats})
      </div>}
      {!raw.length && <span className="xk-stats-empty">{ui("暂无教务志愿数据")}</span>}
    </>}
  </div>;
}
