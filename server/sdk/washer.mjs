/* PilotTHU SDK (based on OneTHU SDK) */
import { createRequire as __nodeCreateRequire } from 'node:module'; const require = __nodeCreateRequire(import.meta.url);

// ../core/src/info/washer.ts
var WASHER_PROVIDER_LABEL = {
  jieli: "\u6377\u5229\u697C\u680B",
  haile: "\u6D77\u4E50\u751F\u6D3B\u70B9\u4F4D",
  xiaolan: "\u5C0F\u5170\u667A\u6167"
};
function washerProviderCode(provider) {
  return provider === "haile" ? "1" : provider === "xiaolan" ? "2" : "0";
}
function washerProviderOf(code) {
  return code === "1" ? "haile" : code === "2" ? "xiaolan" : "jieli";
}
function washerCacheSuffix(code) {
  return washerProviderOf(code) === "haile" ? "h" : washerProviderOf(code) === "xiaolan" ? "x" : "j";
}
async function postJson(fetchLike, url, body) {
  const res = await fetchLike(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`\u6D17\u8863\u673A\u670D\u52A1\u54CD\u5E94\u5F02\u5E38\uFF08HTTP ${res.status}\uFF09`);
  }
}
function compareBuilding(a, b) {
  const an = /\d+/.exec(a.name)?.[0];
  const bn = /\d+/.exec(b.name)?.[0];
  if (an !== void 0 && bn !== void 0) {
    const diff = Number.parseInt(an, 10) - Number.parseInt(bn, 10);
    if (diff !== 0) return diff;
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}
function compareWasherNames(a, b) {
  return a.localeCompare(b, "zh-CN", { numeric: true });
}
async function getJieliGroups(fetchLike) {
  const groups = [
    { name: "\u7D2B\u8346\u516C\u5BD3", buildings: [] },
    { name: "\u5357\u533A\u5BBF\u820D", buildings: [] },
    { name: "\u53CC\u6E05\u516C\u5BD3", buildings: [] },
    { name: "\u5176\u4ED6\u4F4D\u7F6E", buildings: [] }
  ];
  const towers = await postJson(fetchLike, "https://api.cleverschool.cn/washapi4/device/tower", {});
  if (towers.errorCode != null) throw new Error(towers.errorMsg || "\u6D17\u8863\u673A\u697C\u680B\u5217\u8868\u83B7\u53D6\u5931\u8D25");
  const byName = new Map(groups.map((g) => [g.name, g]));
  for (const b of towers.data ?? []) {
    const text = String(b.text ?? "");
    const value = String(b.value ?? "");
    if (!text || value === "0" || value === "") continue;
    const building = { name: text, id: value, provider: "jieli" };
    const group = text.includes("\u7D2B\u8346") ? byName.get("\u7D2B\u8346\u516C\u5BD3") : text.includes("\u5357\u533A") ? byName.get("\u5357\u533A\u5BBF\u820D") : text.includes("\u53CC\u6E05") ? byName.get("\u53CC\u6E05\u516C\u5BD3") : byName.get("\u5176\u4ED6\u4F4D\u7F6E");
    group?.buildings.push(building);
  }
  for (const g of groups) g.buildings.sort(compareBuilding);
  return groups;
}
var HAIER_SEARCH_POSITIONS = [
  { lng: 116.32697, lat: 40.00281 },
  { lng: 116.3424247, lat: 40.0313472 }
];
async function getHaileGroups(fetchLike) {
  const responses = await Promise.all(
    HAIER_SEARCH_POSITIONS.map(
      (position) => postJson(
        fetchLike,
        "https://yshz-user.haier-ioc.com/position/nearPosition",
        { ...position, page: 1, pageSize: 50 }
      ).catch(() => null)
    )
  );
  const byId = /* @__PURE__ */ new Map();
  for (const res of responses) {
    if (!res || res.code !== 0) continue;
    for (const b of res.data?.items ?? []) {
      const name = String(b.name ?? "");
      if (!name.includes("\u6E05\u534E") || name.includes("\u4E2D\u5B66") || b.id === void 0) continue;
      const id = String(b.id);
      byId.set(id, { name, id, provider: "haile" });
    }
  }
  return [{ name: "\u6D77\u4E50\u751F\u6D3B", buildings: [...byId.values()].sort(compareBuilding) }];
}
var XIAOLAN_URL = "https://wash-ltd-thu.aajax.top";
var XIAOLAN_ORGANIZATION = "67ce4044ba854c556508830e";
function asObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function asLabel(value, fallback = "") {
  return typeof value === "string" && value.length > 0 ? value : typeof value === "number" ? String(value) : fallback;
}
function asMillis(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === "string" && value.length > 0) {
    if (/^\d{11,}$/.test(value)) return Number(value);
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : Number.NaN;
  }
  return Number.NaN;
}
async function fetchXiaolan(fetchLike, path) {
  const res = await fetchLike(`${XIAOLAN_URL}${path}`);
  if (!res.ok) throw new Error(`\u5C0F\u5170\u667A\u6167\u670D\u52A1\u54CD\u5E94\u5F02\u5E38\uFF08HTTP ${res.status}\uFF09`);
  const data = asObject(await res.json());
  const org = asObject(data[XIAOLAN_ORGANIZATION]);
  const buildings = org.buildings;
  if (!buildings || typeof buildings !== "object" || Array.isArray(buildings)) {
    throw new Error("\u5C0F\u5170\u667A\u6167\u6570\u636E\u683C\u5F0F\u5F02\u5E38");
  }
  return { buildings };
}
function xiaolanStatus(deviceState) {
  const state = asObject(deviceState);
  const online = state.isOnline;
  if (online === 0 || online === "0") return "offline";
  const fault = state.fault;
  if (fault != null && fault !== 0 && fault !== "0" && fault !== false && fault !== "") return "error";
  if (online !== 1 && online !== "1") return "unknown";
  switch (Number(state.runState)) {
    case 7:
      return "idle";
    case 5:
      return "working";
    case 1:
      return "standby";
    default:
      return "unknown";
  }
}
var XIAOLAN_TYPES = {
  "1": "\u6D17\u8863\u673A",
  "2": "\u70D8\u5E72\u673A",
  "3": "\u6D17\u70D8\u4E00\u4F53\u673A",
  "4": "\u6D17\u978B\u673A"
};
async function getXiaolanGroups(fetchLike) {
  const { buildings } = await fetchXiaolan(fetchLike, "/buildings/list");
  const list = Object.entries(buildings).map(([id, value]) => {
    const b = asObject(value);
    return { id: asLabel(b.buildingId, id), name: asLabel(b.name, id), provider: "xiaolan" };
  });
  list.sort((a, b) => compareWasherNames(a.name, b.name));
  return [{ name: "\u5C0F\u5170\u667A\u6167", buildings: list }];
}
async function getXiaolanDevices(fetchLike, buildingId) {
  const { buildings } = await fetchXiaolan(fetchLike, `/buildings/${encodeURIComponent(buildingId)}`);
  const building = asObject(buildings[buildingId] ?? Object.values(buildings)[0]);
  const facilities = building.facilities;
  if (!Array.isArray(facilities)) throw new Error("\u5C0F\u5170\u667A\u6167\u6570\u636E\u683C\u5F0F\u5F02\u5E38");
  const rooms = [];
  for (const raw of facilities) {
    const facility = asObject(raw);
    const store = asObject(facility.store);
    const detail = asObject(facility.storeDetail);
    const roomName = asLabel(detail.name, asLabel(store.opStoreName, "\u6D17\u8863\u623F"));
    const floorNo = asLabel(store.floor);
    if (!Array.isArray(facility.devices)) throw new Error("\u5C0F\u5170\u667A\u6167\u6570\u636E\u683C\u5F0F\u5F02\u5E38");
    const washers = facility.devices.map((rawDevice) => {
      const device = asObject(rawDevice);
      const id = asLabel(device.deviceId);
      const inUse = asObject(device.inUseBit);
      const etaMs = asMillis(inUse.estimatedCompleteTime);
      const status = xiaolanStatus(device.deviceState);
      const eta = status === "working" && Number.isFinite(etaMs) ? Math.max(0, Math.round((etaMs - Date.now()) / 6e4)) : -1;
      return {
        id,
        type: XIAOLAN_TYPES[asLabel(device.type)] ?? "\u6D17\u8863\u673A",
        name: asLabel(device.deviceCode, id),
        floor: roomName,
        status,
        eta,
        updateTime: ""
      };
    });
    washers.sort((a, b) => compareWasherNames(a.name, b.name));
    rooms.push({ order: `${floorNo} ${roomName}`, floor: roomName, washers });
  }
  rooms.sort((a, b) => compareWasherNames(a.order, b.order));
  return rooms.map(({ floor, washers }) => ({ floor, washers }));
}
async function getWasherBuildingGroups(fetchLike) {
  const jieli = await getJieliGroups(fetchLike);
  const rest = [];
  try {
    rest.push(...await getHaileGroups(fetchLike));
  } catch {
  }
  try {
    const xl = await getXiaolanGroups(fetchLike);
    if (xl[0]?.buildings.length) rest.push(...xl);
  } catch {
  }
  return [...jieli, ...rest];
}
async function getWasherDevices(fetchLike, building) {
  if (building.provider === "xiaolan") return getXiaolanDevices(fetchLike, building.id);
  if (building.provider === "haile") return getHaileDevices(fetchLike, building.id);
  return getJieliDevices(fetchLike, building.id);
}
async function getHaileDevices(fetchLike, buildingId) {
  const typeNames = { "00": "\u6D17\u8863\u673A", "01": "\u6D17\u978B\u673A", "02": "\u70D8\u5E72\u673A" };
  const statusMap = { 1: "idle", 2: "working", 3: "error" };
  const washers = [];
  for (const catCode of ["00", "01", "02"]) {
    const detail = await postJson(
      fetchLike,
      "https://yshz-user.haier-ioc.com/position/deviceDetailPage",
      { positionId: buildingId, categoryCode: catCode, page: 1, floorCode: "", pageSize: 100 }
    ).catch(() => null);
    if (!detail || detail.code !== 0) continue;
    for (const w of detail.data?.items ?? []) {
      washers.push({
        type: typeNames[catCode] ?? "\u6D17\u8863\u673A",
        name: String(w.name ?? ""),
        floor: "\u6D77\u4E50\u751F\u6D3B",
        status: statusMap[Number(w.state)] ?? "unknown",
        eta: -1,
        updateTime: ""
      });
    }
  }
  washers.sort((a, b) => compareWasherNames(a.name, b.name));
  return [{ floor: "\u6D77\u4E50\u751F\u6D3B", washers }];
}
async function getJieliDevices(fetchLike, buildingId) {
  const [statusRes, locRes] = await Promise.allSettled([
    postJson(fetchLike, "https://api.cleverschool.cn/washapi4/device/status", { towerKey: buildingId }),
    fetchLike(`https://app.cs.tsinghua.edu.cn/Api/JieliWashers?building=${encodeURIComponent(buildingId)}`).then((r) => r.json()).catch(() => ({}))
  ]);
  if (statusRes.status === "rejected") {
    throw statusRes.reason instanceof Error ? statusRes.reason : new Error("\u6D17\u8863\u673A\u72B6\u6001\u83B7\u53D6\u5931\u8D25");
  }
  const payload = statusRes.value;
  if (payload.errorCode != null) throw new Error(payload.errorMsg || "\u6D17\u8863\u673A\u72B6\u6001\u83B7\u53D6\u5931\u8D25");
  const byFloor = /* @__PURE__ */ new Map();
  for (const item of payload.data ?? []) {
    const floor = String(item.floorName ?? "\u672A\u77E5\u697C\u5C42");
    const parts = String(item.status ?? "").split(" ");
    let status = "error";
    let eta = 0;
    let updateTime = "";
    for (const seg of parts) {
      if (seg.includes("\u5269\u4F59")) eta = Number(/\d+/.exec(seg)?.[0] ?? 0) || 0;
      else if (seg.includes("\u66F4\u65B0")) updateTime = seg.split(":").slice(1).join(":").trim();
      else if (seg.includes("\u5F85\u673A")) status = "idle";
      else if (seg.includes("\u5DE5\u4F5C") || seg.includes("\u8FD0\u8F6C")) status = "working";
    }
    const code = String(item.macUnionCode ?? "").split(" ");
    const list = byFloor.get(floor) ?? [];
    list.push({
      type: code[0] ?? "",
      name: code[1] ?? code[0] ?? "",
      floor,
      status,
      eta,
      updateTime,
      location: locRes.status === "fulfilled" ? locRes.value[code[1] ?? ""] : void 0
    });
    byFloor.set(floor, list);
  }
  const out = [];
  for (const [floor, washers] of byFloor) {
    washers.sort((a, b) => compareWasherNames(a.name, b.name));
    out.push({ floor, washers });
  }
  return out;
}
export {
  WASHER_PROVIDER_LABEL,
  compareWasherNames,
  getWasherBuildingGroups,
  getWasherDevices,
  washerCacheSuffix,
  washerProviderCode,
  washerProviderOf,
  xiaolanStatus
};
