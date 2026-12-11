import { pilotFetch } from "./diagnostics.ts";
import { useCallback, useEffect, useRef, useState } from "react";

export interface TwoFactorMethodInfo {
  type: string;
  name?: string;
  detail?: string;
}

export interface TwoFactorState {
  pending?: boolean;
  selected?: string | null;
  methods: TwoFactorMethodInfo[];
  message?: string;
}

export interface SessionSnapshot {
  status: "idle" | "loading" | "logged-out" | "2fa" | "ready";
  user: string | null;
  epoch?: number;
  hasCredentials: boolean;
  dataDir: string | null;
  error: string | null;
  twoFactor: TwoFactorState | null;
  login: (username: string, password: string, trustDevice?: boolean, rememberCredentials?: boolean) => Promise<void>;
  choose2FA: (type: string) => Promise<void>;
  submit2FA: (type: string, code: string, trustDevice?: boolean, rememberCredentials?: boolean) => Promise<void>;
  send2FA: (type: string) => Promise<void>;
  cancel2FA: () => Promise<void>;
  logout: () => Promise<void>;
  refresh: (verify?: boolean) => Promise<SessionRefresh>;
}

export type SessionRefresh = "ready" | "2fa" | "logged-out" | "error";

interface RawAuthSession {
  state?: string;
  account?: string | null;
  epoch?: number;
  authenticated?: boolean;
  twoFactor?: {
    pending?: boolean;
    selected?: string | null;
    methods?: Array<{ type?: string; name?: string; detail?: string }>;
    message?: string;
  } | null;
}

interface AuthApiResponse {
  ok?: boolean;
  code?: string;
  message?: string;
  hasCredentials?: boolean;
  dataDir?: string;
  value?: RawAuthSession & {
    methods?: Array<{ type?: string; name?: string; detail?: string }>;
    selected?: string | null;
  };
  session?: RawAuthSession;
}

const ERROR_TEXT = {
  AUTH_INVALID_CREDENTIALS: "学号或密码不正确，请重新检查",
  AUTH_CODE_REQUIRED: "请输入二次验证码",
  AUTH_INVALID_CODE: "验证码错误或已过期，请重试",
  AUTH_2FA_CODE_INVALID: "验证码错误或已过期，请重试",
  AUTH_2FA_SEND_COOLDOWN: "验证码已发送，请稍后再试",
  AUTH_IN_PROGRESS: "已有登录请求正在进行，请稍候",
  AUTH_REQUEST_FAILED: "校园登录未完成，请检查账号或网络后重试",
  NETWORK_REQUEST_FAILED: "暂时无法连接校园认证，请稍后重试",
  ANDROID_CREDENTIAL_STORAGE_FAILED: "系统未能保存登录信息，请解锁设备后重试",
  AUTH_LOGIN_IN_PROGRESS: "已有登录请求正在进行，请稍候",
  AUTH_RATE_LIMITED: "尝试过于频繁，请稍后再试",
  UNAUTHORIZED: "本地会话凭证已失效，请重启 PilotTHU 应用",
  CONFIRMATION_REQUIRED: "该操作需要确认",
  BACKEND_UNREACHABLE: "无法连接到 PilotTHU 独立后端服务",
} as const;

function friendlyError(code?: string, fallback?: string): string {
  if (code && code in ERROR_TEXT) return ERROR_TEXT[code as keyof typeof ERROR_TEXT];
  if (fallback && fallback.trim() && fallback !== code) return fallback.trim();
  return code ? `登录未完成 (${code})` : "登录未完成，请稍后重试";
}

function parseMethods(raw: unknown): TwoFactorMethodInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((m) => {
      const obj = (m ?? {}) as { type?: unknown; name?: unknown; detail?: unknown };
      const type = String(obj.type ?? "").trim();
      if (!type) return null;
      return {
        type,
        ...(typeof obj.name === "string" && obj.name ? { name: obj.name } : {}),
        ...(typeof obj.detail === "string" && obj.detail ? { detail: obj.detail } : {}),
      };
    })
    .filter((x): x is TwoFactorMethodInfo => x !== null);
}

function toTwoFactor(session?: RawAuthSession | null, value?: AuthApiResponse["value"]): TwoFactorState | null {
  const tf = session?.twoFactor;
  const methods = parseMethods(tf?.methods?.length ? tf.methods : value?.methods);
  const isPending = session?.state === "2fa" || session?.state === "need-2fa" || value?.state === "2fa" || value?.state === "need-2fa" || tf?.pending === true;
  if (!isPending && methods.length === 0) return null;
  return {
    pending: true,
    selected: (tf?.selected ?? value?.selected ?? methods[0]?.type ?? null) as string | null,
    methods: methods.length > 0 ? methods : [{ type: "sms", name: "短信验证码" }],
    ...(typeof tf?.message === "string" && tf.message ? { message: tf.message } : {}),
  };
}

async function postAuth(payload: Record<string, unknown>): Promise<AuthApiResponse> {
  const res = await pilotFetch("/__pilot/real/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    ...(payload.action === "restore" ? { signal: AbortSignal.timeout(40_000) } : {}),
  });
  let parsed: AuthApiResponse = {};
  try {
    parsed = (await res.json()) as AuthApiResponse;
  } catch {
    /* ignore */
  }
  if (res.status === 401) {
    return { ok: false, code: "UNAUTHORIZED" };
  }
  return parsed;
}

/**
 * Independent PilotTHU session host communicating solely with PilotTHU's own
 * same-origin loopback backend (`/__pilot/real/auth`). Never connects to OneTHU CLI.
 */
export function RealSessionHost({
  enabled,
  onSession,
  onAuthenticated,
  onRestoreFailed,
}: {
  enabled: boolean;
  onSession: (s: SessionSnapshot | null) => void;
  onAuthenticated?: () => void;
  onRestoreFailed?: () => void;
}) {
  const [status, setStatus] = useState<SessionSnapshot["status"]>("idle");
  const [user, setUser] = useState<string | null>(null);
  const [epoch, setEpoch] = useState<number>();
  const [hasCredentials, setHasCredentials] = useState(false);
  const [dataDir, setDataDir] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [twoFactor, setTwoFactor] = useState<TwoFactorState | null>(null);
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;
  const onAuthRef = useRef(onAuthenticated);
  onAuthRef.current = onAuthenticated;
  const onRestoreFailedRef = useRef(onRestoreFailed);
  onRestoreFailedRef.current = onRestoreFailed;
  const refreshRef = useRef<Promise<SessionRefresh> | null>(null);
  const authRevision = useRef(0);

  const applyResponse = useCallback((res: AuthApiResponse, notifyOnReady: boolean) => {
    if (typeof res.hasCredentials === "boolean") setHasCredentials(res.hasCredentials);
    if (typeof res.dataDir === "string" && res.dataDir) setDataDir(res.dataDir);
    const sess = res.session ?? (res.value && typeof res.value === "object" ? res.value : undefined);
    if (typeof sess?.epoch === "number") setEpoch(sess.epoch);
    const tf = toTwoFactor(sess, res.value);
    if (sess?.authenticated === true || sess?.state === "ready" || res.value?.state === "ready") {
      setStatus("ready");
      setUser(typeof sess?.account === "string" ? sess.account : null);
      setTwoFactor(null);
      setError(null);
      if (notifyOnReady) onAuthRef.current?.();
      return "ready" as const;
    }
    if (tf) {
      setStatus("2fa");
      setUser(typeof sess?.account === "string" ? sess.account : null);
      setTwoFactor(tf);
      setError(res.ok === false ? friendlyError(res.code, res.message) : null);
      return "2fa" as const;
    }
    setStatus("logged-out");
    setUser(typeof sess?.account === "string" ? sess.account : null);
    setTwoFactor(null);
    setError(res.ok === false ? friendlyError(res.code, res.message) : null);
    return "logged-out" as const;
  }, []);

  const refresh = useCallback((verify = false) => {
    if (refreshRef.current) return refreshRef.current;
    const revision = authRevision.current;
    setStatus(prev => prev === "idle" ? "loading" : prev);
    const request = (async (): Promise<SessionRefresh> => {
      try {
        const response = await pilotFetch("/__pilot/real/status", {
          headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error(response.status === 401 ? "UNAUTHORIZED" : "BACKEND_UNREACHABLE");
        const data = await response.json() as AuthApiResponse;
        const session = data.session;
        const canRestore = session?.state !== "2fa" && session?.twoFactor?.pending !== true &&
          (verify || (session?.authenticated !== true && session?.state !== "ready" && Boolean(session?.account)));
        const updated = canRestore ? await postAuth({ action: "restore", verify }) : data;
        if (revision !== authRevision.current) return "error";
        if (!updated.session && !updated.value) throw new Error(updated.code ?? "BACKEND_UNREACHABLE");
        const outcome = applyResponse(updated, false);
        if (outcome === "2fa") return outcome;
        return updated.ok === false ? "error" : outcome;
      } catch (error) {
        if (revision !== authRevision.current) return "error";
        setStatus(prev => prev === "ready" || prev === "2fa" ? prev : "logged-out");
        setError(error instanceof Error && error.message === "UNAUTHORIZED" ? ERROR_TEXT.UNAUTHORIZED : ERROR_TEXT.BACKEND_UNREACHABLE);
        return "error";
      }
    })();
    refreshRef.current = request;
    void request.finally(() => { if (refreshRef.current === request) refreshRef.current = null; });
    return request;
  }, [applyResponse]);

  const login = useCallback(
    async (username: string, password: string, trustDevice = true, rememberCredentials = true) => {
      const revision = ++authRevision.current;
      setError(null);
      try {
        const res = await postAuth({ action: "login", username: username.trim(), password, trustDevice, rememberCredentials });
        if (revision === authRevision.current) applyResponse(res, true);
      } catch {
        setError(ERROR_TEXT.BACKEND_UNREACHABLE);
      }
    },
    [applyResponse],
  );

  const choose2FA = useCallback(
    async (type: string) => {
      setError(null);
      try {
        const res = await postAuth({ action: "choose", type });
        setTwoFactor((prev) => (prev ? { ...prev, selected: type } : prev));
        if (res.ok === false) setError(friendlyError(res.code, res.message));
        else applyResponse(res, false);
      } catch {
        setError(ERROR_TEXT.BACKEND_UNREACHABLE);
      }
    },
    [applyResponse],
  );

  const send2FA = useCallback(
    async (type: string) => {
      setError(null);
      try {
        const res = await postAuth({ action: "send", type });
        if (res.ok === false) setError(friendlyError(res.code, res.message));
      } catch {
        setError(ERROR_TEXT.BACKEND_UNREACHABLE);
      }
    },
    [],
  );

  const submit2FA = useCallback(
    async (type: string, code: string, trustDevice = true, rememberCredentials = true) => {
      const revision = ++authRevision.current;
      setError(null);
      try {
        const res = await postAuth({ action: "verify", type, code: code.trim(), trustDevice, rememberCredentials });
        if (revision === authRevision.current) applyResponse(res, true);
      } catch {
        setError(ERROR_TEXT.BACKEND_UNREACHABLE);
      }
    },
    [applyResponse],
  );

  const cancel2FA = useCallback(async () => {
    ++authRevision.current;
    setError(null);
    try {
      const res = await postAuth({ action: "cancel" });
      applyResponse(res, false);
    } catch {
      setTwoFactor(null);
      setStatus("logged-out");
    }
  }, [applyResponse]);

  const logout = useCallback(async () => {
    if (!window.confirm("确认退出当前 PilotTHU 账号登录？")) return;
    ++authRevision.current;
    setError(null);
    try {
      const res = await postAuth({ action: "logout", confirm: true });
      applyResponse(res, false);
      onAuthRef.current?.();
    } catch {
      setError(ERROR_TEXT.BACKEND_UNREACHABLE);
    }
  }, [applyResponse]);

  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      setUser(null);
      setError(null);
      setTwoFactor(null);
      onSessionRef.current(null);
      return;
    }
    let active = true;
    void refresh().then(result => {
      if (!active) return;
      if (result === "ready") onAuthRef.current?.();
      if (result === "error") onRestoreFailedRef.current?.();
    });
    return () => { active = false; ++authRevision.current; refreshRef.current = null; };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || status === "idle") return;
    onSessionRef.current({
      status,
      user,
      epoch,
      hasCredentials,
      dataDir,
      error,
      twoFactor,
      login,
      choose2FA,
      submit2FA,
      send2FA,
      cancel2FA,
      logout,
      refresh,
    });
  }, [enabled, status, user, epoch, hasCredentials, dataDir, error, twoFactor, login, choose2FA, submit2FA, send2FA, cancel2FA, logout, refresh]);

  return null;
}
