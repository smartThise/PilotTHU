import { ui } from "@pilotthu/gui";
import type { IfgoCard } from "./ifgoPlan.ts";
import { WASHER_STATUS_LABELS, washerReportStale, washerTypeMatches, type WasherBuilding, type WasherKind } from "./washerData.ts";

type WasherCard = Extract<IfgoCard, { kind: "washers" }>;
const kindLabel: Record<WasherKind, string> = { washer: "洗衣机", dryer: "烘干机", shoes: "洗鞋机", all: "洗衣设备" };

export function IfgoWashers({ card, open }: { card: WasherCard; open: (building?: WasherBuilding) => void }) {
  const { sections, floor, device } = card;
  const name = card.building || sections[0]?.building.name || ui("宿舍");
  const place = floor === undefined ? name : name + " · " + ui("第 {floor} 层", { floor });
  return <section className="ifgo-action pilot-reservations">
    <h2>{place} {ui(kindLabel[device])}</h2>
    {sections.length === 0 && <p className="ifgo-action-note">
      {ui(card.building ? "设备目录中没有匹配的楼栋" : "请选择要查看的宿舍楼")}
    </p>}
    {sections.map(({ building, rooms, failed }) => {
      const devices = rooms.flatMap(room => (room.washers ?? []).map(device => ({ device, floor: room.floor })));
      const matching = devices.filter(row => washerTypeMatches(row.device, device));
      const visible = matching.length ? matching : devices;
      return <div className="ifgo-washer-section" key={(building.provider ?? "") + ":" + building.id}>
        <h3>{building.name}</h3>
        {failed ? <p className="ifgo-action-note">{ui("暂时无法读取洗衣设备")}</p>
          : !rooms.length ? <p className="ifgo-action-note">{ui("设备源没有返回该楼层的设备")}</p>
          : !matching.length && <p className="ifgo-action-note">{ui("该楼层未列出{device}", { device: ui(kindLabel[device]) })}</p>}
        {visible.length > 0 && <ul className="ifgo-action-results">
          {visible.map(({ device: machine, floor: room }, index) => {
            const stale = washerReportStale(machine.updateTime);
            const status = stale ? ui("状态过旧 · {date}", { date: machine.updateTime!.slice(0, 10) })
              : machine.status === "working" && (machine.eta ?? 0) > 0
                ? ui("约剩 {minutes} 分钟", { minutes: machine.eta! })
                : ui(WASHER_STATUS_LABELS[machine.status ?? "unknown"] ?? "未知");
            return <li key={index}><div>
              <strong>{[machine.location || (floor === undefined ? room : ""), machine.type && ui(machine.type)].filter(Boolean).join(" · ") || machine.name}</strong>
              <small>{status}</small>
            </div></li>;
          })}
        </ul>}
        <button type="button" className="pilot-tool" onClick={() => open(building)}>{ui("打开设备页")}</button>
      </div>;
    })}
    {sections.length === 0 && <button type="button" className="pilot-tool" onClick={() => open()}>{ui("打开设备页")}</button>}
  </section>;
}
