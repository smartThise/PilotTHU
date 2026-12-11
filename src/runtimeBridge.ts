export interface PilotPlatformInfo {
  os: string;
  arch: string;
  backendMode: "sidecar" | "native-mobile" | "web";
  version: string;
}

export interface NativeFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  followRedirects?: boolean;
  timeoutMs?: number;
}

export interface NativeFetchResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
  bodyBase64?: string;
  sessionGeneration?: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isAndroidRuntime(): boolean {
  return isTauriRuntime() && /\bAndroid\b/i.test(navigator.userAgent);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const mod = await import("@tauri-apps/api/core");
  return mod.invoke<T>(cmd, args);
}

export function saveAndroidFile(path: string, name: string): Promise<boolean> {
  return tauriInvoke("pilot_save_android_file", { path, name });
}

export function startAndroidBackend(): Promise<void> {
  return tauriInvoke("pilot_start_android_backend");
}

export async function openCampusExternal(url: string) {
  await tauriInvoke("plugin:opener|open_url", { url });
}

export function openMacPrivacySettings(permission: "Microphone" | "SpeechRecognition" | "LocationServices" | "Notifications") {
  return openCampusExternal(permission === "Notifications"
    ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
    : `x-apple.systempreferences:com.apple.preference.security?Privacy_${permission}`);
}

export async function pilotServiceWeb(service: "cloud" | "yuketang", action: "open" | "read" | "close") {
  return tauriInvoke<string | null>("pilot_service_web", { service, action });
}

export async function getPlatformInfo(): Promise<PilotPlatformInfo> {
  if (!isTauriRuntime()) {
    return { os: "web", arch: "unknown", backendMode: "sidecar", version: "0.0.1" };
  }
  try {
    return await tauriInvoke<PilotPlatformInfo>("pilot_platform_info");
  } catch {
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return {
      os: mobile ? (/Android/i.test(navigator.userAgent) ? "android" : "ios")
        : /Macintosh/i.test(navigator.userAgent) ? "macos" : "desktop",
      arch: "unknown",
      backendMode: mobile ? "native-mobile" : "sidecar",
      version: "0.0.1",
    };
  }
}

export async function pilotNativeFetch(request: NativeFetchRequest): Promise<NativeFetchResponse> {
  if (!isTauriRuntime()) {
    throw new Error("NATIVE_FETCH_UNAVAILABLE");
  }
  return tauriInvoke<NativeFetchResponse>("pilot_native_fetch", { request });
}

export function clearNativeCampusSession(): Promise<void> {
  return tauriInvoke("pilot_native_clear_session");
}

export function seedNativeCampusCookie(url: string, pair: string, path: string, generation?: number): Promise<void> {
  return tauriInvoke("pilot_native_seed_campus_cookie", { url, pair, path, generation });
}

export function androidCampusCredentials(action: "read" | "write" | "clear", value?: string): Promise<string | null> {
  return tauriInvoke("pilot_android_credentials", { action, value });
}
