import { setUiLocale, ui, UI_LOCALES, useUiLocale, type UiLocale } from "@pilotthu/gui";
import { useCallback, useEffect, useRef, useState } from "react";
import { requestPilotJson } from "./diagnostics.ts";
import { ThirdPartyAuthPanel, type IntegrationsSummary } from "./integrationsPanel.tsx";
import type { LearningSyncControls } from "./learningSync.ts";
import { IfgoFog } from "./screens.tsx";
import { STARTUP_PAGES, type StartupPage } from "./startup.ts";
import "./guide.css";

const GUIDE_DONE = "pilotthu.guide.completed";
const STEPS = ["intro", "language", "startup", "yuketang", "cloud", "sharing"] as const;
export type GuideStep = typeof STEPS[number];
const TITLES: Record<GuideStep, string> = {
  intro: "PilotTHU",
  language: "界面语言",
  startup: "打开时显示",
  yuketang: "荷塘雨课堂",
  cloud: "清华云盘",
  sharing: "学习轨迹共享",
};

export function firstGuideStep(): GuideStep | null {
  const params = new URLSearchParams(window.location.search);
  if (["open", "ifgo", "settings", "focus", "demo"].some(key => params.has(key))) return null;
  try {
    return localStorage.getItem(GUIDE_DONE) === "1" ? null : "intro";
  } catch {
    return "intro";
  }
}

export function rememberGuideCompletion() {
  try { localStorage.setItem(GUIDE_DONE, "1"); } catch { /* The guide can still close in this window. */ }
}

interface GuideProps {
  step: GuideStep;
  leaving: boolean;
  startupPage: StartupPage;
  onStartupPage: (page: StartupPage) => void;
  onStep: (step: GuideStep) => void;
  onFinish: () => void;
  signedIn: boolean;
  canSignIn: boolean;
  onSignIn: () => void;
  onConnectionChanged: () => void;
  learningSync: LearningSyncControls;
}

export function PilotGuide(p: GuideProps) {
  const locale = useUiLocale();
  const index = STEPS.indexOf(p.step);
  const intro = p.step === "intro";
  const sharing = p.step === "sharing";
  const service = p.step === "yuketang" || p.step === "cloud" ? p.step : null;
  const [serviceStatus, setServiceStatus] = useState<{ step: GuideStep; message: string } | null>(null);
  const [connectedService, setConnectedService] = useState<"cloud" | "yuketang" | null>(null);
  const [cloudConfigured, setCloudConfigured] = useState<boolean | null>(null);
  const [sharingChoice, setSharingChoice] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const syncing = sharingChoice ?? p.learningSync.enabled;
  const canEnable = p.learningSync.available && !p.learningSync.loading && cloudConfigured === true;
  const onConnectionState = useCallback((connected: boolean) => {
    setConnectedService(connected ? service : null);
  }, [service]);

  useEffect(() => {
    if (!p.leaving) heading.current?.focus({ preventScroll: true });
  }, [p.step, p.leaving]);

  useEffect(() => {
    if (!sharing || !p.signedIn || p.leaving) return;
    const controller = new AbortController();
    setCloudConfigured(null);
    void requestPilotJson<IntegrationsSummary>("/__pilot/real/integrations", { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setCloudConfigured(result.cloud.configured === true); })
      .catch(() => { if (!controller.signal.aborted) setCloudConfigured(false); });
    return () => controller.abort();
  }, [p.signedIn, sharing, p.leaving]);

  const move = (step: GuideStep) => {
    setServiceStatus(null);
    setConnectedService(null);
    setSharingChoice(null);
    setSaveFailed(false);
    p.onStep(step);
  };

  const finish = async () => {
    if (sharingChoice === null || !p.learningSync.available || (!p.learningSync.loading && syncing === p.learningSync.enabled)) {
      p.onFinish();
      return;
    }
    if (syncing && !canEnable) return;
    setSaving(true);
    setSaveFailed(false);
    const saved = await p.learningSync.configure(syncing);
    setSaving(false);
    if (saved) p.onFinish();
    else setSaveFailed(true);
  };

  return (
    <IfgoFog label={ui("启动导引")} className={intro ? "pilot-guide pilot-guide--intro" : "pilot-guide"} leaving={p.leaving} onClose={() => { if (!saving) p.onFinish(); }}
      showLabel={!intro} dismissOnBackdrop={false}>
      <div key={p.step} className="pilot-guide-scene" data-stage={p.step}>
        <header className="pilot-event-head">
          <h1 className="pilot-event-title" ref={heading} tabIndex={-1}>{ui(TITLES[p.step])}</h1>
        </header>
        {intro && <div className="pilot-guide-credit">
          <p className="pilot-guide-slogan" lang="zh-CN">锐意进取，行为先锋</p>
          <p className="pilot-guide-slogan-en" lang="en">Improing Campus Pilot</p>
          <p className="pilot-event-note pilot-guide-origin">{ui("脱胎于 OneTHU 的先锋校园服务体验。")}</p>
          <p className="pilot-guide-founder" lang="en">Created by OneTHU Founder</p>
        </div>}
        {p.step === "language" && <div className="pilot-guide-choices" role="group" aria-label={ui("界面语言")}>
          {(Object.entries(UI_LOCALES) as Array<[UiLocale, string]>).map(([value, label]) => (
            <button className="pilot-event-shortcut" type="button" key={value} aria-pressed={locale === value} lang={value} onClick={() => setUiLocale(value)}>
              <span className="pilot-event-shortcut-label">{label}</span>
            </button>
          ))}
        </div>}
        {p.step === "startup" && <div className="pilot-guide-choices" role="group" aria-label={ui("打开时显示")}>
          {(Object.entries(STARTUP_PAGES) as Array<[StartupPage, string]>).map(([value, label]) => (
            <button className="pilot-event-shortcut" type="button" key={value} aria-pressed={p.startupPage === value} onClick={() => p.onStartupPage(value)}>
              <span className="pilot-event-shortcut-label">{ui(label)}</span>
            </button>
          ))}
        </div>}
        {service && (p.signedIn
          ? <ThirdPartyAuthPanel onlyPanel={service} mode="real" onChanged={p.onConnectionChanged} onConnectionState={onConnectionState}
              onFeedback={message => setServiceStatus({ step: p.step, message })} />
          : <div className="pilot-guide-auth">
              <p className="pilot-event-note">{ui(p.canSignIn ? "登录清华统一身份认证后可在此连接。" : "可在支持校园连接的设备上完成设置。")}</p>
              {p.canSignIn && <button className="pilot-tool" type="button" onClick={p.onSignIn}>{ui("登录后继续")}</button>}
            </div>)}
        {service && serviceStatus?.step === service && <p className="pilot-event-note" role="status">{serviceStatus.message}</p>}
        {sharing && <>
          <p className="pilot-event-note pilot-guide-sharing-note">{ui("授权后，通过清华云盘在多台设备间同步 IFGO 选择。")}</p>
          <div className="pilot-guide-choices" role="group" aria-label={ui("学习轨迹共享")}>
            <button className="pilot-event-shortcut" type="button" aria-pressed={!syncing} disabled={saving} onClick={() => setSharingChoice(false)}>
              <span className="pilot-event-shortcut-label">{ui("仅保留在本机")}</span>
            </button>
            <button className="pilot-event-shortcut" type="button" aria-pressed={syncing} disabled={saving || (!canEnable && !p.learningSync.enabled)}
              onClick={() => setSharingChoice(true)}>
              <span className="pilot-event-shortcut-label">{ui("授权云盘同步")}</span>
            </button>
          </div>
          {!canEnable && !p.learningSync.enabled && <div className="pilot-guide-auth">
            <p className="pilot-event-note">{ui("登录并连接清华云盘后可使用。")}</p>
            {p.signedIn && cloudConfigured === false &&
              <button type="button" className="pilot-tool" onClick={() => move("cloud")}>{ui("返回连接云盘")}</button>}
            {!p.signedIn && p.canSignIn &&
              <button type="button" className="pilot-tool" onClick={p.onSignIn}>{ui("登录后继续")}</button>}
          </div>}
          {saveFailed && <p className="pilot-event-note" role="alert">{ui("共享设置暂未保存，请重试。")}</p>}
        </>}
      </div>
      <div className="pilot-guide-footer">
        <button className="pilot-tool" type="button" disabled={saving} onClick={p.onFinish}>{ui("跳过导引")}</button>
        <div className="pilot-guide-actions">
          {!intro && <button type="button" className="pilot-tool" disabled={saving} onClick={() => move(STEPS[index - 1]!)}>{ui("上一步")}</button>}
          <button type="button" className="pt-pill pt-pill--sm" disabled={saving || (sharing && syncing && !p.learningSync.enabled && !canEnable)}
            onClick={() => { if (sharing) void finish(); else move(STEPS[index + 1]!); }}>
            {ui(intro ? "开始导引" : sharing ? saving ? "正在保存…" : "完成" : service && connectedService !== service ? "稍后设置" : "继续")}
          </button>
        </div>
      </div>
    </IfgoFog>
  );
}
