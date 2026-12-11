import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime, openMacPrivacySettings, type PilotPlatformInfo } from "./runtimeBridge.ts";

export function devicePlatform(info?: PilotPlatformInfo | null): string {
  return isTauriRuntime() ? info?.os ?? "pending" : "web";
}

export function hasNativeLocation(platform: string): boolean {
  return platform === "macos" || platform === "ios" || platform === "android" || platform === "windows";
}

export function hasNativeNotifications(platform: string): boolean {
  return hasNativeLocation(platform);
}

type PermissionKind = "location" | "notification" | "capsule" | "microphone" | "speech";

export async function openDevicePermissionSettings(platform: string, kind: PermissionKind): Promise<void> {
  if (platform === "macos") {
    const panes = { location: "LocationServices", notification: "Notifications", capsule: "Notifications",
      microphone: "Microphone", speech: "SpeechRecognition" } as const;
    return openMacPrivacySettings(panes[kind]);
  }
  if (!await invoke<boolean>("pilot_permission_settings", { kind })) throw new Error("PERMISSION_SETTINGS_UNAVAILABLE");
}

export const canOpenDevicePermissionSettings = (platform: string): boolean => hasNativeNotifications(platform);


export type DevicePermission = "granted" | "prompt" | "denied" | "restricted" | "services-off" | "unsupported" | "unavailable";
let pendingNativeLocation: Promise<[number, number]> | undefined;
let pendingNativeNotifications: Promise<DevicePermission> | undefined;

export function permissionFailure(error: unknown): DevicePermission {
  const code = error instanceof Error ? error.message : error;
  return code === "prompt" || code === "denied" || code === "restricted" || code === "services-off" || code === "unsupported"
    ? code : "unavailable";
}

export async function locationPermission(native: boolean): Promise<DevicePermission> {
  if (native) return invoke<DevicePermission>("pilot_location_status");
  if (!navigator.geolocation) return "unsupported";
  try {
    return (await navigator.permissions?.query({ name: "geolocation" }))?.state ?? "prompt";
  } catch {
    return "prompt";
  }
}

export async function readDeviceLocation(native: boolean): Promise<[latitude: number, longitude: number]> {
  if (native && !pendingNativeLocation) {
    pendingNativeLocation = invoke<[number, number]>("pilot_location_read")
      .finally(() => { pendingNativeLocation = undefined; });
  }
  const [lat, lng] = native
    ? await pendingNativeLocation!
    : await new Promise<[number, number]>((resolve, reject) => {
      if (!navigator.geolocation) { reject("unsupported"); return; }
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => resolve([coords.latitude, coords.longitude]),
        error => reject(error.code === 1 ? "denied" : "unavailable"),
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 },
      );
    });
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    throw new Error("unavailable");
  }
  return [lat, lng];
}

export function locationFeedback(status: DevicePermission): string {
  switch (status) {
    case "denied": return "定位权限未开启";
    case "restricted": return "定位受系统限制";
    case "services-off": return "系统定位服务未开启";
    case "prompt": return "定位授权尚未完成";
    case "unsupported": return "当前环境不支持定位接口";
    default: return "暂时无法获取当前位置";
  }
}

export async function notificationPermission(native: boolean, request = false): Promise<DevicePermission> {
  if (native) {
    if (!request) return invoke<DevicePermission>("pilot_notification_permission", { request: false });
    pendingNativeNotifications ??= invoke<DevicePermission>("pilot_notification_permission", { request: true })
      .finally(() => { pendingNativeNotifications = undefined; });
    return pendingNativeNotifications;
  }
  if (typeof Notification === "undefined") return "unsupported";
  const current = Notification.permission;
  const status = request && current === "default" ? await Notification.requestPermission() : current;
  return status === "default" ? "prompt" : status;
}

export async function sendTestNotification(native: boolean): Promise<boolean> {
  if (native) return invoke<boolean>("pilot_notification_test");
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
  new Notification("PilotTHU", { body: "本地通知已就绪 · Local notifications are ready." });
  return true;
}
