import { libraryFloorNumber } from "./campusIntent.ts";
import { pilotFetch } from "./diagnostics.ts";

export type WasherBuilding = { id: string; name: string; provider?: string };
export type WasherGroup = { name: string; buildings: WasherBuilding[] };
export type WasherDevice = { name?: string; type?: string; status?: string; eta?: number; location?: string; updateTime?: string };
export type WasherRoom = { floor?: string; washers?: WasherDevice[] };

type WasherResponse = { ok?: boolean; groups?: WasherGroup[]; building?: WasherBuilding | null; rooms?: WasherRoom[] };

export async function fetchWasherData(target?: WasherBuilding | null, options?: { catalog?: boolean; signal?: AbortSignal }) {
  const params = new URLSearchParams();
  if (options?.catalog) params.set("catalog", "1");
  if (target?.id) {
    params.set("id", target.id);
    if (target.name) params.set("name", target.name);
    if (target.provider) params.set("provider", target.provider);
  }
  const query = params.toString();
  const response = await pilotFetch("/__pilot/washer" + (query ? "?" + query : ""), {
    headers: { Accept: "application/json" }, signal: options?.signal,
  });
  const payload = await response.json() as WasherResponse;
  if (!response.ok || !payload.ok) throw new Error("暂时无法读取洗衣设备");
  return payload;
}

const digits = "零一二三四五六七八九";
const normalizeNumbers = (text: string) => text.replace(/零|〇|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九]/gu, (token, offset: number) => {
  const value = token.replace("两", "二").replace("〇", "零");
  const separator = /[0-9]/.test(text[offset - 1] ?? "") ? " " : "";
  if (!value.includes("十")) return separator + digits.indexOf(value);
  const [tens, ones] = value.split("十");
  return separator + ((tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0));
});

const lookupText = (value: string) => normalizeNumbers(value.normalize("NFKC").trim().toLowerCase());
const placeName = (value: string) => value.replace(/\s+/g, "").replace(/^清华大学/u, "").replace(/(?:学生公寓|公寓|宿舍|区)+$/u, "");
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type WasherLocation = { area: string; number?: string; wing?: string; unit?: string; level?: string };
const buildingSuffix = "(?:号楼?|楼栋|楼|栋|幢)";
const wingSuffix = "([东西南北])(?:楼|翼)?";
const unitSuffix = "(?:第\\s*)?(\\d+)\\s*单元";
const numberedLocation = new RegExp("^(.+?)\\s*(\\d+)\\s*" + buildingSuffix + "?\\s*(?:的\\s*)?" +
  "(?:" + wingSuffix + ")?\\s*(?:" + unitSuffix + ")?$", "u");

function washerLocation(label: string): WasherLocation {
  const text = lookupText(label);
  const numbered = numberedLocation.exec(text);
  if (numbered) {
    const area = placeName(numbered[1]!.replace(/第\s*$/, ""));
    return { area: area === "紫" ? "紫荆" : area, number: numbered[2], wing: numbered[3], unit: numbered[4] };
  }
  const wing = /^(.+?)([东西南北])(?:楼|翼)$/u.exec(text);
  if (wing) return { area: placeName(wing[1]!), wing: wing[2] };
  const level = /^(.+?)\s*(\d+)\s*层$/u.exec(text);
  if (level) return { area: placeName(level[1]!), level: level[2] };
  return { area: placeName(text) };
}

export function washerBuildingMatches(groups: WasherGroup[], hint: string, saved?: WasherBuilding | null) {
  if (!hint.trim()) return saved?.id ? [saved] : [];
  const query = washerLocation(hint);
  return groups.flatMap(group => group.buildings).filter(building => {
    const known = washerLocation(building.name);
    return query.area === known.area && query.number === known.number &&
      (!query.wing || query.wing === known.wing) && (!query.unit || query.unit === known.unit) &&
      (!query.level || query.level === known.level);
  });
}

export function washerFloorMatches(room: WasherRoom, floor: number | undefined, building?: WasherBuilding) {
  if (floor === undefined) return true;
  const roomFloor = libraryFloorNumber(room.floor ?? "");
  const catalogFloor = building ? washerLocation(building.name).level : undefined;
  return (roomFloor ?? Number(catalogFloor)) === floor;
}

export type WasherKind = "washer" | "dryer" | "shoes" | "all";

/** Explicit device names can be resolved against the provider even with no model. */
export function namedWasherKind(query: string): WasherKind | undefined {
  const text = query.normalize("NFKC");
  const shoeWasher = /\bshoe\s+washers?\b/gi;
  const washer = /洗衣机|滚筒|波轮|\b(?:washers?|washing\s+machines?)\b/i.test(text.replace(shoeWasher, ""));
  const dryer = /烘干机|干衣机|\bdryers?\b/i.test(text);
  const shoes = /洗鞋机/.test(text) || shoeWasher.test(text);
  if ([washer, dryer, shoes].filter(Boolean).length > 1) return "all";
  return shoes ? "shoes" : dryer ? "dryer" : washer ? "washer" : /洗衣设备|\blaundry\s+machines?\b/i.test(text) ? "all" : undefined;
}

export function resolveNamedWasherBuilding(groups: WasherGroup[], query: string) {
  const text = lookupText(query);
  const aliases = new Map<string, RegExp>();
  for (const { buildings } of groups) for (const building of buildings) {
    const { area, number } = washerLocation(building.name);
    const base = area + (number ?? "");
    if (aliases.has(base) || (!number && area.length < 2)) continue;
    const name = area === "紫荆" && number ? "紫(?:荆)?" : escapePattern(area);
    const areaPattern = name + "\\s*(?:(?:区|(?:学生)?公寓|宿舍)\\s*)*";
    if (number) {
      const qualifier = "(?:(?:\\s*的)?\\s*([东西南北])(?:楼|翼|(?=的|\\s|$)))?" +
        "(?:(?:\\s*的)?\\s*" + unitSuffix + ")?";
      const numberBoundary = "(?:(?!\\d)|(?=\\d+\\s*单元))";
      aliases.set(base, new RegExp(areaPattern + "(?:第\\s*)?" + number + numberBoundary +
        "\\s*" + buildingSuffix + "?" + qualifier + "(?!(?:\\s*的)?\\s*(?:\\d+\\s*)?单元)", "gu"));
    } else {
      aliases.set(base, new RegExp(areaPattern + "(?!\\d+\\s*" + buildingSuffix + ")\\s*(?:([东西南北])(?:楼|翼))?", "gu"));
    }
  }
  const matches = [...aliases].flatMap(([alias, pattern]) => [...text.matchAll(pattern)].flatMap(match => {
    const wing = match[1] ?? "";
    const unit = match[2];
    const building = alias + (unit ? "号楼" + wing + unit + "单元" : /\d$/.test(alias) ? wing : wing ? wing + "楼" : "");
    return washerBuildingMatches(groups, building).length ? [{ building, match }] : [];
  }));
  const first = matches[0];
  if (!first || matches.length !== 1) return undefined;
  const { building, match } = first;
  const remaining = text.slice(0, match.index) + " " + text.slice(match.index + match[0].length);
  return { building, floor: libraryFloorNumber(remaining) };
}

export function washerTypeMatches(device: WasherDevice, kind: WasherKind) {
  const label = device.type ?? "";
  if (kind === "all") return true;
  if (kind === "dryer") return /烘干|洗烘|dryer/i.test(label);
  if (kind === "shoes") return /洗鞋|鞋机|shoe/i.test(label);
  return /洗衣|洗烘|滚筒|波轮|washer|washing/i.test(label) && !/洗鞋|shoe/i.test(label);
}

export function washerReportStale(updateTime: string | undefined, now = Date.now()) {
  if (!updateTime) return false;
  const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(updateTime);
  if (!date) return false;
  const timestamp = Date.parse(date[0] + "T00:00:00+08:00");
  return Number.isFinite(timestamp) && now - timestamp >= 2 * 86_400_000;
}

export const WASHER_STATUS_LABELS: Readonly<Record<string, string>> = {
  idle: "空闲", working: "运行中", standby: "待取衣", error: "故障", offline: "离线", unknown: "未知",
};
