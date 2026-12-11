import { reportPilotError } from "./diagnostics.ts";
import type { EntityRef } from "@pilotthu/brain";
import { ui } from "@pilotthu/gui";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PilotData } from "./pilotData.ts";
import { canOpenDevicePermissionSettings, hasNativeLocation, locationFeedback, locationPermission, openDevicePermissionSettings, permissionFailure, readDeviceLocation, type DevicePermission } from "./devicePermissions.ts";
import { buildCampusAgenda, calendarRef, campusDate, shiftCampusDate, type CampusAgendaData, type CampusEvent } from "./campusAgenda.ts";

export type MapApp = "amap" | "qq" | "baidu" | "apple";
export type TravelMode = "walk" | "bike" | "drive";

export const MAP_APPS: Array<{ id: MapApp; label: string }> = [
  { id: "amap", label: "高德" },
  { id: "qq", label: "腾讯" },
  { id: "baidu", label: "百度" },
  { id: "apple", label: "苹果" },
];

export const TRAVEL_MODES: Array<{ id: TravelMode; label: string; mPerMin: number }> = [
  { id: "walk", label: "步行", mPerMin: 75 },
  { id: "bike", label: "骑行", mPerMin: 220 },
  { id: "drive", label: "驾车", mPerMin: 420 },
];

const LS_MODE = "pilotthu.trace.mode";
const LS_APP = "pilotthu.trace.mapapp";
const LS_POS = "pilotthu.trace.pos";
const CAMPUS_CENTER: [number, number] = [40.00321, 116.32694]; // GCJ-02 (lat, lng) 清华园中心
const POI_CACHE_PREFIX = "pilotthu.trace.poi.v2.";

export interface GeoOrigin {
  lng: number;
  lat: number;
  updatedAt?: number;
}

export function getSavedMapApp(): MapApp {
  try {
    const v = localStorage.getItem(LS_APP);
    if (v === "amap" || v === "qq" || v === "baidu" || v === "apple") return v;
  } catch {
    /* ignore */
  }
  return "amap";
}

export function setSavedMapApp(app: MapApp): void {
  try {
    localStorage.setItem(LS_APP, app);
  } catch {
    /* ignore */
  }
}

export function getSavedTravelMode(): TravelMode {
  try {
    const v = localStorage.getItem(LS_MODE);
    if (v === "walk" || v === "bike" || v === "drive") return v;
  } catch {
    /* ignore */
  }
  return "walk";
}

export function setSavedTravelMode(mode: TravelMode): void {
  try {
    localStorage.setItem(LS_MODE, mode);
  } catch {
    /* ignore */
  }
}

export function getSavedOrigin(): GeoOrigin | null {
  try {
    const raw = localStorage.getItem(LS_POS);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<GeoOrigin>;
    if (typeof p.lng === "number" && typeof p.lat === "number") return { lng: p.lng, lat: p.lat, updatedAt: p.updatedAt };
  } catch {
    /* ignore */
  }
  return null;
}

export function setSavedOrigin(origin: GeoOrigin): void {
  try {
    localStorage.setItem(LS_POS, JSON.stringify(origin));
  } catch {
    /* ignore */
  }
}

/** WGS-84 → GCJ-02 坐标转换 */
export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return [lng, lat];
  const pi = Math.PI;
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  const dx = lng - 105.0;
  const dy = lat - 35.0;
  let dLat =
    -100.0 +
    2.0 * dx +
    3.0 * dy +
    0.2 * dy * dy +
    0.1 * dx * dy +
    0.2 * Math.sqrt(Math.abs(dx)) +
    ((20.0 * Math.sin(6.0 * dx * pi) + 20.0 * Math.sin(2.0 * dx * pi)) * 2.0) / 3.0 +
    ((20.0 * Math.sin(dy * pi) + 40.0 * Math.sin((dy / 3.0) * pi)) * 2.0) / 3.0 +
    ((160.0 * Math.sin((dy / 12.0) * pi) + 320.0 * Math.sin((dy * pi) / 30.0)) * 2.0) / 3.0;
  let dLng =
    300.0 +
    dx +
    2.0 * dy +
    0.1 * dx * dx +
    0.1 * dx * dy +
    0.1 * Math.sqrt(Math.abs(dx)) +
    ((20.0 * Math.sin(6.0 * dx * pi) + 20.0 * Math.sin(2.0 * dx * pi)) * 2.0) / 3.0 +
    ((20.0 * Math.sin(dx * pi) + 40.0 * Math.sin((dx / 3.0) * pi)) * 2.0) / 3.0 +
    ((150.0 * Math.sin((dx / 12.0) * pi) + 300.0 * Math.sin((dx / 30.0) * pi)) * 2.0) / 3.0;
  const radLat = (lat / 180.0) * pi;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * pi);
  dLng = (dLng * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * pi);
  return [lng + dLng, lat + dLat];
}

interface CampusPlace {
  re: RegExp;
  name: string;
  lat: number;
  lng: number;
}

/** 清华园常见楼栋与运动场馆 GCJ-02 参考坐标（无 Tauri 高德 key 时也可离线落点与生成深链） */
const CAMPUS_PLACES: CampusPlace[] = [
  { re: /^一教|第一教学楼/, name: "清华大学第一教学楼", lat: 40.00182, lng: 116.32791 },
  { re: /^二教|第二教学楼/, name: "清华大学第二教学楼", lat: 40.00112, lng: 116.32825 },
  { re: /^三教|第三教学楼/, name: "清华大学第三教学楼", lat: 40.00056, lng: 116.33018 },
  { re: /^四教|第四教学楼/, name: "清华大学第四教学楼", lat: 40.00052, lng: 116.33165 },
  { re: /^五教|第五教学楼/, name: "清华大学第五教学楼", lat: 40.00148, lng: 116.33185 },
  { re: /^六教|第六教学楼/, name: "清华大学第六教学楼", lat: 40.00368, lng: 116.33045 },
  { re: /^东主楼/, name: "清华大学东主楼", lat: 39.99998, lng: 116.33382 },
  { re: /^主楼/, name: "清华大学主楼", lat: 40.00018, lng: 116.33262 },
  { re: /^新水利馆/, name: "清华大学新水利馆", lat: 40.00296, lng: 116.32948 },
  { re: /^旧水利馆/, name: "清华大学旧水利馆", lat: 40.00215, lng: 116.32718 },
  { re: /^李文正|^北馆/, name: "清华大学李文正馆", lat: 40.00465, lng: 116.32496 },
  { re: /^逸夫館|^逸夫馆|^逸夫图书馆|^西馆/, name: "清华大学图书馆逸夫馆", lat: 40.00382, lng: 116.32465 },
  { re: /^文科馆|人文社科图书馆/, name: "清华大学人文社科图书馆", lat: 40.00158, lng: 116.32418 },
  { re: /^建馆|^建筑馆/, name: "清华大学建筑馆", lat: 39.99862, lng: 116.33158 },
  { re: /^西阶/, name: "清华大学西阶梯教室", lat: 40.00278, lng: 116.32578 },
  { re: /^东阶/, name: "清华大学东阶梯教室", lat: 40.00278, lng: 116.32678 },
  { re: /^美院|艺术博物馆/, name: "清华大学美术学院", lat: 39.99792, lng: 116.33485 },
  { re: /^蒙楼|蒙民伟科技|蒙民伟楼/, name: "清华大学蒙民伟楼", lat: 39.99908, lng: 116.32372 },
  { re: /^罗姆/, name: "清华大学罗姆电子工程馆", lat: 39.99946, lng: 116.33512 },
  { re: /^何添/, name: "清华大学何添楼", lat: 40.00308, lng: 116.32292 },
  { re: /^明理/, name: "清华大学明理楼", lat: 40.00178, lng: 116.32318 },
  { re: /^伟伦/, name: "清华大学伟伦楼", lat: 39.99778, lng: 116.33245 },
  { re: /^舜德/, name: "清华大学舜德楼", lat: 39.99728, lng: 116.33292 },
  { re: /^FIT|^fit|信息科学技术大楼/, name: "清华大学 FIT 楼", lat: 39.99635, lng: 116.33135 },
  { re: /^自强科技/, name: "清华大学自强科技楼", lat: 40.00342, lng: 116.33385 },
  { re: /^李兆基/, name: "清华大学李兆基科技大楼", lat: 40.00368, lng: 116.33118 },
  { re: /^清华学堂/, name: "清华学堂", lat: 40.00192, lng: 116.32586 },
  { re: /^大礼堂/, name: "清华大学大礼堂", lat: 40.00316, lng: 116.32388 },
  { re: /^西体|西体育馆/, name: "清华大学西体育馆", lat: 40.00442, lng: 116.32085 },
  { re: /^综体|综合体育馆/, name: "清华大学综合体育馆", lat: 40.00195, lng: 116.33468 },
  { re: /^气膜/, name: "清华大学气膜运动馆", lat: 40.00742, lng: 116.32385 },
  { re: /^游泳馆|陈明游泳馆/, name: "清华大学陈明游泳馆", lat: 40.00412, lng: 116.33296 },
  { re: /^紫操|紫荆操场/, name: "清华大学紫荆操场", lat: 40.00825, lng: 116.32362 },
  { re: /^东操|东大操场/, name: "清华大学东大操场", lat: 40.00208, lng: 116.33292 },
  { re: /^西操|西区体育场/, name: "清华大学西区体育场", lat: 40.00365, lng: 116.31995 },
  { re: /^工字厅/, name: "清华大学工字厅", lat: 40.00258, lng: 116.31865 },
  { re: /^生物医学|^医学科学/, name: "清华大学医学科学楼", lat: 40.00205, lng: 116.32098 },
  { re: /^理学院|^理科楼/, name: "清华大学理科楼", lat: 40.00452, lng: 116.32285 },
  { re: /^基础工业训练中心|^李兆基.*训练|^iCenter/, name: "清华大学基础工业训练中心", lat: 40.00385, lng: 116.33158 },
];

export function resolveCampusPlace(rawLocation: string): { name: string; lat: number; lng: number } | null {
  const s = rawLocation.trim().replace(/[\s()（）]/g, "");
  if (!s) return null;
  let matched: CampusPlace | null = null;
  for (const p of CAMPUS_PLACES) {
    if (p.re.test(s)) {
      matched = p;
      break;
    }
  }
  const stripped = s.replace(/[0-9０-９]+[a-zA-Z]?[0-9０-９]*$/, "");
  const queryName = matched?.name ?? (stripped ? `清华大学${stripped}` : `清华大学${s}`);
  /* 优先复用本地已校准的高德 POI 缓存，避免与离线参考坐标产生偏差 */
  try {
    const raw = localStorage.getItem(`${POI_CACHE_PREFIX}${queryName}`);
    if (raw) {
      const cached = JSON.parse(raw) as { lat?: unknown; lng?: unknown; name?: unknown };
      if (typeof cached.lat === "number" && typeof cached.lng === "number") {
        return { name: typeof cached.name === "string" && cached.name ? cached.name : queryName, lat: cached.lat, lng: cached.lng };
      }
    }
  } catch {
    /* ignore */
  }
  return matched ? { name: matched.name, lat: matched.lat, lng: matched.lng } : null;
}

function buildNavUrl(app: MapApp, rawLocation: string, mode: TravelMode): string {
  const place = resolveCampusPlace(rawLocation);
  const label = place?.name ?? `清华大学${rawLocation.trim()}`;
  const n = encodeURIComponent(label);
  if (!place) {
    if (app === "apple") return `https://maps.apple.com/?q=${n}`;
    if (app === "baidu") return `https://api.map.baidu.com/geocoder?address=${n}&output=html&src=pilotthu`;
    if (app === "qq") return `https://apis.map.qq.com/uri/v1/search?keyword=${n}&region=${encodeURIComponent("北京")}&referer=pilotthu`;
    return `https://uri.amap.com/search?keyword=${n}&city=110000&src=pilotthu`;
  }
  const lat = place.lat.toFixed(6);
  const lng = place.lng.toFixed(6);
  if (app === "amap") {
    return `https://uri.amap.com/navigation?to=${lng},${lat},${n}&mode=${mode === "walk" ? "walk" : mode === "bike" ? "ride" : "car"}&policy=1&src=pilotthu&coordinate=gaode`;
  }
  if (app === "qq") {
    return `https://apis.map.qq.com/uri/v1/routeplan?type=${mode === "walk" ? "walk" : mode === "bike" ? "bike" : "drive"}&to=${n}&tocoord=${lat},${lng}&policy=1&referer=pilotthu`;
  }
  if (app === "baidu") {
    return `https://api.map.baidu.com/direction?destination=${encodeURIComponent(`${label}|${lat},${lng}`)}&coord_type=gcj02&mode=${mode === "walk" ? "walking" : mode === "bike" ? "riding" : "driving"}&output=html&src=pilotthu`;
  }
  return `https://maps.apple.com/?daddr=${lat},${lng}&dname=${n}&dirflg=${mode === "walk" ? "w" : "d"}`;
}

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const r = 6_371_000;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

function travelMinutes(meters: number, mode: TravelMode): number {
  const speed = TRAVEL_MODES.find((m) => m.id === mode)?.mPerMin ?? 75;
  return Math.max(1, Math.round((meters * 1.25) / speed));
}

function fmtDistanceAndEta(meters: number, mode: TravelMode): string {
  const dist = meters < 1000 ? `${Math.round(meters)} 米` : `${(meters / 1000).toFixed(1)} 公里`;
  return `${dist}, 约 ${travelMinutes(meters, mode)} 分钟`;
}

export function traceEstimate(location: string): string {
  const place = resolveCampusPlace(location);
  if (!place) return ui(location ? "按地点查找" : "地点待定");
  const origin = getSavedOrigin();
  const mode = getSavedTravelMode();
  const modeLabel = TRAVEL_MODES.find(option => option.id === mode)?.label ?? "步行";
  const meters = distanceMeters(origin?.lat ?? CAMPUS_CENTER[0], origin?.lng ?? CAMPUS_CENTER[1], place.lat, place.lng);
  return ui(origin ? "{mode}约 {count} 分钟" : "从校内中心{mode}约 {count} 分钟", { mode: ui(modeLabel), count: travelMinutes(meters, mode) });
}

export interface TraceStop extends CampusEvent {
  place: { name: string; lat: number; lng: number } | null;
}

export function PilotTraceView({ data, sources, date, stopId, permissionPlatform, onOpenRef }: {
  data: PilotData;
  sources: CampusAgendaData;
  date?: string;
  stopId?: string;
  permissionPlatform: string;
  onOpenRef: (ref: EntityRef) => void;
}) {
  const nativeLocation = hasNativeLocation(permissionPlatform);
  const [scope, setScope] = useState<"today" | "tomorrow" | "week" | "exams" | "date">(date ? "date" : "today");
  const [mode, setMode] = useState<TravelMode>(() => getSavedTravelMode());
  const [mapApp, setMapApp] = useState<MapApp>(() => getSavedMapApp());
  const [origin, setOrigin] = useState<GeoOrigin | null>(() => getSavedOrigin());
  const [geoNote, setGeoNote] = useState<string>("");
  const [geoStatus, setGeoStatus] = useState<DevicePermission>("prompt");
  const [locating, setLocating] = useState(false);
  const locationPending = useRef(false);
  const [selectedId, setSelectedId] = useState<string | null>(stopId ?? null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);

  const todayKey = campusDate();
  const tomorrowKey = shiftCampusDate(todayKey, 1);
  const weekEndKey = shiftCampusDate(todayKey, 7);
  const allStops = useMemo<TraceStop[]>(() => buildCampusAgenda(data, sources, todayKey)
    .filter(item => item.location)
    .map(item => ({ ...item, place: resolveCampusPlace(item.location) })), [data, sources, todayKey]);

  useEffect(() => {
    if (date) setScope("date");
    if (stopId) setSelectedId(stopId);
  }, [date, stopId]);

  const counts = useMemo(
    () => ({
      today: allStops.filter((s) => s.date === todayKey).length,
      tomorrow: allStops.filter((s) => s.date === tomorrowKey).length,
      week: allStops.filter((s) => s.date >= todayKey && s.date <= weekEndKey).length,
      exams: allStops.filter((s) => s.kind === "exam").length,
    }),
    [allStops, todayKey, tomorrowKey, weekEndKey],
  );

  /* 今日无带地点日程时，自动落到有日程的最近档位（明日 → 近 7 天 → 考试） */
  const autoPickedRef = useRef(false);
  useEffect(() => {
    if (date || autoPickedRef.current) return;
    if (counts.today > 0) {
      autoPickedRef.current = true;
      return;
    }
    if (counts.tomorrow > 0) {
      autoPickedRef.current = true;
      setScope("tomorrow");
    } else if (counts.week > 0) {
      autoPickedRef.current = true;
      setScope("week");
    } else if (counts.exams > 0) {
      autoPickedRef.current = true;
      setScope("exams");
    }
  }, [counts, date]);

  const visible = useMemo(() => {
    if (scope === "date") return allStops.filter(s => s.date === date);
    if (scope === "today") return allStops.filter((s) => s.date === todayKey);
    if (scope === "tomorrow") return allStops.filter((s) => s.date === tomorrowKey);
    if (scope === "week") return allStops.filter((s) => s.date >= todayKey && s.date <= weekEndKey);
    return allStops.filter((s) => s.kind === "exam");
  }, [allStops, scope, todayKey, tomorrowKey, weekEndKey, date]);

  useEffect(() => {
    const el = mapElRef.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, { zoomControl: true, attributionControl: false }).setView(CAMPUS_CENTER, 15);
    L.tileLayer("https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}", {
      subdomains: ["1", "2", "3", "4"],
      maxZoom: 18,
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const raf = requestAnimationFrame(() => map.invalidateSize());
    return () => {
      cancelAnimationFrame(raf);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerRef.current;
    if (!map || !group) return;
    group.clearLayers();
    const points: L.LatLngExpression[] = [];

    if (origin) {
      L.circleMarker([origin.lat, origin.lng], {
        radius: 6,
        color: "#ffffff",
        weight: 2,
        fillColor: "#22252a",
        fillOpacity: 0.95,
      })
        .bindTooltip("当前位置")
        .addTo(group);
      points.push([origin.lat, origin.lng]);
    }

    for (const stop of visible) {
      if (!stop.place) continue;
      const active = stop.id === selectedId;
      const marker = L.circleMarker([stop.place.lat, stop.place.lng], {
        radius: active ? 9 : 7,
        color: "#ffffff",
        weight: 2,
        fillColor: active ? "#22252a" : stop.kind === "exam" ? "#a84545" : "#5c626c",
        fillOpacity: 0.95,
      })
        .bindTooltip(`${stop.title}, ${stop.location}`, { direction: "top" })
        .on("click", () => setSelectedId(stop.id))
        .addTo(group);
      if (active) marker.openTooltip();
      points.push([stop.place.lat, stop.place.lng]);
    }

    if (selectedId) {
      const target = visible.find((s) => s.id === selectedId)?.place;
      if (target) {
        map.panTo([target.lat, target.lng], { animate: true });
        return;
      }
    }
    if (points.length >= 2) {
      map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 16 });
    } else if (points.length === 1) {
      map.setView(points[0]!, 16);
    } else {
      map.setView(CAMPUS_CENTER, 15);
    }
  }, [visible, origin, selectedId]);

  const locate = useCallback(async () => {
    if (locationPending.current) return;
    locationPending.current = true;
    setLocating(true);
    setGeoNote("正在获取位置……");
    try {
      const [latitude, longitude] = await readDeviceLocation(nativeLocation);
      const [lng, lat] = wgs84ToGcj02(longitude, latitude);
      const next: GeoOrigin = { lng, lat, updatedAt: Date.now() };
      setOrigin(next);
      setSavedOrigin(next);
      setGeoStatus("granted");
      setGeoNote("已更新当前位置");
    } catch (error) {
      const status = permissionFailure(error);
      setGeoStatus(status);
      setGeoNote(locationFeedback(status));
      if (status === "unavailable") reportPilotError("trace.location", error);
    } finally {
      locationPending.current = false;
      setLocating(false);
    }
  }, [nativeLocation]);

  useEffect(() => {
    if (nativeLocation) void locate();
  }, [locate, nativeLocation]);

  const showLocationSettings = canOpenDevicePermissionSettings(permissionPlatform) && (geoStatus === "denied" || geoStatus === "services-off");
  useEffect(() => {
    if (!showLocationSettings) return;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      void locationPermission(true).then(status => {
        if (status === "granted") void locate();
      }).catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [locate, showLocationSettings]);

  const refLat = origin?.lat ?? CAMPUS_CENTER[0];
  const refLng = origin?.lng ?? CAMPUS_CENTER[1];
  const originLabel = origin ? "距当前位置" : "距清华园中心";

  return (
    <div className="pilot-trace">
      <header className="pt-head">
        <div className="pt-head-row">
          <div className="pt-head-main">
            <h1 className="pt-head-title">寻迹</h1>
            <span className="pt-head-sub">{ui(geoNote || originLabel)}</span>
            {showLocationSettings &&
              <button type="button" className="pilot-tool" onClick={() => {
                void openDevicePermissionSettings(permissionPlatform, "location").catch(error => reportPilotError("trace.settings", error));
              }}>{ui("打开定位设置")}</button>}
          </div>
          <div className="pilot-trace-controls">
            <div className="pt-seg" role="tablist">
              {(
                [
                  ...(date ? [["date", date.slice(5)]] as const : []),
                  ["today", `今日 ${counts.today}`],
                  ["tomorrow", `明日 ${counts.tomorrow}`],
                  ["week", `近 7 天 ${counts.week}`],
                  ["exams", `考试 ${counts.exams}`],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={scope === id} className="pt-seg-btn" onClick={() => setScope(id)}>
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className="pt-head-link" onClick={() => onOpenRef(calendarRef(scope === "date" ? date : scope === "tomorrow" ? tomorrowKey : todayKey))}>日历</button>
            <button type="button" className="pt-head-link" disabled={locating} onClick={() => void locate()}>
              {ui(origin ? "刷新定位" : "定位")}
            </button>
          </div>
        </div>
      </header>

      <div className="pilot-trace-grid">
        <div className="pilot-trace-map" ref={mapElRef} aria-label="清华校园寻迹地图" />

        <section className="pilot-trace-panel">
          <div className="pt-card-head">
            <div className="pt-card-label">行程 ({visible.length})</div>
          </div>
          <div className="pilot-trace-list">
            {visible.length === 0 ? (
              <div className="pt-metric-hint">当前范围没有带地点的日程</div>
            ) : (
              <div className="pt-stream">
                {visible.map((s) => {
                  const eta = s.place ? fmtDistanceAndEta(distanceMeters(refLat, refLng, s.place.lat, s.place.lng), mode) : "按名称检索";
                  return (
                    <div
                      key={s.id}
                      className={s.id === selectedId ? "pilot-trace-row is-active" : "pilot-trace-row"}
                      onClick={() => setSelectedId(s.id)}
                    >
                      <div className="pt-stream-main">
                        <div className="pt-stream-title-row">
                          <span className="pt-stream-title">{s.title}</span>
                          {s.kind === "exam" && <span className="pt-stream-badge">考试</span>}
                        </div>
                        <div className="pt-stream-sub">
                          {[s.date.slice(5), s.time, s.location, eta].filter(Boolean).join(", ")}
                        </div>
                      </div>
                      <div className="pt-row-right">
                        {s.ref && (
                          <button
                            type="button"
                            className="pt-head-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenRef(s.ref!);
                            }}
                          >
                            课程详情
                          </button>
                        )}
                        <a
                          className="pt-head-link"
                          href={buildNavUrl(mapApp, s.location, mode)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          导航 ↗
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="pilot-trace-foot">
            <div className="pilot-trace-seg" role="group" aria-label="出行方式">
              {TRAVEL_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="pilot-trace-opt"
                  aria-pressed={mode === m.id}
                  onClick={() => {
                    setMode(m.id);
                    setSavedTravelMode(m.id);
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="pilot-trace-seg" role="group" aria-label="地图应用">
              {MAP_APPS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="pilot-trace-opt"
                  aria-pressed={mapApp === a.id}
                  onClick={() => {
                    setMapApp(a.id);
                    setSavedMapApp(a.id);
                  }}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
