import { isAndroidRuntime } from "./runtimeBridge.ts";
import { androidBackendFetch } from "./androidBackend.ts";
interface Diagnostic {
  at: string;
  operation: string;
  code: string;
  status?: number;
  count: number;
}

const KEY = "pilotthu.diagnostics.v1";
const LIMIT = 80;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const OPERATION = /^[a-z][a-zA-Z0-9./-]{1,63}$/;
const listeners = new Set<() => void>();
const disconnectListeners = new Set<() => void>();
const CAMPUS_CONNECTION_CODES = new Set([
  "UNAUTHORIZED", "AUTH_REQUIRED", "AUTH_SESSION_CLOSED", "SESSION_NOT_READY", "SCHOOL_SESSION_REQUIRED",
  "CAMPUS_SERVICE_SSO_REQUIRED", "CAMPUS_INFO_SESSION_REQUIRED", "LEARN_SESSION_UNAVAILABLE", "XK_AUTH_REQUIRED",
]);

export function subscribeCampusDisconnect(listener: () => void) {
  disconnectListeners.add(listener);
  return () => { disconnectListeners.delete(listener); };
}

function notifyCampusDisconnect(source: string, code?: unknown, status?: number) {
  if (!/^real\/(?:status|snapshot|auth|call)$|^(?:info|learn|card|cloud|gitlab|xk)\.|^xk\/(?:bootstrap|search|queue)$/.test(source)) return;
  if (status === 401 || (status && status >= 500) || code === "NETWORK_REQUEST_FAILED" ||
      (typeof code === "string" && CAMPUS_CONNECTION_CODES.has(code))) {
    for (const listener of disconnectListeners) listener();
  }
}

function storage(): Diagnostic[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(value)) return value.filter(item => item && typeof item.at === "string" &&
      OPERATION.test(item.operation) && CODE.test(item.code) && Number.isInteger(item.count)).slice(-LIMIT);
  } catch { /* Storage is optional. */ }
  return [];
}

let records = storage();
export const diagnosticsSnapshot = () => records;
export function subscribeDiagnostics(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function errorCode(reason: unknown) {
  const detail = reason as { code?: unknown; error?: { code?: unknown } } | null;
  const candidate = detail?.code ?? detail?.error?.code ?? (reason instanceof Error ? reason.message : reason);
  return typeof candidate === "string" && CODE.test(candidate) ? candidate : undefined;
}

export function campusFailureText(reason: unknown, fallback: string) {
  const code = errorCode(reason);
  if (code === "XK_SEMESTER_INVALID") return "请选择有效学期";
  if (code === "XK_SESSION_CHANGED") return "校园会话已变更，请先核对当前选课结果";
  if (code && CAMPUS_CONNECTION_CODES.has(code)) return "校园连接已断开，请重新连接";
  return fallback;
}

export function needsCampusSignIn(reason: unknown) {
  const code = errorCode(reason);
  return code !== undefined && CAMPUS_CONNECTION_CODES.has(code);
}

export function reportPilotError(operation: string, reason?: unknown, status?: number) {
  if (reason instanceof Error && reason.name === "AbortError") return;
  const code = errorCode(reason) ?? (status && status >= 400 ? `HTTP_${status}` : "REQUEST_FAILED");
  const source = OPERATION.test(operation) ? operation : "pilot.unknown";
  const at = new Date().toISOString();
  const previous = [...records].reverse().find(item => item.operation === source && item.code === code && item.status === status);
  const matching = previous && Date.now() - Date.parse(previous.at) < 60_000;
  const entry: Diagnostic = { at, operation: source, code, count: matching ? previous.count + 1 : 1, ...(status ? { status } : {}) };
  records = [...records.filter(item => !matching || item !== previous), entry].slice(-LIMIT);
  try { localStorage.setItem(KEY, JSON.stringify(records)); } catch { /* Keep the in-memory copy. */ }
  for (const listener of listeners) listener();
}

export function diagnosticText() {
  return ["PilotTHU 报错记录", ...records.map(item =>
    `${item.at}  ${item.operation}  ${item.code}${item.status ? ` (HTTP ${item.status})` : ""}${item.count > 1 ? ` ×${item.count}` : ""}`)].join("\n");
}

export async function copyDiagnosticText() {
  const value = diagnosticText();
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const input = document.createElement("textarea");
    const previous = document.activeElement;
    input.value = value;
    input.style.cssText = "position:fixed;opacity:0;inset:0;pointer-events:none";
    document.body.append(input);
    input.select();
    try { return document.execCommand("copy"); }
    catch { return false; }
    finally {
      input.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  }
}

function operationFor(input: string, operation?: string) {
  return operation ?? /^\/__pilot\/([a-z-]+(?:\/[a-z-]+)?)(?=[?/]|$)/.exec(input)?.[1] ?? "pilot.request";
}

export async function pilotFetch(input: string, init?: RequestInit, operation?: string) {
  const source = operationFor(input, operation);
  try {
    const response = isAndroidRuntime() && input.startsWith("/__pilot/")
      ? await androidBackendFetch(input, init) : await fetch(input, init);
    if (!response.ok) reportPilotError(source, undefined, response.status);
    if (!response.ok) notifyCampusDisconnect(source, undefined, response.status);
    const parse = response.json.bind(response);
    response.json = async () => {
      let payload;
      try { payload = await parse(); }
      catch (error) {
        reportPilotError(source, "INVALID_RESPONSE_JSON", response.status);
        throw error;
      }
      if (payload?.ok === false || (!response.ok && errorCode(payload))) {
        reportPilotError(source, payload, response.status);
        notifyCampusDisconnect(source, payload?.code ?? payload?.error?.code);
      }
      const errors = payload?.errors ?? (payload?.ok && payload?.value?.errors);
      if (errors && typeof errors === "object" && !Array.isArray(errors)) {
        for (const [key, problem] of Object.entries(errors)) {
          const area = key.split(":")[0]?.replace(/[^a-zA-Z0-9-]/g, "");
          reportPilotError(area ? `${source}.${area}` : source, problem);
          if (["user", "schedule", "courses", "semester"].includes(area ?? "")) notifyCampusDisconnect(source, problem);
        }
      }
      return payload;
    };
    return response;
  } catch (error) {
    if (init?.signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    reportPilotError(source, "NETWORK_REQUEST_FAILED");
    notifyCampusDisconnect(source, "NETWORK_REQUEST_FAILED");
    throw error;
  }
}

export async function requestPilotJson<T>(input: string, init?: RequestInit, operation?: string): Promise<T> {
  const response = await pilotFetch(input, init, operation);
  return (await response.json()) as T;
}
