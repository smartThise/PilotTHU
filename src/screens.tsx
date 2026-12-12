import { ui } from "@pilotthu/gui";
import type { AtomManifest, EntityRef } from "@pilotthu/brain";
import { DeadlineTime, FlowCanvas, isImeKey, useIfgoFeed, type AtomHost, type OrbItem } from "@pilotthu/gui";
import { setUiLocale, UI_LOCALES, useUiLocale, type UiLocale } from "@pilotthu/gui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import markSvgRaw from "./pilotthu-mark.svg?raw";
import { copyDiagnosticText, diagnosticsSnapshot, reportPilotError, subscribeDiagnostics } from "./diagnostics.ts";
import type { LearningSyncControls } from "./learningSync.ts";
import { CommandAccessPanel } from "./commandAccess.tsx";
import type { DaemonOperation } from "./opRunner.tsx";
import { ThirdPartyAuthPanel } from "./integrationsPanel.tsx";
import type { PilotPlatformInfo } from "./runtimeBridge.ts";
import { invoke } from "@tauri-apps/api/core";
import { canOpenDevicePermissionSettings, devicePlatform, hasNativeLocation, hasNativeNotifications,
  locationFeedback, locationPermission, notificationPermission, openDevicePermissionSettings, permissionFailure, readDeviceLocation, sendTestNotification,
  type DevicePermission } from "./devicePermissions.ts";
import type { SessionSnapshot } from "./session.tsx";
import { STARTUP_PAGES, type StartupPage } from "./startup.ts";
import {
  getSavedMapApp,
  getSavedTravelMode,
  MAP_APPS,
  setSavedMapApp,
  setSavedOrigin,
  setSavedTravelMode,
  TRAVEL_MODES,
  wgs84ToGcj02,
  type MapApp,
  type TravelMode,
} from "./traceView.tsx";

/** 品牌标：一枚向上指的纸飞机 */
/** 品牌标：直接复用 pilotthu-mark.svg（纸飞机镂空二校门，单源跟随 currentColor 适配浅/深色） */
function LogoMark({ size = 54 }: { size?: number }) {
  return (
    <span
      className="pilot-logo"
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: markSvgRaw }}
    />
  );
}

export function MessagesButton({ open, urgentCount, onClick }: { open: boolean; urgentCount: number; onClick: () => void }) {
  const label = urgentCount > 0
    ? ui("消息，48 小时内有 {count} 项作业截止", { count: String(urgentCount) })
    : ui("消息");
  return (
    <button type="button" className="pilot-message-btn" aria-label={label} title={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onClick();
      }}>
      <svg className="pilot-message-glyph" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 4h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-5l-4.5 3v-3H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" />
        <path d="M8 9h8m-8 4h5" />
      </svg>
      {urgentCount > 0 && <span className="pilot-message-badge" aria-hidden="true">{urgentCount > 99 ? "99+" : urgentCount}</span>}
    </button>
  );
}

/* ── 登录与二次验证共用 IFGO 雾层 ───────────────────────── */

export function Gate({
  session,
  platformInfo,
  note,
  inactive,
  leaving,
  onRetry,
  onMock,
  onBack,
  onSettings,
}: {
  session: SessionSnapshot | null;
  platformInfo?: PilotPlatformInfo | null;
  note?: string | null;
  inactive: boolean;
  leaving: boolean;
  onRetry?: () => void;
  onMock: () => void;
  onBack?: () => void;
  onSettings: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [trustDevice, setTrustDevice] = useState(true);
  const [rememberCredentials, setRememberCredentials] = useState(true);
  const [code, setCode] = useState("");
  const [selectedMethod, setSelectedMethod] = useState("");
  const [busy, setBusy] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);
  const twoFactor = session?.status === "2fa" ? session.twoFactor : null;
  const activeMethod = selectedMethod || twoFactor?.selected || twoFactor?.methods[0]?.type || "";
  const activeMethodInfo = twoFactor?.methods.find(m => m.type === activeMethod);
  const methodLabel = (type: string, index: number) => type === "mobile" || type === "sms" ? ui("短信验证码")
    : type === "wechat" ? ui("微信验证码") : type === "totp" ? ui("动态验证码") : ui("方式 {number}", { number: index + 1 });
  const campusUnavailable = platformInfo?.backendMode === "native-mobile" && platformInfo.os !== "android";
  const showForm = Boolean(session) && !campusUnavailable;
  const activeField = inactive || leaving || !showForm ? null : twoFactor ? "code" : "username";

  useEffect(() => {
    if (activeField) firstField.current?.focus({ preventScroll: true });
  }, [activeField]);

  const submit = () => {
    if (!session || busy || inactive || leaving) return;
    if (twoFactor) {
      const currentCode = code.trim();
      if (!currentCode) return;
      setBusy(true);
      setCode("");
      void session.submit2FA(activeMethod, currentCode, trustDevice, rememberCredentials).finally(() => setBusy(false));
    } else {
      if (!username.trim() || !password) return;
      setBusy(true);
      const currentPassword = password;
      setPassword("");
      void session.login(username.trim(), currentPassword, trustDevice, rememberCredentials).finally(() => setBusy(false));
    }
  };

  const title = ui(twoFactor ? "二次验证" : "登录 PilotTHU");
  const description = campusUnavailable
    ? ui("这台设备暂时无法登录校园服务。你可以先体验离线演示。")
    : twoFactor
      ? activeMethodInfo?.phoneSuffix ? ui("验证码将发送到尾号 {last4} 的手机", { last4: activeMethodInfo.phoneSuffix })
        : activeMethod === "totp" ? ui("请在验证器中查看动态验证码") : activeMethod === "wechat" ? ui("请在微信中查看验证码") : undefined
      : note ?? (session ? ui("清华统一身份认证") : ui("正在连接校园服务…"));

  return (
    <>
      {!inactive && !leaving && <div className="pilot-drag-strip" data-tauri-drag-region aria-hidden="true" />}
      <IfgoFog label={title} className="pilot-gate" inactive={inactive} leaving={leaving}
        onClose={busy ? undefined : onBack}>
        <header className="pilot-event-head">
          <h1 className="pilot-event-title">{title}</h1>
          {description && <p className="pilot-event-note">{description}</p>}
        </header>

        {showForm && (
          <form className="pilot-login-form" onSubmit={event => { event.preventDefault(); submit(); }}>
            {twoFactor ? (
              <>
                {twoFactor.methods.length > 1 && <div className="pt-pills" role="group" aria-label={ui("验证方式")}>
                  {twoFactor.methods.map((m, index) => (
                    <button key={m.type} type="button" className="pt-pill pt-pill--sm" aria-pressed={activeMethod === m.type}
                      disabled={busy} onClick={() => {
                        setSelectedMethod(m.type);
                        void session?.choose2FA(m.type);
                      }}>
                      {methodLabel(m.type, index)}
                    </button>
                  ))}
                </div>}
                <label className="pilot-field" key="code">
                  {ui("验证码")}
                  <input className="pilot-input" name="code" ref={firstField} value={code} inputMode="numeric"
                    autoComplete="one-time-code" onChange={event => setCode(event.target.value)} />
                </label>
              </>
            ) : (
              <>
                <label className="pilot-field" key="username">
                  {ui("学号 / 用户名")}
                  <input className="pilot-input" name="username" ref={firstField} value={username} autoComplete="username"
                    autoCapitalize="none" spellCheck={false} onChange={event => setUsername(event.target.value)} />
                </label>
                <label className="pilot-field">
                  {ui("密码")}
                  <input className="pilot-input" name="password" type="password" value={password} autoComplete="current-password"
                    onChange={event => setPassword(event.target.value)} />
                </label>
              </>
            )}

            {session?.error && <p className="pilot-login-error" role="alert">{ui(session.error)}</p>}
            <div className="pilot-login-options">
              <label className="pilot-check">
                <input type="checkbox" checked={trustDevice} onChange={event => setTrustDevice(event.target.checked)} />
                <span>{ui("信任此设备，下次自动恢复会话")}</span>
              </label>
              <label className="pilot-check">
                <input type="checkbox" checked={rememberCredentials} onChange={event => setRememberCredentials(event.target.checked)} />
                <span>{ui("记住账号密码，下次自动登录")}</span>
              </label>
            </div>
            <div className="pilot-login-actions">
              {twoFactor && <>
                {activeMethod !== "totp" && <button type="button" className="pilot-tool" disabled={busy} onClick={() => void session?.send2FA(activeMethod)}>
                  {ui("发送 / 重发验证码")}
                </button>}
                <button type="button" className="pilot-tool" disabled={busy} onClick={() => {
                  setCode("");
                  setSelectedMethod("");
                  void session?.cancel2FA();
                }}>
                  {ui("返回账号登录")}
                </button>
              </>}
              <button type="submit" className="pt-pill pt-pill--sm pilot-login-submit"
                disabled={busy || (twoFactor ? !code.trim() : !username.trim() || !password)}>
                {ui(twoFactor ? (busy ? "验证中……" : "验证并进入") : (busy ? "登录中……" : "登录"))}
              </button>
            </div>
          </form>
        )}

        <div className="pilot-login-actions pilot-login-footer">
          {onRetry && !twoFactor && !busy && !campusUnavailable &&
            <button type="button" className="pilot-tool" onClick={onRetry}>{ui("重新连接")}</button>}
          {onBack && <button type="button" className="pilot-tool" onClick={onBack}>{ui("返回")}</button>}
          <button type="button" className="pilot-tool" onClick={onMock}>{ui("离线演示")}</button>
          <button type="button" className="pilot-tool" onClick={() => onSettings()}>{ui("设置")}</button>
        </div>
      </IfgoFog>
    </>
  );
}

/* ── Canvas：流式画布（搜索药丸由壳层常驻） ─────────── */

export function CanvasScreen({
  manifest,
  host,
  backLabel,
  customBody,
  sectionNav,
  afterCanvas,
  onBack,
  onHome,
  onSettings,
}: {
  manifest: AtomManifest;
  host: AtomHost;
  backLabel?: string;
  customBody?: ReactNode;
  sectionNav?: ReactNode;
  afterCanvas?: ReactNode;
  onBack?: () => void;
  onHome?: () => void;
  onSettings: () => void;
}) {
  const isTimetable = manifest.entity.kind === "schedule";
  const isHomework = manifest.entity.kind === "homework";
  const timetableHost = isTimetable ? {
    ...host,
    timetableChrome: onBack && <button type="button" className="pt-seg-btn" onClick={onBack} aria-label={backLabel ? `返回 ${backLabel}` : ui("返回起点")}>‹</button>,
    timetableSettings: (
      <button type="button" className="pt-seg-btn pt-week-settings" aria-label={ui("设置")} title={ui("设置")} onClick={() => onSettings()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 3h4l.8 2.6 1.4.8 2.6-.6 2 3.5-1.8 2v1.6l1.8 2-2 3.5-2.6-.6-1.4.8-.8 2.4h-4l-.8-2.4-1.4-.8-2.6.6-2-3.5 1.8-2v-1.6l-1.8-2 2-3.5 2.6.6 1.4-.8L10 3Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    ),
  } : host;
  return (
    <div className={isTimetable ? "pilot-canvas-wrap pilot-timetable" : "pilot-canvas-wrap"}>
      <div className="pilot-canvas">
        {!isTimetable && <div className="pilot-topbar" data-tauri-drag-region>
          <div className="pilot-topbar-left">
            {onBack ? <button type="button" className="pilot-icon-btn" onClick={onBack} aria-label={backLabel ? `返回 ${backLabel}` : ui("返回起点")} title={backLabel ? `返回 ${backLabel}` : ui("返回起点")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 12H5" />
                <path d="M11 6l-6 6 6 6" />
              </svg>
            </button> : <span className="pilot-topbar-mark"><LogoMark size={23} /></span>}
            {onHome && (
              <button type="button" className="pilot-icon-btn" onClick={onHome} aria-label={ui("返回起点")} title={ui("返回起点")}>
                <LogoMark size={18} />
              </button>
            )}
          </div>
          <button type="button" className="pilot-text-btn" onClick={onSettings}>
            {ui("设置")}
          </button>
        </div>}
        <div className="pilot-canvas-inner">
          {sectionNav}
          {customBody ? (
            <div key={`${manifest.entity.kind}:${manifest.entity.id}`} className="pilot-custom-enter">
              {customBody}
            </div>
          ) : (
            <>
              <FlowCanvas
                key={`${manifest.entity.kind}:${manifest.entity.id}`}
                manifest={manifest}
                host={timetableHost}
                fillViewportAtom={isTimetable ? "week" : undefined}
                footer={isHomework ? afterCanvas : undefined}
              />
              {!isHomework && afterCanvas && <div className="pilot-after-canvas">{afterCanvas}</div>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── IFGO：一层雾，不是页面 ─────────────────────────── */

export interface IfgoView {
  src: EntityRef;
  ref: EntityRef;
  ranked: Array<{ option: { id: string; label: string; sublabel?: string; ref: EntityRef }; prob: number }>;
}

export function IfgoFog({ label, heading, status, leaving, inactive = false, onClose, children, className, showLabel = true, dismissOnBackdrop = true }: {
  label: string; heading?: string; status?: string; leaving?: boolean; inactive?: boolean; onClose?: () => void; children: ReactNode;
  className?: string; showLabel?: boolean; dismissOnBackdrop?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inactive) return;
    const previous = document.activeElement;
    const element = panel.current;
    if (!element?.contains(previous)) element?.focus({ preventScroll: true });
    return () => {
      if ((document.activeElement === document.body || element?.contains(document.activeElement)) &&
          previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [inactive]);
  const hidden = leaving || inactive;
  return (
    <div className={["pilot-ifgo", leaving && "is-leaving", className].filter(Boolean).join(" ")} role="dialog" aria-modal={hidden ? undefined : true}
      aria-label={label} aria-hidden={hidden || undefined} inert={hidden || undefined} ref={panel} tabIndex={-1}
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && !isImeKey(event.nativeEvent)) onClose?.(); }}>
      {dismissOnBackdrop && onClose
        ? <button type="button" className="pilot-ifgo-mist pilot-fog-watermark" aria-label={ui("关闭")} onClick={onClose} />
        : <div className="pilot-ifgo-mist pilot-fog-watermark" aria-hidden="true" />}
      <div className="pilot-ifgo-body">
        {showLabel && <div className="pilot-ifgo-label">{heading ? <h2 className="pilot-messages-heading">{heading}</h2> : <div className="pt-intents-brand">
          <span className="pilot-ifgo-wordmark">IFGO</span>
          {status && !hidden && <span className="pt-intents-status" role="status">{status}</span>}
        </div>}</div>}
        {children}
      </div>
    </div>
  );
}

export function IfgoOverlay({
  ifgo,
  displayOption,
  leaving,
  status,
  onPick,
  onClose,
}: {
  ifgo: IfgoView;
  displayOption: (option: IfgoView["ranked"][number]["option"]) => OrbItem;
  leaving?: boolean;
  status?: string;
  onPick: (option: IfgoView["ranked"][number]["option"]) => void;
  onClose: () => void;
}) {
  const { visible, viewport, sentinel } = useIfgoFeed(ifgo.ranked.map(item => ({ ...item, id: item.option.id })));
  return (
    <IfgoFog label={ui("IFGO 建议")} status={status} leaving={leaving} onClose={onClose}>
      <div className="pilot-ifgo-feed" data-short={visible.length < 2 || undefined} ref={viewport}>
        {visible.map(({ option }, index) => {
          const { label, path, hint, deadline } = displayOption(option);
          return (
            <button key={`${option.id}:${index}`} type="button" className="pilot-ifgo-line" onClick={() => onPick(option)}>
              <span>{label}</span>
              {(path || hint || deadline) && (
                <span className="pilot-ifgo-context">
                  {path && <span className="pilot-ifgo-path">{path}</span>}
                  {deadline ? <DeadlineTime deadline={deadline} /> :
                    hint && <span className="pilot-ifgo-sub">{hint}</span>}
                </span>
              )}
            </button>
          );
        })}
        <span ref={sentinel} className="pilot-ifgo-sentinel" aria-hidden="true" />
      </div>
    </IfgoFog>
  );
}

/* ── Settings：极简但每一项都接真状态与真操作 ─────── */

export type ThemePref = "system" | "light" | "dark";

export interface DiscoveredModelServer {
  name: string;
  endpoint: string;
  models: Array<{ id: string; role: "chat" | "embedding"; loaded?: boolean }>;
}

export interface SettingsProps {
  leaving?: boolean;
  platformInfo?: PilotPlatformInfo | null;
  user: string | null;
  accountNote?: string | null;
  hasCredentials?: boolean;
  dataDir?: string | null;
  mode: "mock" | "real";
  refreshKey?: number;
  theme: ThemePref;
  onTheme: (t: ThemePref) => void;
  startupPage: StartupPage;
  onStartupPage: (page: StartupPage) => void;
  cacheCount: number;
  voiceEnabled: boolean;
  voiceSupported: boolean;
  capsuleEnabled: boolean;
  onCapsuleChange: (enabled: boolean) => void;
  learningSync: LearningSyncControls;
  commands: DaemonOperation[];
  refreshCommandTrace: () => void;
  onOpenCommand: (name: string) => void;
  onVoiceEnabled: (value: boolean) => void;
  onClearCache: () => void;
  onReload?: () => void;
  onRelogin?: () => void;
  onSwitchMode: () => void;
  onOpenHub: (id: string, label: string) => void;
  onOpenGuide: () => void;
  onReset: () => void;
  onExport: () => void;
  onImport: (text: string) => void;
  onLogout?: () => void;
  onClose: () => void;
}

const THEME_LABEL: Record<ThemePref, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

function permLabel(state: DevicePermission): string {
  if (state === "granted") return ui("已允许");
  if (state === "denied") return ui("已拒绝");
  if (state === "restricted") return ui("受系统限制");
  if (state === "services-off") return ui("系统定位服务未开启");
  if (state === "prompt") return ui("未授权");
  return ui(state === "unavailable" ? "暂时无法读取" : "不支持");
}

export function SettingsDrawer(p: SettingsProps) {
  const locale = useUiLocale();
  const diagnostics = useSyncExternalStore(subscribeDiagnostics, diagnosticsSnapshot);
  const platform = devicePlatform(p.platformInfo);
  const nativeLocation = hasNativeLocation(platform);
  const nativeNotifications = hasNativeNotifications(platform);
  const deviceSettings = canOpenDevicePermissionSettings(platform);
  const [capsuleStatus, setCapsuleStatus] = useState<string>();
  const [notifyPerm, setNotifyPerm] = useState<DevicePermission>("prompt");
  const [geoPerm, setGeoPerm] = useState<DevicePermission>("prompt");
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [geoBusy, setGeoBusy] = useState(false);
  const notifyInSettings = deviceSettings && notifyPerm === "denied";
  const geoInSettings = deviceSettings && (geoPerm === "denied" || geoPerm === "services-off");
  const [storageText, setStorageText] = useState<string>(`缓存 ${p.cacheCount} 项`);
  const [mapApp, setMapApp] = useState<MapApp>(() => getSavedMapApp());
  const [travelMode, setTravelMode] = useState<TravelMode>(() => getSavedTravelMode());
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (p.leaving || platform === "pending") return;
    const refreshPermissionStatus = () => {
      if (document.visibilityState !== "visible") return;
      if (!notifyBusy) void notificationPermission(nativeNotifications).then(
        status => { if (alive) setNotifyPerm(status); },
        () => { if (alive) setNotifyPerm("unavailable"); },
      );
      if (!geoBusy) void locationPermission(nativeLocation).then(
        status => { if (alive) setGeoPerm(status); },
        () => { if (alive) setGeoPerm("unavailable"); },
      );
    };
    refreshPermissionStatus();
    window.addEventListener("focus", refreshPermissionStatus);
    document.addEventListener("visibilitychange", refreshPermissionStatus);
    return () => {
      alive = false;
      window.removeEventListener("focus", refreshPermissionStatus);
      document.removeEventListener("visibilitychange", refreshPermissionStatus);
    };
  }, [platform, nativeLocation, nativeNotifications, notifyBusy, geoBusy, p.leaving]);

  useEffect(() => {
    if (platform !== "android" || p.leaving || !p.capsuleEnabled) return;
    let stopped = false;
    let busy = false;
    const refreshCapsuleStatus = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const status = await invoke<string>("pilot_android_capsule_status");
        if (!stopped) setCapsuleStatus(status);
      } catch {
        if (!stopped) setCapsuleStatus(undefined);
      } finally {
        busy = false;
      }
    };
    void refreshCapsuleStatus();
    const timer = window.setInterval(refreshCapsuleStatus, 2_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [platform, p.capsuleEnabled, p.leaving]);

  useEffect(() => {
    let alive = true;
    if (navigator.storage?.estimate) {
      void navigator.storage
        .estimate()
        .then((est) => {
          if (!alive) return;
          const kb = typeof est.usage === "number" ? Math.round(est.usage / 1024) : 0;
          const size = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
          setStorageText(`${size}, 缓存 ${p.cacheCount} 项`);
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [p.cacheCount]);

  const requestNotify = async () => {
    if (notifyBusy) return;
    setNotifyBusy(true);
    try {
      if (notifyInSettings) {
        await openDevicePermissionSettings(platform, "notification");
        return;
      }
      const status = await notificationPermission(nativeNotifications, true);
      setNotifyPerm(status);
      if (status === "granted") {
        setStatusMsg(await sendTestNotification(nativeNotifications) ? "已发送测试通知" : "暂时无法发送测试通知");
      } else if (status === "prompt") {
        setStatusMsg("通知授权尚未完成");
      } else {
        setStatusMsg(status === "denied" ? "通知权限未开启" : "暂时无法发送测试通知");
      }
    } catch (error) {
      reportPilotError("settings.notification", error);
      setStatusMsg("暂时无法发送测试通知");
    } finally {
      setNotifyBusy(false);
    }
  };

  const toggleCapsule = async (enabled: boolean) => {
    if (!enabled) { p.onCapsuleChange(false); return; }
    setNotifyBusy(true);
    try {
      if (notifyInSettings) { await openDevicePermissionSettings(platform, "notification"); return; }
      const status = await notificationPermission(true, true);
      setNotifyPerm(status);
      if (status === "granted") p.onCapsuleChange(true);
      else setStatusMsg(status === "prompt" ? "通知授权尚未完成" : "通知权限未开启");
    } catch (error) {
      reportPilotError("settings.capsule", error);
    } finally {
      setNotifyBusy(false);
    }
  };

  const requestGeo = async () => {
    if (geoBusy) return;
    setGeoBusy(true);
    try {
      if (geoInSettings) {
        await openDevicePermissionSettings(platform, "location");
        return;
      }
      const [latitude, longitude] = await readDeviceLocation(nativeLocation);
      const [lng, lat] = wgs84ToGcj02(longitude, latitude);
      setSavedOrigin({ lng, lat, updatedAt: Date.now() });
      setGeoPerm("granted");
      setStatusMsg("已更新当前位置");
    } catch (error) {
      const status = permissionFailure(error);
      setGeoPerm(status);
      setStatusMsg(locationFeedback(status));
      if (status === "unavailable") reportPilotError("settings.location", error);
    } finally {
      setGeoBusy(false);
    }
  };

  const jump = (id: string, label: string) => {
    p.onClose();
    p.onOpenHub(id, label);
  };

  useEffect(() => {
    if (p.leaving) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !isImeKey(event)) p.onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [p.onClose, p.leaving]);

  const signedIn = p.mode === "real" && Boolean(p.user);
  return (
    <div className={p.leaving ? "pilot-settings-layer is-leaving" : "pilot-settings-layer"}
      inert={p.leaving || undefined} aria-hidden={p.leaving || undefined}>
      <button type="button" className="pilot-settings-backdrop" aria-label={ui("关闭设置")} onClick={p.onClose} />
      <aside className="pilot-settings" role="dialog" aria-modal="true" aria-labelledby="pilot-settings-title">
        <header className="pilot-settings-head">
          <h1 className="pilot-settings-title" id="pilot-settings-title">{ui("设置")}</h1>
          <button type="button" className="pilot-icon-btn" onClick={p.onClose} aria-label={ui("关闭设置")} autoFocus>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <section className="pilot-pref-group">
          <h2>{ui("账号")}</h2>
          <div className="pilot-pref-row">
            <div><strong>{signedIn ? p.user : p.mode === "mock" ? ui("离线演示") : ui("清华统一身份认证")}</strong>
              <small>{signedIn ? (p.hasCredentials ? ui("已登录，可自动续接校园服务") : ui("已登录，部分服务可能需要重新验证")) : ui("登录后可使用课表、学堂和校园服务")}</small></div>
            {signedIn && p.onReload && <button type="button" className="pilot-tool" onClick={p.onReload}>{ui("刷新数据")}</button>}
            {!signedIn && <button type="button" className="pt-btn" onClick={p.mode === "mock" ? p.onSwitchMode : p.onRelogin}>{ui("登录")}</button>}
          </div>
          {signedIn && <div className="pilot-pref-actions">
            <button type="button" className="pilot-tool" onClick={() => jump("profile", "学籍信息")}>{ui("学籍信息")}</button>
            {p.onRelogin && <button type="button" className="pilot-tool" onClick={p.onRelogin}>{ui("重新登录")}</button>}
            <button type="button" className="pilot-tool" onClick={p.onSwitchMode}>{ui("离线演示")}</button>
            {p.onLogout && <button type="button" className="pilot-tool" onClick={p.onLogout}>{ui("退出登录")}</button>}
          </div>}
          {p.accountNote && !signedIn && p.mode === "real" && <p>{p.accountNote}</p>}
        </section>

        <section className="pilot-pref-group">
          <h2>{ui("外观与搜索")}</h2>
          <div className="pilot-pref-row">
            <label htmlFor="pilot-ui-language">{ui("界面语言")}</label>
            <select id="pilot-ui-language" className="pv-select" value={locale} onChange={e => setUiLocale(e.target.value as UiLocale)}>
              {Object.entries(UI_LOCALES).map(([value, label]) => <option key={value} value={value}>{ui(label)}</option>)}
            </select>
          </div>
          <div className="pilot-pref-row">
            <label htmlFor="pilot-startup-page">{ui("打开时显示")}</label>
            <select id="pilot-startup-page" className="pv-select" value={p.startupPage}
              onChange={e => p.onStartupPage(e.target.value as StartupPage)}>
              {Object.entries(STARTUP_PAGES).map(([value, label]) => <option key={value} value={value}>{ui(label)}</option>)}
            </select>
          </div>
          <div className="pilot-pref-row">
            <label htmlFor="pilot-theme">{ui("外观主题")}</label>
            <select id="pilot-theme" className="pv-select" value={p.theme} onChange={e => p.onTheme(e.target.value as ThemePref)}>
              {Object.entries(THEME_LABEL).map(([value, label]) => <option key={value} value={value}>{ui(label)}</option>)}
            </select>
          </div>
          <div className="pilot-pref-row">
            <span>{ui("启动导引")}</span>
            <button type="button" className="pilot-tool" onClick={p.onOpenGuide}>{ui("重看导引")}</button>
          </div>
          <label className="pilot-pref-row">
            <span><strong>{ui("搜索语音输入")}</strong><small>{p.voiceSupported ? ui("按住搜索框说话，松手后把文字填到搜索框") : ui("当前环境可使用键盘搜索，原生语音支持 macOS 桌面版")}</small></span>
            <input type="checkbox" role="switch" checked={p.voiceEnabled && p.voiceSupported} disabled={!p.voiceSupported}
              onChange={e => p.onVoiceEnabled(e.target.checked)} />
          </label>
        </section>

        <section className="pilot-pref-group">
          <h2>{ui("服务连接")}</h2>
          {p.mode === "real" ? (
            <ThirdPartyAuthPanel mode={p.mode} refreshKey={p.refreshKey} onChanged={p.onReload} onFeedback={setStatusMsg} />
          ) : <p>{ui("登录后可连接云盘、清华邮箱与日历、雨课堂和 OJ。")}</p>}
        </section>

        {p.mode === "real" && <CommandAccessPanel operations={p.commands} signedIn={signedIn}
          refreshTrace={p.refreshCommandTrace} openOperation={name => { p.onClose(); p.onOpenCommand(name); }} />}

        <section className="pilot-pref-group">
          <h2>{ui("通知与寻迹")}</h2>
          <div className="pilot-pref-row">
            <div><strong>{ui("通知")}</strong><small>{permLabel(notifyPerm)}</small></div>
            <button type="button" className="pilot-tool" disabled={notifyBusy || notifyPerm === "unsupported"}
              onClick={() => void requestNotify()}>{ui(notifyBusy ? "正在处理…" : notifyInSettings ? "打开通知设置" : "发送测试通知")}</button>
          </div>
          {platform === "android" && <div className="pilot-pref-row">
            <div>
              <strong>{ui("灵动胶囊")}</strong>
              <small>{ui(!p.capsuleEnabled ? "显示课程和作业倒计时" : ({
                promoted: "实况已显示在状态栏",
                standard: "倒计时已显示在通知栏",
                "promotion-off": "系统实况通知未开启",
                "notifications-off": "通知权限未开启",
                "channel-off": "灵动胶囊通知类别已关闭",
                waiting: "等待正在进行的课程或临近截止的作业",
                "sign-in": "登录后跟踪校园日程",
              } as Record<string, string>)[capsuleStatus ?? ""] ?? "正在检查实况状态…")}</small>
            </div>
            <div className="pilot-pref-actions">
              {p.capsuleEnabled && capsuleStatus === "promotion-off" && <button type="button" className="pilot-tool"
                onClick={() => void openDevicePermissionSettings(platform, "capsule").catch(error => reportPilotError("settings.capsule", error))}>
                {ui("打开实况通知设置")}
              </button>}
              {p.capsuleEnabled && (capsuleStatus === "channel-off" || capsuleStatus === "notifications-off") && <button type="button" className="pilot-tool"
                onClick={() => void openDevicePermissionSettings(platform, "notification").catch(error => reportPilotError("settings.capsule", error))}>
                {ui("打开通知设置")}
              </button>}
              <button type="button" className="pilot-tool" role="switch" aria-label={ui("灵动胶囊")} aria-checked={p.capsuleEnabled}
                disabled={notifyBusy} onClick={() => void toggleCapsule(!p.capsuleEnabled)}>{ui(p.capsuleEnabled ? "关闭" : "开启")}</button>
            </div>
          </div>}
          <details className="pilot-pref-details">
            <summary>{ui("定位和路线")} <span>{permLabel(geoPerm)}, {ui(MAP_APPS.find(a => a.id === mapApp)?.label ?? "")}</span></summary>
            <div className="pilot-pref-actions">
              <button type="button" className="pilot-tool" disabled={geoBusy || geoPerm === "unsupported" || geoPerm === "restricted"}
                onClick={() => void requestGeo()}>{ui(geoBusy ? "正在获取位置……" : geoInSettings ? "打开定位设置"
                  : geoPerm === "granted" ? "刷新当前位置" : "允许定位")}</button>
              <button type="button" className="pilot-tool" onClick={() => jump("trace", "寻迹")}>{ui("打开寻迹")}</button>
            </div>
            <label className="pilot-pref-row">{ui("地图应用")}
              <select className="pv-select" value={mapApp} onChange={e => { const v = e.target.value as MapApp; setMapApp(v); setSavedMapApp(v); }}>
                {MAP_APPS.map(a => <option key={a.id} value={a.id}>{ui(a.label)}</option>)}
              </select>
            </label>
            <label className="pilot-pref-row">{ui("默认出行方式")}
              <select className="pv-select" value={travelMode} onChange={e => { const v = e.target.value as TravelMode; setTravelMode(v); setSavedTravelMode(v); }}>
                {TRAVEL_MODES.map(m => <option key={m.id} value={m.id}>{ui(m.label)}</option>)}
              </select>
            </label>
          </details>
        </section>

        <section className="pilot-pref-group">
          <h2>{ui("本机数据")}</h2>
          <div className="pilot-pref-row">
            <div><strong>{ui("临时缓存")}</strong><small>{storageText}</small></div>
            <button type="button" className="pilot-tool" onClick={() => { p.onClearCache(); setStatusMsg("已清空页面临时缓存，登录与习惯数据已保留"); }}>{ui("清空缓存")}</button>
          </div>
          {p.dataDir && <details className="pilot-pref-details">
            <summary>{ui("数据目录")}</summary>
            <code className="pilot-settings-path">{p.dataDir}</code>
            <button type="button" className="pilot-tool" onClick={() => void navigator.clipboard?.writeText(p.dataDir!).then(() => setStatusMsg("已复制数据目录"), () => setStatusMsg("请选中目录路径后复制"))}>{ui("复制路径")}</button>
          </details>}
          <details className="pilot-pref-details">
            <summary>{ui("习惯记忆")}</summary>
            <p>{ui("本机的 IFGO 选择记录，用于调整建议顺序。")}</p>
            <div className="pilot-pref-actions">
              <button type="button" className="pilot-tool" onClick={p.onExport}>{ui("导出")}</button>
              <label className="pilot-tool">{ui("导入")}<input type="file" hidden accept=".pilotdna,application/json" onChange={e => {
                const file = e.target.files?.[0];
                if (file) void file.text().then(p.onImport, error => reportPilotError("settings.import", error));
              }} /></label>
              <button type="button" className="pilot-tool" onClick={p.onReset}>{ui("重置")}</button>
            </div>
          </details>
        </section>

        <section className="pilot-pref-group" aria-labelledby="pilot-learning-sync-title">
          <h2 id="pilot-learning-sync-title">{ui("学习同步")}</h2>
          <p>{ui("授权后，通过清华云盘在多台设备间同步 IFGO 选择。")}</p>
          <div className="pilot-pref-row">
            <label htmlFor="pilot-learning-sync">{ui("同步本设备")}</label>
            <input id="pilot-learning-sync" type="checkbox" role="switch" checked={p.learningSync.enabled}
              disabled={!p.learningSync.available || p.learningSync.loading}
              onChange={event => {
                const enabled = event.target.checked;
                if (enabled && !window.confirm(ui("允许将此后的 IFGO 选择同步到你的清华云盘吗？"))) return;
                void p.learningSync.configure(enabled);
              }} />
          </div>
          {!p.learningSync.available && <p>{ui("登录并连接清华云盘后可使用。")}</p>}
          {p.learningSync.enabled && <div className="pilot-pref-row">
            <span>{p.learningSync.lastSynced
              ? ui("已同步 {count} 台设备", { count: p.learningSync.deviceCount })
              : ui("待首次同步")}</span>
            <button type="button" className="pilot-tool" disabled={p.learningSync.busy} onClick={() => void p.learningSync.sync()}>
              {ui(p.learningSync.busy ? "正在同步…" : "立即同步")}
            </button>
          </div>}
        </section>

        <section className="pilot-pref-group" aria-labelledby="pilot-diagnostics-title">
          <h2 id="pilot-diagnostics-title">{ui("诊断")}</h2>
          <div className="pilot-pref-row">
            <span>{diagnostics.length ? ui("{count} 条本机记录", { count: diagnostics.length }) : ui("暂无报错记录")}</span>
            <button type="button" className="pilot-tool" disabled={!diagnostics.length}
              onClick={() => void copyDiagnosticText().then(copied => setStatusMsg(copied ? "已复制报错信息" : "当前窗口无法写入剪贴板"))}>
              {ui("复制报错信息")}
            </button>
          </div>
        </section>

        {statusMsg && <p className="pilot-pref-feedback" role="status">{ui(statusMsg)}</p>}
        <footer className="pilot-settings-attribution">Developed by PilotTHU Dev, based on open source OneTHU SDK</footer>
      </aside>
    </div>
  );
}

export type { EntityRef };
