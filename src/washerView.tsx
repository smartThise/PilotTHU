import { pilotFetch } from "./diagnostics.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { WasherAmbientSummary } from "./ambientFeed.ts";

export const WASHER_PREF_KEY = "pilotthu.life.washerBuilding";

export interface SavedWasherBuilding {
  id: string;
  name: string;
  provider?: string;
}

interface WasherGroup {
  name: string;
  buildings: SavedWasherBuilding[];
}

interface WasherDevice {
  name?: string;
  type?: string;
  status?: string;
  eta?: number;
}

interface WasherRoom {
  floor?: string;
  washers?: WasherDevice[];
}

const STATUS_CN: Record<string, string> = {
  idle: "空闲",
  working: "运行中",
  standby: "待取衣",
  error: "故障",
  offline: "离线",
  unknown: "未知",
};

export function readSavedWasherBuilding(): SavedWasherBuilding | null {
  try {
    const raw = localStorage.getItem(WASHER_PREF_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<SavedWasherBuilding>;
    return typeof p?.id === "string" && p.id.trim()
      ? { id: p.id.trim(), name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : p.id.trim(), provider: p.provider }
      : null;
  } catch {
    return null;
  }
}

export function PilotWasherView({
  onSummary,
  refreshKey,
}: {
  onSummary: (summary: WasherAmbientSummary) => void;
  refreshKey?: number;
}) {
  const [saved, setSaved] = useState<SavedWasherBuilding | null>(readSavedWasherBuilding);
  const [groups, setGroups] = useState<WasherGroup[]>([]);
  const [building, setBuilding] = useState<SavedWasherBuilding | null>(saved);
  const [rooms, setRooms] = useState<WasherRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(() => !readSavedWasherBuilding());
  const [groupFilter, setGroupFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [onlyIdle, setOnlyIdle] = useState(false);

  const loadBuilding = useCallback(
    async (target: SavedWasherBuilding | null) => {
      setLoading(true);
      setErr(null);
      try {
        const sp = new URLSearchParams();
        if (target?.id) {
          sp.set("id", target.id);
          if (target.name) sp.set("name", target.name);
          if (target.provider) sp.set("provider", target.provider);
        }
        const qs = sp.toString() ? `?${sp.toString()}` : "";
        const res = await pilotFetch(`/__pilot/washer${qs}`, { headers: { Accept: "application/json" } });
        const payload = (await res.json()) as {
          ok?: boolean;
          groups?: WasherGroup[];
          building?: SavedWasherBuilding | null;
          rooms?: WasherRoom[];
        };
        if (!payload.ok) {
          setErr("暂未连上洗衣机公开数据源，请稍后重试");
          return;
        }
        if (Array.isArray(payload.groups)) setGroups(payload.groups);
        const cur = payload.building ?? target;
        const nextRooms = Array.isArray(payload.rooms) ? payload.rooms : [];
        setBuilding(cur);
        setRooms(nextRooms);
        if (cur?.name && target?.id) {
          let idle = 0;
          let total = 0;
          for (const rm of nextRooms) {
            for (const w of rm.washers ?? []) {
              total++;
              if (w.status === "idle") idle++;
            }
          }
          if (total > 0) onSummary({ building: cur.name, idle, total, provider: cur.provider });
        }
      } catch {
        setErr("读取洗衣机状态失败");
      } finally {
        setLoading(false);
      }
    },
    [onSummary],
  );

  useEffect(() => {
    void loadBuilding(saved);
  }, [saved, loadBuilding, refreshKey]);

  const selectBuilding = (b: SavedWasherBuilding) => {
    try {
      localStorage.setItem(WASHER_PREF_KEY, JSON.stringify(b));
    } catch {
      /* ignore */
    }
    setSaved(b);
    setPickerOpen(false);
  };

  const totalBuildings = useMemo(() => groups.reduce((s, g) => s + (g.buildings?.length ?? 0), 0), [groups]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups
      .filter((g) => groupFilter === "all" || g.name === groupFilter)
      .map((g) => ({
        name: g.name,
        buildings: (g.buildings ?? []).filter((b) => !q || `${b.name} ${g.name}`.toLowerCase().includes(q)),
      }))
      .filter((g) => g.buildings.length > 0);
  }, [groups, groupFilter, query]);

  const stats = useMemo(() => {
    let idle = 0;
    let working = 0;
    let total = 0;
    for (const rm of rooms) {
      for (const w of rm.washers ?? []) {
        total++;
        if (w.status === "idle") idle++;
        else if (w.status === "working") working++;
      }
    }
    return { idle, working, total };
  }, [rooms]);

  const rows = useMemo(() => {
    const out: Array<{ id: string; title: string; sub: string; meta: string; idle: boolean }> = [];
    let idx = 0;
    for (const rm of rooms) {
      for (const w of rm.washers ?? []) {
        idx++;
        const st = w.status ?? "unknown";
        if (onlyIdle && st !== "idle") continue;
        out.push({
          id: `${rm.floor ?? ""}:${w.name ?? idx}`,
          title: w.name || w.type || `设备 ${idx}`,
          sub: [rm.floor, w.type].filter(Boolean).join(", "),
          meta: st === "working" && typeof w.eta === "number" && w.eta > 0 ? `约剩 ${w.eta} 分钟` : (STATUS_CN[st] ?? "未知"),
          idle: st === "idle",
        });
      }
    }
    return out;
  }, [rooms, onlyIdle]);

  return (
    <div className="pilot-op-wrap">
      <div className="pilot-op-head">
        <div className="pilot-op-badges">
          <span className="pilot-op-pill">生活, 公开实时数据源</span>
          {totalBuildings > 0 && <span className="pilot-op-pill">共 {totalBuildings} 栋</span>}
          {!loading && stats.total > 0 && (
            <span className="pilot-op-pill">
              空闲 {stats.idle} / 共 {stats.total} 台
            </span>
          )}
        </div>
        <h1 className="pilot-op-title">{building?.name ? `${building.name} 洗衣机` : "宿舍洗衣机"}</h1>
        <p className="pilot-op-desc">
          {saved ? "已记住你的常驻楼栋，起始页弹幕会自动同步该楼空闲台数。" : "请先选择你的宿舍楼，选定后起始页弹幕会同步显示该楼实时余位。"}
        </p>
      </div>

      <div className="pilot-op-actions">
        <button type="button" className="pt-btn" onClick={() => setPickerOpen((v) => !v)}>
          {pickerOpen ? "收起楼栋列表" : `切换楼栋${totalBuildings ? ` (${totalBuildings})` : ""}`}
        </button>
        <button type="button" className="pt-btn pt-btn--quiet" disabled={loading} onClick={() => void loadBuilding(building)}>
          {loading ? "读取中……" : "刷新"}
        </button>
        <button
          type="button"
          className={onlyIdle ? "pilot-op-chip is-on" : "pilot-op-chip"}
          onClick={() => setOnlyIdle((v) => !v)}
        >
          只看空闲 ({stats.idle})
        </button>
      </div>

      {pickerOpen && (
        <div className="pilot-op-card">
          <input
            className="pilot-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜楼栋名，如 紫荆12、南区18、双清、化学系……"
          />
          {groups.length > 1 && (
            <div className="pilot-op-nsbar">
              <button type="button" className={groupFilter === "all" ? "pilot-op-chip is-on" : "pilot-op-chip"} onClick={() => setGroupFilter("all")}>
                全部 ({totalBuildings})
              </button>
              {groups.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  className={groupFilter === g.name ? "pilot-op-chip is-on" : "pilot-op-chip"}
                  onClick={() => setGroupFilter(g.name)}
                >
                  {g.name} ({g.buildings.length})
                </button>
              ))}
            </div>
          )}
          {filteredGroups.length === 0 ? (
            <div className="pilot-op-empty">{loading ? "正在加载楼栋列表……" : "没有匹配的楼栋"}</div>
          ) : (
            filteredGroups.map((g) => (
              <div key={g.name} className="pilot-op-field">
                <span className="pilot-op-label">
                  {g.name}
                  <span className="pilot-op-opt">{g.buildings.length}</span>
                </span>
                <div className="pilot-op-nsbar">
                  {g.buildings.map((b) => (
                    <button
                      key={`${b.provider ?? ""}:${b.id}`}
                      type="button"
                      className={building?.id === b.id && building?.provider === b.provider ? "pilot-op-chip is-on" : "pilot-op-chip"}
                      onClick={() => selectBuilding(b)}
                    >
                      {b.name}
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}


      <div className="pilot-op-card pilot-op-out">
        {loading && rows.length === 0 ? (
          <div className="pilot-op-empty">正在读取设备状态……</div>
        ) : rows.length === 0 ? (
          <div className="pilot-op-empty">{onlyIdle ? "当前没有空闲设备" : "暂未读取到该楼栋设备数据"}</div>
        ) : (
          <div className="pilot-op-list">
            {rows.map((r) => (
              <div key={r.id} className="pilot-op-row">
                <div className="pilot-op-row-main">
                  <div className="pilot-op-row-title">{r.title}</div>
                  {r.sub && <div className="pilot-op-row-sub">{r.sub}</div>}
                </div>
                <span className={r.idle ? "pilot-op-pill is-write" : "pilot-op-pill"}>{r.meta}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
