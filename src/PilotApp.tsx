import {
  DEFAULT_MODEL_CONFIG,
  EmbeddingSemanticIndex,
  IndexedDbStore,
  LlmJevEngine,
  PilotBrain,
  buildContext,
  buildInjectionContext,
  rankAmbientDanmaku,
  type AtomManifest,
  type CampusContextSummary,
  type ChoiceResult,
  type ContextVector,
  type EntityRef,
  type ModelConfig,
  type ModelTransport,
  type Viewport,
} from "@pilotthu/brain";
import { isImeKey, SearchOrb, ui, useUiLocale, type AtomHost, type DeadlineLabel, type OrbItem } from "@pilotthu/gui";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildAmbientCandidates, type WasherAmbientSummary } from "./ambientFeed.ts";
import { LEARN_SECTIONS, domainCacheKey, fetchDomainSlice, runDomainSearch, type DomainStore, type DomainUiState } from "./domains.ts";
import { findManifest, ifgoOptions, parentCloudPath, parseCloudRefId, type CloudDirCache, type IfgoOption } from "./manifests.ts";
import { CAPABILITIES, type CourseNoticeItem, type MockHomework } from "./mockData.ts";
import { allRefs, cardBalanceLabel, entityBreadcrumb, entityOptions, homeworkHint, optionPath, pointerCatalog, resolveCourseId, resolveOption, scheduleNextLabel, sortHomeworks, type PilotData } from "./pilotData.ts";
import { collectPointers } from "./pointers.ts";
import { fetchCloudDir, fetchCourseNotices, fetchHomeworkDetail, usePilotData, type HomeworkDetailPatch } from "./realData.ts";
import { getPlatformInfo, isTauriRuntime, type PilotPlatformInfo } from "./runtimeBridge.ts";
import { canOpenDevicePermissionSettings, devicePlatform, openDevicePermissionSettings } from "./devicePermissions.ts";
import { ANDROID_CAPSULE_KEY, buildHomeSnapshot, loadCapsuleEnabled, useAndroidSurfaces, type AndroidTarget } from "./androidSurfaces.ts";
import { PilotCloudView } from "./CloudView.tsx";
import { FilePreviewView, type PreviewTarget } from "./FilePreviewView.tsx";
import { PilotGitLabView } from "./GitLabView.tsx";
import { HomeworkSubmitBox } from "./HomeworkSubmitBox.tsx";
import { CardRechargePanel, DormRechargePanel } from "./RechargePanel.tsx";
import { CanvasScreen, Gate, IfgoFog, IfgoOverlay, MessagesButton, SettingsDrawer, type DiscoveredModelServer, type ThemePref } from "./screens.tsx";
import { RealSessionHost, type SessionSnapshot } from "./session.tsx";
import { PilotOpRunner, PilotOpsDirectory, NS_LABEL, type DaemonOperation } from "./opRunner.tsx";
import { PilotTraceView } from "./traceView.tsx";
import { PilotWasherView, readSavedWasherBuilding } from "./washerView.tsx";
import { fetchWasherData, namedWasherKind, resolveNamedWasherBuilding, washerReportStale, washerTypeMatches, type WasherBuilding } from "./washerData.ts";
import { IfgoWashers } from "./IfgoWashers.tsx";
import { PilotXkView } from "./XkView.tsx";
import { PilotXiaoda } from "./XiaodaView.tsx";
import { PilotReservations, reservationTabForOp } from "./Reservations.tsx";
import { sportSearchTerm } from "./SportsReservations.tsx";
import { PilotCampusServices } from "./CampusServices.tsx";
import { PilotVisitReservations } from "./VisitReservations.tsx";
import { loadStartupPage, saveStartupPage, startupEntity, type StartupPage } from "./startup.ts";
import { useSearchVoice } from "./searchVoice.ts";
import { CampusCalendar } from "./CampusCalendar.tsx";
import { CampusMessages, CAMPUS_NEWS, EXAM_SCHEDULE } from "./CampusMessages.tsx";
import { agendaDate, buildCampusAgenda, calendarRef, campusDate, campusWeek, type CampusAgendaData, type CampusEvent, type CampusExam } from "./campusAgenda.ts";
import { TimetableIfgo, type CourseTab } from "./TimetableIfgo.tsx";
import { LearnOverview } from "./LearnOverview.tsx";
import { ifgoDeadlineLabel, ifgoDeadlineLearningWeight, ifgoDeadlinePriority, prioritizeIfgoDeadlines } from "./ifgoDeadline.ts";
import { pilotFetch, reportPilotError } from "./diagnostics.ts";
import { ThirdPartyAuthPanel } from "./integrationsPanel.tsx";
import { useFogPresence } from "./fogPresence.ts";
import { parseCampusIntent, type CampusIntent } from "./campusIntent.ts";
import { independentCampusActions, isDirectHomeworkRequest, parseEverydayIntent, parseXiaodaEntry, type EverydayIntent } from "./everydayIntent.ts";
import { IFGO_CAPABILITIES, parseIfgoPlan, type IfgoPlan } from "./ifgoPlan.ts";
import { IfgoPlanCards } from "./IfgoPlanCards.tsx";
import { IfgoAction, warmLibrarySeat } from "./IfgoActions.tsx";
import type { LibraryBooking } from "./libraryAreas.ts";
import { IfgoEveryday } from "./IfgoEveryday.tsx";
import { IfgoKnowledge, KnowledgeCard } from "./IfgoKnowledge.tsx";
import { lookupThubookKnowledge } from "./ifgoKnowledgeLookup.ts";
import { PilotThubook } from "./ThubookView.tsx";
import type { ThubookExcerpt } from "./thubookSearch.ts";
import { useLearningSync } from "./learningSync.ts";
import { commandSearchText, useCommandTrace } from "./commandAccess.tsx";
import { useCampusRefresh } from "./campusRefresh.ts";
import { REFRESH_PULL_DISTANCE, usePullToRefresh } from "./pullToRefresh.ts";
import { firstGuideStep, PilotGuide, rememberGuideCompletion, type GuideStep } from "./PilotGuide.tsx";

const PREVIEW_REF_KINDS = new Set(["learn_file", "hw_attachment", "notice_attachment", "gitlab_file"]);

function isPreviewRef(ref: EntityRef): boolean {
  if (PREVIEW_REF_KINDS.has(ref.kind)) return true;
  if (ref.kind === "cloud_node") return parseCloudRefId(ref.id)?.kind === "file";
  return false;
}

function buildPreviewTarget(ref: EntityRef): PreviewTarget | null {
  if (ref.kind === "learn_file") {
    const idx = ref.id.indexOf("__");
    if (idx <= 0) return null;
    const courseId = ref.id.slice(0, idx);
    const fileId = ref.id.slice(idx + 2);
    if (!courseId || !fileId) return null;
    const qs = new URLSearchParams({ courseId, fileId, name: ref.label }).toString();
    return { name: ref.label, url: `/__pilot/file/learn?${qs}`, downloadUrl: `/__pilot/file/learn?${qs}&download=1`, subtitle: "网络学堂课件" };
  }
  if (ref.kind === "hw_attachment") {
    try {
      const p = JSON.parse(decodeURIComponent(ref.id)) as { courseId?: string; homeworkId?: string; baseId?: string; resourceId?: string };
      if (!p.courseId || !p.homeworkId || !p.resourceId) return null;
      const sp = new URLSearchParams({ courseId: p.courseId, homeworkId: p.homeworkId, resourceId: p.resourceId, name: ref.label });
      if (p.baseId) sp.set("baseId", p.baseId);
      const qs = sp.toString();
      return { name: ref.label, url: `/__pilot/file/learn?${qs}`, downloadUrl: `/__pilot/file/learn?${qs}&download=1`, subtitle: "作业附件" };
    } catch {
      return null;
    }
  }
  if (ref.kind === "notice_attachment") {
    try {
      const p = JSON.parse(decodeURIComponent(ref.id)) as { courseId?: string; noticeId?: string; resourceId?: string };
      if (!p.courseId || !p.noticeId || !p.resourceId) return null;
      const qs = new URLSearchParams({ courseId: p.courseId, noticeId: p.noticeId, resourceId: p.resourceId, name: ref.label }).toString();
      return { name: ref.label, url: `/__pilot/file/learn?${qs}`, downloadUrl: `/__pilot/file/learn?${qs}&download=1`, subtitle: "课程公告附件" };
    } catch {
      return null;
    }
  }
  if (ref.kind === "cloud_node") {
    const parsed = parseCloudRefId(ref.id);
    if (!parsed || parsed.kind !== "file") return null;
    const qs = new URLSearchParams({ repoId: parsed.repoId, path: parsed.path }).toString();
    return { name: ref.label, url: `/__pilot/file/cloud?${qs}`, downloadUrl: `/__pilot/file/cloud?${qs}&download=1`, subtitle: "清华云盘" };
  }
  if (ref.kind === "gitlab_file") {
    const parts = ref.id.split("__");
    const projectId = parts[0];
    const sha = parts[1];
    if (!projectId || !sha) return null;
    let filePath = ref.label;
    if (parts.length > 2) {
      try {
        filePath = decodeURIComponent(parts.slice(2).join("__"));
      } catch {
        filePath = parts.slice(2).join("__");
      }
    }
    const name = ref.label || filePath.split("/").pop() || "blob";
    const qs = new URLSearchParams({ projectId, sha, name }).toString();
    return { name, url: `/__pilot/file/gitlab?${qs}`, downloadUrl: `/__pilot/file/gitlab?${qs}&download=1`, subtitle: "清华 GitLab" };
  }
  return null;
}

function parseGitLabInitial(ref: EntityRef | null): { projectId?: number; branch?: string; label?: string } {
  if (!ref) return {};
  if (ref.kind === "gitlab_repo") {
    const id = Number(ref.id);
    return Number.isFinite(id) ? { projectId: id, label: ref.label } : {};
  }
  if (ref.kind === "gitlab_tree") {
    const [pid, branch] = ref.id.split("__");
    const id = Number(pid);
    return Number.isFinite(id) ? { projectId: id, ...(branch ? { branch } : {}), label: ref.label } : {};
  }
  return {};
}

type Screen = "gate" | "canvas";

interface IfgoState {
  src: EntityRef;
  ref: EntityRef;
  ranked: Array<{ option: IfgoOption; prob: number }>;
}

/** 桌面全幅阅读上限（窄屏自动贴边） */
const FRAME_W = 1120;
const MIN_LEXICAL = 0.18;
const MIN_INTENT = 0.34;
const MIN_EMBED = 0.46;
const MODEL_CONFIG_KEY = "pilot.modelConfig";
const MODEL_EXPLICIT_OFF_KEY = "pilot.modelConfig.explicitOff";
const ALLOW_MUTATIONS_KEY = "pilot.allowMutations";
const CURATED_ACTIONS: ReadonlyArray<{
  op: string;
  label: string;
  sublabel: string;
  keywords: string[];
  prior: number;
}> = [
  { op: "mail.send", label: "发邮件", sublabel: "撰写发送清华邮件", keywords: ["写邮件", "发信", "邮箱", "邮件", "mail"], prior: 0.34 },
  { op: "xiaoda.ask", label: "问清小搭", sublabel: "向校内 AI 提问", keywords: ["提问", "问答", "ai", "助手", "咨询", "校规"], prior: 0.35 },
  { op: "library.book", label: "预约图书馆座位", sublabel: "北馆西馆人文馆选座", keywords: ["抢座", "占座", "自习", "图书馆", "北馆", "西馆", "人文馆", "李文正馆"], prior: 0.36 },
  { op: "libroom.book", label: "预约研讨间", sublabel: "小组讨论房间", keywords: ["讨论室", "会议室", "小组讨论", "静音舱", "研讨间"], prior: 0.33 },
  { op: "kongjian.book", label: "预约公共空间", sublabel: "活动室与校园空间", keywords: ["活动室", "排练", "空间预约", "场地"], prior: 0.28 },
  { op: "tasks.create", label: "新建待办任务", sublabel: "记录提醒与清单", keywords: ["todo", "待办", "提醒", "清单", "备忘"], prior: 0.3 },
  { op: "cal.add", label: "添加日程", sublabel: "写入个人校历", keywords: ["日历", "日程", "会议", "约会", "排期"], prior: 0.31 },
  { op: "vault.addText", label: "存入暂存箱", sublabel: "暂存文字备忘", keywords: ["笔记", "剪贴板", "备忘", "暂存"], prior: 0.29 },
];

/** 真实模式下若后台服务未暴露对应底层命令，则先从默认搜索隐藏 */
const HUB_REQUIRED_OP: Record<string, string> = {
  vault: "vault.list",
  xiaoda: "xiaoda.status",
};
const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function loadModelConfig(): ModelConfig {
  try {
    const raw = localStorage.getItem(MODEL_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_MODEL_CONFIG };
    const p = JSON.parse(raw) as Partial<ModelConfig>;
    return {
      ...DEFAULT_MODEL_CONFIG,
      enabled: p.enabled === true,
      format: p.format === "openai-responses" || p.format === "anthropic-messages" ? p.format : "openai-completions",
      urlMode: p.urlMode === "exact" ? "exact" : "auto",
      endpoint: typeof p.endpoint === "string" ? p.endpoint : DEFAULT_MODEL_CONFIG.endpoint,
      model: typeof p.model === "string" ? p.model : "",
      embedModel: typeof p.embedModel === "string" ? p.embedModel : "",
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      injectContext: p.injectContext !== false,
      timeoutMs: typeof p.timeoutMs === "number" && p.timeoutMs >= 1500 ? p.timeoutMs : DEFAULT_MODEL_CONFIG.timeoutMs,
    };
  } catch {
    return { ...DEFAULT_MODEL_CONFIG };
  }
}

/** 经 dev server 本地代理转发模型请求，绕开浏览器 CORS 并跳过本机回环地址代理劫持 */
const createBridgeTransport = (timeoutMs: number): ModelTransport => async (req) => {
  const res = await pilotFetch("/__pilot/model/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ url: req.url, format: req.format, apiKey: req.apiKey, body: req.body, timeoutMs: req.timeoutMs ?? timeoutMs }),
    signal: req.signal,
  });
  if (!res.ok) throw new Error(`PROXY_${res.status}`);
  const payload = (await res.json()) as { ok?: boolean; value?: unknown; code?: string };
  if (!payload.ok) throw new Error(payload.code ?? "MODEL_FAILED");
  return payload.value;
};

const refKey = (r: EntityRef): string => `${r.kind}:${r.id}`;

export function PilotApp() {
  const locale = useUiLocale();
  const brainRef = useRef<PilotBrain | null>(null);
  if (!brainRef.current) {
    brainRef.current = new PilotBrain({ seed: new URLSearchParams(window.location.search).get("seed") ?? "pilotthu" });
  }
  const brain = brainRef.current;
  const storeRef = useRef<IndexedDbStore | null>(null);
  if (!storeRef.current) storeRef.current = new IndexedDbStore();

  const [screen, setScreen] = useState<Screen>("canvas");
  const [guideStep, setGuideStep] = useState<GuideStep | null>(firstGuideStep);
  const [guidePaused, setGuidePaused] = useState(false);
  const guideVisible = guideStep !== null && !guidePaused;
  const guidePresence = useFogPresence(guideVisible ? guideStep : null);
  const [wantReal, setWantReal] = useState(() => !new URLSearchParams(window.location.search).has("demo"));
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [platformInfo, setPlatformInfo] = useState<PilotPlatformInfo | null>(null);
  const permissionPlatform = devicePlatform(platformInfo);
  const [capsuleEnabled, setCapsuleEnabled] = useState(loadCapsuleEnabled);
  const changeCapsule = useCallback((enabled: boolean) => {
    localStorage.setItem(ANDROID_CAPSULE_KEY, enabled ? "1" : "0");
    setCapsuleEnabled(enabled);
  }, []);
  const root = useRef<HTMLDivElement>(null);
  const brainSaveTimerRef = useRef<number | null>(null);
  const [daemonOps, setDaemonOps] = useState<DaemonOperation[]>([]);
  const [allowMutations, setAllowMutationsState] = useState(() => {
    try {
      return localStorage.getItem(ALLOW_MUTATIONS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const setAllowMutations = useCallback((allow: boolean) => {
    setAllowMutationsState(allow);
    try {
      localStorage.setItem(ALLOW_MUTATIONS_KEY, allow ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);
  const { data: baseData, state: real, reload } = usePilotData(wantReal);
  const campusAvailable = platformInfo?.backendMode !== "native-mobile" || platformInfo.os === "android";
  const canRefresh = wantReal && campusAvailable;
  const { requestRefresh, refreshing, disconnected, refreshKey, setDisconnected } = useCampusRefresh(canRefresh, session, reload);
  const pullDistance = usePullToRefresh(root, !guideVisible && canRefresh && !refreshing && session?.status !== "2fa", requestRefresh);
  const [hwDetails, setHwDetails] = useState<Record<string, HomeworkDetailPatch | "error">>({});
  const [openedHomework, setOpenedHomework] = useState<Record<string, MockHomework>>({});
  const [courseNotices, setCourseNotices] = useState<Record<string, CourseNoticeItem[] | "error">>({});
  const [cloudDirs, setCloudDirs] = useState<CloudDirCache>({});
  const [domainStore, setDomainStore] = useState<DomainStore>({});
  const [uiFilters, setUiFilters] = useState<Record<string, string>>({});
  const [uiPills, setUiPills] = useState<Record<string, string>>({});
  const inflightRef = useRef<Set<string>>(new Set());
  const didApplyUrlRef = useRef(false);

  const [query, setQuery] = useState("");
  const [orbActive, setOrbActive] = useState(false);
  const [intentBusy, setIntentBusy] = useState(false);
  const [semanticPlan, setSemanticPlan] = useState<{ query: string; engine: LlmJevEngine; plan: IfgoPlan | null }>();
  const [washerLookup, setWasherLookup] = useState<{ query: string; plan: IfgoPlan }>();
  const [selectedEntity, setEntity] = useState<EntityRef | null>(null);
  const [startupPage, setStartupPage] = useState(loadStartupPage);
  const [history, setHistory] = useState<EntityRef[]>([]);
  const [ifgo, setIfgo] = useState<IfgoState | null>(null);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [deadlineOrderAt, setDeadlineOrderAt] = useState(Date.now);
  const [timetableEvent, setTimetableEvent] = useState<CampusEvent | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [serviceConnect, setServiceConnect] = useState<"cloud" | "yuketang" | null>(null);
  const openSettings = useCallback(() => {
    setMessagesOpen(false);
    setSettingsOpen(true);
  }, []);
  const [reloginRequested, setReloginRequested] = useState(false);
  const loginOpen = reloginRequested || (screen === "gate" && session?.status !== "ready");
  const [theme, setTheme] = useState<ThemePref>(() => {
    const param = new URLSearchParams(window.location.search).get("theme");
    if (param === "dark" || param === "light") return param;
    try {
      const saved = localStorage.getItem("pilot.theme");
      if (saved === "system" || saved === "light" || saved === "dark") return saved;
    } catch {
      /* ignore */
    }
    return "system";
  });
  const [modelConfig, setModelConfig] = useState<ModelConfig>(loadModelConfig);
  const [llmState, setLlmState] = useState<{ query: string; picks: ChoiceResult[]; pending: boolean }>({ query: "", picks: [], pending: false });
  const [embedState, setEmbedState] = useState<{ query: string; scores: Map<string, number> }>({ query: "", scores: new Map() });
  const [ambientLlm, setAmbientLlm] = useState<{ key: string; scores: Map<string, number> } | null>(null);
  const [washerSummary, setWasherSummary] = useState<WasherAmbientSummary | null>(null);
  const [brainRev, setBrainRev] = useState(0);
  const embedIndexRef = useRef<EmbeddingSemanticIndex | null>(null);
  if (!embedIndexRef.current) embedIndexRef.current = new EmbeddingSemanticIndex();
  const llmCacheRef = useRef<Map<string, ChoiceResult[]>>(new Map());
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const changeOrbActive = useCallback((active: boolean) => {
    if (!active && intentBusy) return;
    if (active) {
      setDeadlineOrderAt(Date.now());
      setIfgo(null);
      setTimetableEvent(null);
      setMessagesOpen(false);
    }
    setOrbActive(active);
  }, [intentBusy]);
  const searchVoice = useSearchVoice(text => {
    setQuery(text);
    changeOrbActive(true);
  }, setToast);
  const voiceControl = searchVoice.enabled && searchVoice.supported ? searchVoice : undefined;
  const [hydrated, setHydrated] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(() => ({
    width: Math.min(document.documentElement.clientWidth || window.innerWidth, FRAME_W),
    height: window.innerHeight,
  }));
  const domainGeneration = useRef(0);

  useEffect(() => {
    domainGeneration.current++;
    setHwDetails({});
    setOpenedHomework({});
    setCourseNotices({});
    setCloudDirs({});
    setDomainStore({});
    inflightRef.current.clear();
  }, [baseData.source, baseData.fetchedAt, session?.user]);

  const data: PilotData = useMemo(
    () => ({
      ...baseData,
      homeworks: [...baseData.homeworks, ...Object.values(openedHomework).filter(item =>
        !baseData.homeworks.some(existing => existing.ref.id === item.ref.id))].map((hw) => {
        const patch = hwDetails[hw.ref.id];
        if (!patch) return hw;
        if (patch === "error") return { ...hw, detailError: true };
        return {
          ...hw,
          detailLoaded: true,
          detailError: patch.incomplete,
          content: patch.content || hw.content,
          ...(patch.submittedContent ? { submittedContent: patch.submittedContent } : {}),
          attachments: patch.attachments,
        };
      }),
      courses: baseData.courses.map((c) => {
        const patch = courseNotices[c.ref.id];
        if (!patch) return c;
        if (patch === "error") return { ...c, noticesError: true };
        return { ...c, noticesLoaded: true, noticeItems: patch };
      }),
    }),
    [baseData, hwDetails, openedHomework, courseNotices],
  );
  const signedInOwner = wantReal && session?.status === "ready" && session.user ? `${session.user}:${session.epoch ?? ""}` : null;
  const learningSync = useLearningSync(brain, signedInOwner,
    () => setBrainRev(revision => revision + 1), session?.epoch);
  const refreshCommandTrace = useCommandTrace(brain, signedInOwner, brainRev);

  const startupRef = useMemo(() => startupEntity(startupPage, data), [startupPage, data]);
  const entity = screen === "canvas" ? selectedEntity ?? startupRef : null;
  const onStartupPage = entity !== null && refKey(entity) === refKey(startupRef) && history.length === 0;
  const changeStartupPage = useCallback((page: StartupPage) => {
    setStartupPage(page);
    saveStartupPage(page);
    if (onStartupPage) setEntity(null);
  }, [onStartupPage]);

  const currentKey = entity ? refKey(entity) : "";
  const activeUi: DomainUiState = useMemo(
    () => ({
      filter: (atomId) => uiFilters[`${currentKey}:${atomId}`] ?? "",
      pill: (atomId, fallback) => uiPills[`${currentKey}:${atomId}`] ?? fallback,
    }),
    [currentKey, uiFilters, uiPills],
  );

  const manifest: AtomManifest | null = useMemo(
    () => (entity ? findManifest(entity, data, { cloudDirs, domainStore, ui: activeUi }) : null),
    [entity, data, cloudDirs, domainStore, activeUi, locale],
  );

  const mode: "mock" | "real" = data.source === "real" ? "real" : "mock";

  useEffect(() => {
    let alive = true;
    void getPlatformInfo().then((info) => {
      if (alive) setPlatformInfo(info);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const apply = () => {
      const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
      document.documentElement.dataset.theme = theme === "system" ? (prefersDark ? "dark" : "light") : theme;
    };
    apply();
    try {
      localStorage.setItem("pilot.theme", theme);
    } catch {
      /* ignore */
    }
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (theme === "system" && mq?.addEventListener) {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [theme]);


  useEffect(() => {
    const onResize = () =>
      setViewport({
        width: Math.min(document.documentElement.clientWidth || window.innerWidth, FRAME_W),
        height: window.innerHeight,
      });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const view = window.visualViewport;
    const shell = root.current;
    if (!view || !shell) return;
    const update = () => {
      const bounds = shell.getBoundingClientRect();
      const visualBottom = view.offsetTop + view.height;
      if (view.scale === 1) {
        shell.style.setProperty("--pilot-viewport-bottom", `${Math.max(0, bounds.bottom - visualBottom)}px`);
        shell.style.setProperty("--pilot-visible-height", `${Math.max(0, Math.min(bounds.bottom, visualBottom) - Math.max(bounds.top, view.offsetTop))}px`);
      } else {
        shell.style.removeProperty("--pilot-viewport-bottom");
        shell.style.removeProperty("--pilot-visible-height");
      }
    };
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update);
    update();
    return () => {
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update);
    };
  }, []);

  /* 桌面快捷键：⌘K / Ctrl+K 或非输入态按 / 立刻聚焦底部命令胶囊 */
  useEffect(() => {
    if (guideVisible || loginOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      const target = e.target as HTMLElement | null;
      const editing = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable));
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (!editing && e.key === "/")) {
        const input = document.querySelector<HTMLInputElement>(".pt-orb-input");
        if (!input) return;
        e.preventDefault();
        setSettingsOpen(false);
        changeOrbActive(true);
        input.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changeOrbActive, guideVisible, loginOpen]);

  useEffect(() => {
    let cancelled = false;
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200));
    const remoteLoad = pilotFetch("/__pilot/brain/state", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ ok?: boolean; state?: Parameters<PilotBrain["restore"]>[0] | null }>) : null))
      .then((payload) => (payload?.ok && payload.state ? payload.state : null))
      .catch(() => null);
    void Promise.race([
      remoteLoad.then((remote) => remote ?? storeRef.current!.load().catch(() => null)),
      timeout,
    ])
      .then((s) => {
        if (!cancelled && s) {
          brain.restore(s);
        }
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [brain]);

  const persist = useCallback(() => {
    setBrainRev((n) => n + 1);
    const snap = brain.snapshot();
    void storeRef.current!.save(snap).catch(() => undefined);
    if (brainSaveTimerRef.current !== null) window.clearTimeout(brainSaveTimerRef.current);
    brainSaveTimerRef.current = window.setTimeout(() => {
      brainSaveTimerRef.current = null;
      void pilotFetch("/__pilot/brain/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(brain.snapshot()),
      }).catch(() => undefined);
    }, 350);
  }, [brain]);

  /* 启动时自动挂载已运行的本机轻量决策模型（仅在用户尚未配置模型且未手动关闭开关时生效） */
  useEffect(() => {
    let cancelled = false;
    void pilotFetch("/__pilot/model/discover", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ ok?: boolean; servers?: DiscoveredModelServer[] }>) : null))
      .then((payload) => {
        if (cancelled || !payload?.servers) return;
        const servers = payload.servers;
        try {
          if (localStorage.getItem(MODEL_EXPLICIT_OFF_KEY) === "1") return;
        } catch {
          /* ignore */
        }
        let chosen: { endpoint: string; model: string; loaded: boolean; loadedIds: Set<string>; isMad: boolean } | null = null;
        for (const sv of servers) {
          const chats = sv.models.filter((m) => m.role === "chat");
          if (chats.length === 0) continue;
          const isMad = sv.endpoint === "pilotthu://madmodel" || sv.endpoint === "onethu://madmodel";
          const loadedChats = chats.filter((m) => m.loaded === true);
          const pool = loadedChats.length > 0 ? loadedChats : chats;
          const preferred = pool.find((m) => /qwen3\.8|qwen3\.5|minicpm/i.test(m.id)) ?? pool[0]!;
          chosen = {
            endpoint: sv.endpoint,
            model: preferred.id,
            loaded: loadedChats.length > 0,
            loadedIds: new Set(loadedChats.map((m) => m.id)),
            isMad,
          };
          break;
        }
        if (!chosen) return;
        setModelConfig((prev) => {
          const cur = prev.model.trim();
          const ep = prev.endpoint.trim();
          const prevIsLocalDefault = !prev.apiKey.trim() && /^http:\/\/(127\.0\.0\.1|localhost):\d+/i.test(ep);
          const migrateMad = Boolean(chosen!.isMad && ep === "onethu://madmodel" && chosen!.endpoint === "pilotthu://madmodel");
          const upgradeToMad = Boolean(chosen!.isMad && prevIsLocalDefault);
          const staleLocal = Boolean(cur && ep === chosen!.endpoint && chosen!.loaded && !chosen!.loadedIds.has(cur));
          if (cur && !staleLocal && !upgradeToMad && !migrateMad) return prev;
          const next: ModelConfig = {
            ...prev,
            enabled: true,
            format: "openai-completions",
            urlMode: "auto",
            endpoint: chosen!.endpoint,
            model: chosen!.model,
            timeoutMs: Math.max(prev.timeoutMs, chosen!.isMad ? 12000 : 6000),
          };
          try {
            localStorage.setItem(MODEL_CONFIG_KEY, JSON.stringify(next));
          } catch {
            /* ignore */
          }
          llmCacheRef.current.clear();
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [baseData.fetchedAt]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), /权限未开启$/.test(toast) ? 8000 : 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const ctxFor = useCallback(
    (stateBucket: string, prevKind: string | null): ContextVector => {
      const now = new Date();
      const pending = data.homeworks.filter((h) => !h.submitted && Number.isFinite(h.hoursLeft)).map((h) => h.hoursLeft);
      return buildContext({
        hour: now.getHours() + now.getMinutes() / 60,
        weekday: now.getDay(),
        deadlineHours: pending.length > 0 ? Math.min(...pending) : null,
        viewport: viewport.width < 540 ? "mobile" : "desktop",
        stateBucket,
        prevKind,
      });
    },
    [viewport.width, data],
  );

  const loadDomain = useCallback((ref: EntityRef, key: string, pillValue?: string) => {
    const generation = domainGeneration.current;
    const requestKey = `dom:${generation}:${key}`;
    if (inflightRef.current.has(requestKey)) return;
    inflightRef.current.add(requestKey);
    void fetchDomainSlice(ref, pillValue)
      .catch(() => ({ status: "error" } as const))
      .then(entry => {
        if (domainGeneration.current === generation) setDomainStore(prev => ({ ...prev, [key]: entry }));
      })
      .finally(() => inflightRef.current.delete(requestKey));
  }, []);

  /* 按需加载：作业详情、课程公告、以及各域视图（完整独立视图自行管理拉取） */
  useEffect(() => {
    if (mode !== "real" || !entity || (session?.status !== "ready" && real.status !== "ready")) return;
    if (
      (entity.kind === "hub" && ["cloud_repos", "gitlab", "xk", "xiaoda", "thubook"].includes(entity.id)) ||
      entity.kind === "gitlab_repo" ||
      entity.kind === "gitlab_tree"
    ) {
      return;
    }
    let cancelled = false;

    const dKey = domainCacheKey(entity, activeUi.pill);
    if (dKey) {
      if (!domainStore[dKey]) {
        const pillValue =
          entity.kind === "bbs"
            ? activeUi.pill("kind", "yb")
            : entity.kind === "hub" && entity.id === "courses"
              ? activeUi.pill("sem", "current")
              : entity.kind === "schedule" ? activeUi.pill("weekSwitch", "0") : "yb";
        loadDomain(entity, dKey, pillValue);
      }
      return;
    }

    if (entity.kind === "homework") {
      const hw = data.homeworks.find(h => h.ref.id === entity.id);
      const generation = domainGeneration.current;
      const key = `hw:${generation}:${entity.id}`;
      if (hw?.detailRef && !hw.detailLoaded && !hwDetails[hw.ref.id] && !inflightRef.current.has(key)) {
        inflightRef.current.add(key);
        void fetchHomeworkDetail(hw.detailRef).then(
          patch => {
            if (domainGeneration.current === generation) setHwDetails(prev => ({ ...prev, [hw.ref.id]: patch }));
          },
          () => {
            if (domainGeneration.current === generation) setHwDetails(prev => ({ ...prev, [hw.ref.id]: "error" }));
          },
        ).finally(() => inflightRef.current.delete(key));
      }
    } else if (entity.kind === "cloud_node") {
      const parsed = parseCloudRefId(entity.id);
      if (parsed) {
        const dirPath = parsed.kind === "dir" ? parsed.path : parentCloudPath(parsed.path);
        const cacheKey = `${parsed.repoId}:${dirPath}`;
        const isInitialRoot = data.cloud.repoId === parsed.repoId && dirPath === "/";
        const key = `cloud:${cacheKey}`;
        if (!isInitialRoot && !cloudDirs[cacheKey] && !inflightRef.current.has(key)) {
          inflightRef.current.add(key);
          void fetchCloudDir(parsed.repoId, dirPath)
            .then((entries) => {
              if (!cancelled) setCloudDirs((prev) => ({ ...prev, [cacheKey]: { loaded: true, entries } }));
            })
            .catch(() => undefined)
            .finally(() => {
              inflightRef.current.delete(key);
            });
        }
      }
    }

    return () => {
      cancelled = true;
    };
  }, [mode, entity, activeUi, session?.status, real.status, data.homeworks, data.courses, data.cloud.repoId, hwDetails, cloudDirs, domainStore, loadDomain]);

  const newsEntry = domainStore["hub:news"];
  const examEntry = domainStore["hub:exams"];
  const activeAgendaKey = entity ? domainCacheKey(entity, activeUi.pill) ?? "" : "";
  const activeAgendaEntry = activeAgendaKey.startsWith("hub:agenda:") ? domainStore[activeAgendaKey] : undefined;
  const activeAgenda = activeAgendaEntry?.data as CampusAgendaData | undefined;
  const loadedAgendaExams = useMemo(() => {
    for (const [key, entry] of Object.entries(domainStore)) {
      if (!key.startsWith("hub:agenda:") || entry.status !== "ready") continue;
      const agenda = entry.data as CampusAgendaData | undefined;
      if (agenda?.exams && !agenda.failed?.includes("考试")) return agenda.exams;
    }
  }, [domainStore]);
  const examRows = examEntry?.status === "ready" ? examEntry.data as CampusExam[] : loadedAgendaExams;
  const campusExams = useMemo(() => buildCampusAgenda(data, { exams: examRows, schedule: activeAgenda?.schedule })
    .filter(event => event.kind === "exam"), [data, examRows, activeAgenda?.schedule]);
  const needExams = messagesOpen || timetableEvent?.kind === "course" || timetableEvent?.kind === "exam";
  const canLoadMessages = screen === "canvas" && mode === "real" && (session?.status === "ready" || real.status === "ready");
  useEffect(() => {
    if (!canLoadMessages) return;
    if (messagesOpen && !newsEntry) loadDomain(CAMPUS_NEWS, "hub:news");
    const readingAgenda = !activeAgendaEntry && activeAgendaKey.startsWith("hub:agenda:") &&
      inflightRef.current.has(`dom:${domainGeneration.current}:${activeAgendaKey}`);
    if (needExams && !examEntry && !examRows && !readingAgenda) loadDomain(EXAM_SCHEDULE, "hub:exams");
  }, [canLoadMessages, messagesOpen, needExams, newsEntry, examEntry, examRows, activeAgendaKey, activeAgendaEntry, loadDomain]);

  useEffect(() => {
    if (mode !== "real" || !entity || (session?.status !== "ready" && real.status !== "ready")) return;
    const readAll = entity.kind === "hub" && ["courses", "learn_notices"].includes(entity.id);
    if (!readAll && entity.kind !== "course") return;
    const generation = domainGeneration.current;
    const keyFor = (id: string) => `notices:${generation}:${id}`;
    const ids = baseData.courses
      .filter(course => readAll || course.ref.id === entity.id)
      .map(course => course.ref.id)
      .filter(id => !courseNotices[id] && !inflightRef.current.has(keyFor(id)));
    for (const id of ids) inflightRef.current.add(keyFor(id));
    void (async () => {
      for (let index = 0; index < ids.length && generation === domainGeneration.current; index += 4) {
        await Promise.all(ids.slice(index, index + 4).map(async id => {
          try {
            const items = await fetchCourseNotices(id);
            if (generation === domainGeneration.current) setCourseNotices(prev => ({ ...prev, [id]: items }));
          } catch {
            if (generation === domainGeneration.current) setCourseNotices(prev => ({ ...prev, [id]: "error" }));
          } finally {
            inflightRef.current.delete(keyFor(id));
          }
        }));
      }
    })();
  }, [mode, entity, session?.status, real.status, baseData.courses, courseNotices]);

  useEffect(() => {
    const key = "schedule:academic-calendar";
    if (entity?.kind !== "schedule" || mode !== "real" || (session?.status !== "ready" && real.status !== "ready") || domainStore[key]) return;
    const generation = domainGeneration.current;
    const request = `${key}:${generation}`;
    if (inflightRef.current.has(request)) return;
    inflightRef.current.add(request);
    void pilotFetch("/__pilot/real/academic-calendar")
      .then(response => response.json() as Promise<{ ok?: boolean; value?: unknown }>)
      .catch((): { ok: false; value?: unknown } => ({ ok: false }))
      .then(result => {
        if (generation === domainGeneration.current) {
          setDomainStore(prev => ({ ...prev, [key]: result.ok ? { status: "ready", data: result.value } : { status: "error" } }));
        }
      }).finally(() => inflightRef.current.delete(request));
  }, [entity?.kind, mode, session?.status, real.status, domainStore]);

  /* 拉取 PilotTHU 独立服务暴露的能力清单（含只读与可确认写入操作） */
  useEffect(() => {
    let cancelled = false;
    void pilotFetch("/__pilot/real/commands", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ ok?: boolean; operations?: DaemonOperation[] }>) : null))
      .then((payload) => {
        if (!cancelled && payload?.ok && Array.isArray(payload.operations)) {
          setDaemonOps(payload.operations);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantReal, baseData.fetchedAt]);

  const opCounts = useMemo(() => {
    const read = daemonOps.filter((o) => !o.mutation).length;
    return { read, write: daemonOps.length - read };
  }, [daemonOps]);

  const opItems = useMemo(
    () =>
      daemonOps.map((op) => {
        const ns = op.name.split(".")[0] ?? "";
        const nsCn = NS_LABEL[ns] ?? ns;
        return {
          id: `op:${op.name}`,
          label: op.name,
          sublabel: ui("{service}, {access}", { service: ui(nsCn), access: ui(op.mutation ? "写入" : "只读") }),
          keywords: [ns, nsCn, op.name.replace(".", " "), op.mutation ? "写入" : "只读"],
          prior: op.mutation ? 0.12 : 0.14,
        };
      }),
    [daemonOps, locale],
  );

  const curatedActionItems = useMemo(() => {
    if (daemonOps.length === 0) return [];
    const available = new Set(daemonOps.map((o) => o.name));
    return CURATED_ACTIONS.filter((a) => available.has(a.op)).map((a) => ({
      id: `op:${a.op}`,
      label: a.label,
      sublabel: a.sublabel,
      keywords: locale === "en-US" ? [...a.keywords, ui(a.label), ui(a.sublabel)] : a.keywords,
      prior: a.prior,
    }));
  }, [daemonOps, locale]);

  const { histCourseItems, histCourseRefMap } = useMemo(() => {
    const list: Array<{ id: string; label: string; sublabel: string; keywords: string[]; prior: number }> = [];
    const refs = new Map<string, EntityRef>();
    const currentIds = new Set(data.courses.map((c) => c.ref.id));
    for (const [key, entry] of Object.entries(domainStore)) {
      if (!key.startsWith("hub:courses:sem:") || entry.status !== "ready") continue;
      const sem = key.slice("hub:courses:sem:".length);
      const courses = ((entry.data as { courses?: Array<{ id?: string; wlkcid?: string; courseId?: string; name?: string; englishName?: string; teacherName?: string; timeAndLocation?: string[] }> } | undefined)?.courses ?? []);
      for (const c of courses) {
        const rawId = c.id ?? c.wlkcid ?? c.courseId;
        const cid = typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : "";
        if (!cid || currentIds.has(cid) || refs.has(`hist_course:${cid}`)) continue;
        const label = String(c.name ?? "课程").trim();
        const englishName = typeof c.englishName === "string" ? c.englishName.trim() : "";
        const teacher = String(c.teacherName ?? "").trim();
        const schedule = (c.timeAndLocation ?? []).join(", ");
        const optId = `hist_course:${cid}`;
        refs.set(optId, { kind: "hist_course", id: cid, label, meta: { semester: sem, teacher, schedule, englishName } });
        list.push({
          id: optId,
          label,
          sublabel: [teacher, sem].filter(Boolean).join(" "),
          keywords: ["历史课程", sem, teacher, englishName].filter(Boolean),
          prior: 0.31,
        });
      }
    }
    return { histCourseItems: list, histCourseRefMap: refs };
  }, [domainStore, data.courses]);

  const hwCourseMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const h of data.homeworks) m.set(`homework:${h.ref.id}`, h.course.label);
    return m;
  }, [data.homeworks]);
  const deadlineByRef = useMemo(() => {
    const deadlines = new Map<string, DeadlineLabel>();
    for (const homework of data.homeworks) {
      const deadline = ifgoDeadlineLabel(homework, deadlineOrderAt);
      if (deadline) deadlines.set(refKey(homework.ref), deadline);
    }
    return deadlines;
  }, [data.homeworks, deadlineOrderAt]);
  const urgentDeadlineCount = useMemo(() =>
    [...deadlineByRef.values()].filter(deadline => deadline.tone === "red").length, [deadlineByRef]);
  const appBadgeCount = mode === "real" && !loginOpen ? urgentDeadlineCount : 0;
  useEffect(() => {
    if (!isTauriRuntime() || permissionPlatform === "android" || permissionPlatform === "pending") return;
    if (permissionPlatform === "macos") {
      const sync = () => {
        void invoke("pilot_set_dock_badge", { count: appBadgeCount })
          .catch(error => reportPilotError("app.badge", error));
      };
      sync();
      window.addEventListener("focus", sync);
      return () => window.removeEventListener("focus", sync);
    }
    void getCurrentWindow().setBadgeCount(appBadgeCount || undefined)
      .catch(error => reportPilotError("app.badge", error));
  }, [appBadgeCount, permissionPlatform]);

  const entityItems = useMemo(() => {
    const base = entityOptions(data).map(item => {
      if (locale !== "en-US") return item;
      const aliases = [item.label, item.sublabel, item.description].flatMap(text => text && ui(text) !== text ? [ui(text)] : []);
      return aliases.length ? { ...item, keywords: [...(item.keywords ?? []), ...aliases] } : item;
    });
    if (!wantReal || daemonOps.length === 0) return base;
    const available = new Set(daemonOps.map((o) => o.name));
    return base.filter((it) => {
      if (!it.id.startsWith("hub:")) return true;
      const req = HUB_REQUIRED_OP[it.id.slice(4)];
      return !req || available.has(req);
    });
  }, [data, wantReal, daemonOps, locale]);
  const displayResult = useCallback((id: string, label: string) => {
    if (locale !== "en-US") return label;
    if (id.startsWith("course:")) return data.courses.find(course => `course:${course.ref.id}` === id)?.englishName ?? label;
    if (id === "cloud_node:learn-files") {
      const owner = data.cloud.course;
      const name = owner && (data.courses.find(course => course.ref.id === owner.id)?.englishName || owner.label);
      return [name, ui("课程文件")].filter(Boolean).join(" · ");
    }
    const englishName = histCourseRefMap.get(id)?.meta?.englishName;
    if (typeof englishName === "string" && englishName) return englishName;
    return /^(?:hub|schedule|card|op):|^cap-/.test(id) ? ui(label) : label;
  }, [data.cloud.course, data.courses, histCourseRefMap, locale]);
  const displayHint = useCallback((id: string, hint?: string) => {
    if (id.startsWith("homework:")) {
      const homework = data.homeworks.find(item => refKey(item.ref) === id);
      if (homework) {
        if (homework.submitted && homework.graded && homework.grade) {
          const grade = homework.grade.trim();
          return ui("已批改 {grade}", { grade: /^-?\d+(?:\.\d+)?$/.test(grade) ? `${grade} ${ui("分")}` : ui(grade) });
        }
        return ui(homework.submitted ? homework.graded ? "已批改" : "已提交" : homework.hoursLeft < 0 ? "已过截止" : "无明确截止时间");
      }
    }
    if (id.startsWith("hist_course:")) {
      const teacher = histCourseRefMap.get(id)?.meta?.teacher;
      return typeof teacher === "string" ? teacher : hint;
    }
    if (id === "hub:courses") return ui("{count} 门课", { count: data.courses.length });
    if (id === "hub:homeworks") return ui("{pending} 个待交, 共 {total} 份", {
      pending: data.homeworks.filter(item => !item.submitted && item.hoursLeft >= 0).length, total: data.homeworks.length,
    });
    if (id === "hub:cloud_repos" && data.cloudConnected) return ui("{count} 个资料库", { count: (data.cloudRepos ?? []).length });
    if (id.startsWith("schedule:")) return scheduleNextLabel(data);
    if (id.startsWith("card:")) return cardBalanceLabel(data.card);
    if (id === "cloud_node:learn-files") return ui("共 {count} 个文件", { count: data.cloud.children.length });
    return hint && ui(hint);
  }, [data, histCourseRefMap, locale]);
  const primaryItems = useMemo(
    () => [...entityItems, ...histCourseItems, ...CAPABILITIES.map(item => locale === "en-US"
      ? { ...item, keywords: [...(item.keywords ?? []), ui(item.label)] } : item), ...curatedActionItems],
    [entityItems, histCourseItems, curatedActionItems, locale],
  );
  const commandQuery = useMemo(() => {
    const command = commandSearchText(query);
    if (command === null || command !== query.trim()) return command;
    return daemonOps.some(op => op.name.toLowerCase().startsWith(command.toLowerCase())) ? command : null;
  }, [query, daemonOps]);
  const explicitOp = commandQuery !== null;
  const searchPool = explicitOp ? opItems : primaryItems;
  const searchCtx = useMemo(() => ctxFor(manifest?.stateBucket ?? "other", entity?.kind ?? null), [ctxFor, manifest?.stateBucket, entity?.kind]);
  const labelOf = useCallback((id: string) => searchPool.find((i) => i.id === id)?.label ?? id, [searchPool]);
  const hintOf = useCallback((id: string) => searchPool.find((i) => i.id === id)?.sublabel, [searchPool]);
  const pathOf = useCallback((id: string) => {
    const historical = histCourseRefMap.get(id);
    return historical ? entityBreadcrumb(data, historical) : optionPath(data, id);
  }, [data, histCourseRefMap, locale]);

  const contextSummary: CampusContextSummary = useMemo(() => {
    const now = new Date();
    const pending = sortHomeworks(data.homeworks.filter((h) => !h.submitted));
    return {
      nowLabel: `${WEEKDAY_CN[now.getDay()]} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
      viewport: viewport.width < 540 ? "mobile" : "desktop",
      currentEntity: entity ? { kind: entity.kind, label: entity.label } : null,
      nextClass: data.schedule.next ?? null,
      urgentHomeworks: pending.slice(0, 5).map((h) => ({ title: h.ref.label, course: h.course.label, hint: homeworkHint(h) })),
      courseCount: data.courses.length,
      pendingCount: pending.length,
    };
  }, [data, viewport.width, entity]);

  const injectionRef = useRef("");
  injectionRef.current = buildInjectionContext(contextSummary);

  const [modelRequests, setModelRequests] = useState(0);
  const llmEngine = useMemo(() => {
    if (!modelConfig.enabled || !modelConfig.endpoint.trim() || !modelConfig.model.trim()) return null;
    const transport = createBridgeTransport(modelConfig.timeoutMs);
    return new LlmJevEngine(modelConfig, {
      transport: async request => {
        request.signal?.throwIfAborted();
        setModelRequests(count => count + 1);
        try { return await transport(request); }
        finally { setModelRequests(count => count - 1); }
      },
      contextProvider: () => injectionRef.current,
    });
  }, [modelConfig]);
  const modelStatus = modelRequests > 0 ? ui("模型搜索中") : undefined;

  const localEverydayAction = useMemo(() => explicitOp ? null : parseEverydayIntent(query), [explicitOp, query]);
  const localCampusAction = useMemo(() => explicitOp ? null : parseCampusIntent(query), [explicitOp, query]);
  const xiaodaEntry = useMemo(() => explicitOp ? null : parseXiaodaEntry(query), [explicitOp, query]);
  const xiaodaDraft = xiaodaEntry?.kind === "ask" ? xiaodaEntry.question : undefined;
  const localRead = localEverydayAction?.kind === "read" ? localEverydayAction : null;
  const thubookEntry = !explicitOp && /^(?:(?:打开|看看?|进入|查看)\s*)?(?:thubook|thu\s*手册|清华手册|校园手册|新生词典|campus handbook)$/i.test(query.trim());
  const planCandidate = !explicitOp && !xiaodaEntry && !thubookEntry && query.trim().length >= 3 &&
    !isDirectHomeworkRequest(query, localEverydayAction);
  const currentPlan = planCandidate && semanticPlan?.query === query && semanticPlan.engine === llmEngine ? semanticPlan : null;
  const planning = Boolean(llmEngine && planCandidate && !currentPlan);
  const modelHasWasherLookup = currentPlan?.plan?.steps.some(step => step.tool === "washers") === true;
  const washerKind = planCandidate && !modelHasWasherLookup ? namedWasherKind(query) : undefined;
  const groundedWasherPlan = washerKind && washerLookup?.query === query ? washerLookup.plan : null;
  const handbookSearch = !explicitOp && !xiaodaEntry && !thubookEntry && !groundedWasherPlan && query.trim().length >= 2;
  const everydayAction = localEverydayAction;
  const quickAction = localRead?.view === "classrooms" || localRead?.actions?.length ? null : localCampusAction;
  const structuredInput = Boolean(xiaodaEntry || thubookEntry || planning || currentPlan?.plan || quickAction || everydayAction);
  const canWarmLibrary = mode === "real" && session?.status === "ready";

  useEffect(() => {
    if (!orbActive || !llmEngine || !planCandidate) return;
    const controller = new AbortController();
    const today = campusDate();
    const finish = (plan: IfgoPlan | null) => {
      if (!controller.signal.aborted) setSemanticPlan({ query, engine: llmEngine, plan });
    };
    const timer = window.setTimeout(() => {
      if (canWarmLibrary) {
        const seat = localCampusAction?.kind === "seat" ? localCampusAction
          : independentCampusActions(query, today)?.find(action => action.kind === "seat");
        if (seat?.kind === "seat") void warmLibrarySeat(seat, controller.signal).catch(() => undefined);
      }
      void llmEngine.campusPlan(query, today, IFGO_CAPABILITIES, controller.signal)
        .then(value => finish(parseIfgoPlan(value)))
        .catch(() => {
          if (!controller.signal.aborted) reportPilotError("ifgo.plan", "MODEL_PLAN_UNAVAILABLE");
          finish(null);
        });
    }, 260);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [orbActive, llmEngine, query, planCandidate, canWarmLibrary, localCampusAction]);

  useEffect(() => {
    if (!orbActive || !washerKind) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void fetchWasherData(null, { catalog: true, signal }).then(({ groups }) => {
        if (signal.aborted) return;
        const place = resolveNamedWasherBuilding(groups ?? [], query);
        if (place) setWasherLookup({ query, plan: {
          steps: [{ id: "a", tool: "washers", input: { ...place, kind: washerKind } }],
          show: ["a"], needs: [],
        } });
      }).catch(() => undefined);
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [orbActive, query, washerKind]);

  const baseLlmCandidates = useMemo(() => {
    const out: typeof primaryItems = [];
    const seen = new Set<string>();
    const formatForLlm = (it: (typeof primaryItems)[number]) => {
      const cname = hwCourseMap.get(it.id);
      if (!cname) return it;
      return { ...it, sublabel: `${cname.slice(0, 7)} ${it.sublabel ?? ""}`.trim() };
    };
    const add = (it: (typeof primaryItems)[number] | undefined) => {
      if (!it || seen.has(it.id)) return;
      seen.add(it.id);
      out.push(formatForLlm(it));
    };
    for (const it of entityItems) if (it.id.startsWith("course:")) add(it);
    for (const it of histCourseItems.slice(0, 8)) add(it);
    for (const it of entityItems) if (it.id.startsWith("schedule:") || it.id.startsWith("card:")) add(it);
    for (const it of entityItems) if (it.id.startsWith("hub:")) add(it);
    for (const it of curatedActionItems) add(it);
    const urgentIds = new Set(sortHomeworks(data.homeworks).slice(0, 10).map((h) => `homework:${h.ref.id}`));
    for (const it of entityItems) if (urgentIds.has(it.id)) add(it);
    for (const it of entityItems.filter((x) => x.id.startsWith("cloud_node:")).slice(0, 6)) add(it);
    return out;
  }, [entityItems, histCourseItems, curatedActionItems, data.homeworks, hwCourseMap]);

  const llmCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return baseLlmCandidates;
    const seen = new Set(baseLlmCandidates.map((it) => it.id));
    const extras: Array<{ item: (typeof primaryItems)[number]; hits: number }> = [];
    const chars = [...new Set([...q].filter((ch) => ch.trim().length > 0))];
    for (const it of primaryItems) {
      if (seen.has(it.id)) continue;
      const hay = `${it.label} ${it.sublabel ?? ""} ${hwCourseMap.get(it.id) ?? ""}`.toLowerCase();
      let hits = 0;
      for (const ch of chars) if (hay.includes(ch)) hits++;
      if (hits > 0) extras.push({ item: it, hits });
    }
    if (extras.length === 0) return baseLlmCandidates;
    extras.sort((a, b) => b.hits - a.hits);
    const tail = extras.slice(0, 10).map(({ item }) => {
      const cname = hwCourseMap.get(item.id);
      return cname ? { ...item, sublabel: `${cname.slice(0, 7)} ${item.sublabel ?? ""}`.trim() } : item;
    });
    return [...baseLlmCandidates, ...tail].slice(0, 68);
  }, [baseLlmCandidates, primaryItems, query, hwCourseMap]);

  /* 亚秒级异步 Embedding 向量匹配（140ms 防抖，候选项向量常驻内存，直接兼容本机 nomic-embed） */
  useEffect(() => {
    const q = query.trim();
    if (!orbActive || structuredInput || !modelConfig.enabled || !modelConfig.embedModel.trim() || !modelConfig.endpoint.trim() || q.length < 2) {
      setEmbedState((prev) => (prev.query ? { query: "", scores: new Map() } : prev));
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      void embedIndexRef
        .current!.rank(modelConfig, q, llmCandidates, createBridgeTransport(modelConfig.timeoutMs), ctrl.signal)
        .then((scores) => {
          if (!ctrl.signal.aborted) setEmbedState({ query: q, scores });
        })
        .catch(() => undefined);
    }, 140);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [orbActive, query, modelConfig, llmCandidates, structuredInput]);

  /* 语义检索与关键词共同召回相关结果。 */
  useEffect(() => {
    const q = query.trim();
    const readyToAsk = q.length >= 2 || (q.length === 1 && /[\u4e00-\u9fff]/.test(q));
    if (!orbActive || !llmEngine || !readyToAsk || explicitOp || structuredInput) {
      setLlmState((prev) => (prev.pending || prev.query ? { query: "", picks: [], pending: false } : prev));
      return;
    }
    const cacheKey = `${new Date().getHours()}:${entity?.id ?? "void"}:${q}`;
    const cached = llmCacheRef.current.get(cacheKey);
    if (cached) {
      setLlmState({ query: q, picks: cached, pending: false });
      return;
    }
    const ctrl = new AbortController();
    setLlmState({ query: q, picks: [], pending: true });
    const timer = setTimeout(() => {
      void llmEngine
        .choice(searchCtx, q, llmCandidates, ctrl.signal)
        .then((picks) => {
          if (ctrl.signal.aborted) return;
          if (llmCacheRef.current.size >= 48) {
            const first = llmCacheRef.current.keys().next().value;
            if (first !== undefined) llmCacheRef.current.delete(first);
          }
          llmCacheRef.current.set(cacheKey, picks);
          setLlmState({ query: q, picks, pending: false });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setLlmState({ query: q, picks: [], pending: false });
        });
    }, 130);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [orbActive, query, explicitOp, llmEngine, searchCtx, llmCandidates, entity?.id, structuredInput]);

  const ranked = useMemo(() => {
    return brain.search.rank(commandQuery ?? query, searchPool, searchCtx);
  }, [brain, query, commandQuery, searchPool, searchCtx]);

  const activeLlmMap = useMemo(() => {
    const map = new Map<string, number>();
    if (llmState.query === query.trim()) {
      for (const p of llmState.picks) map.set(p.id, p.prob);
    }
    return map;
  }, [llmState, query]);

  const activeEmbedMap = useMemo(
    () => (embedState.query === query.trim() ? embedState.scores : new Map<string, number>()),
    [embedState, query],
  );

  const mergedRanked = useMemo(() => {
    if (activeLlmMap.size === 0 && activeEmbedMap.size === 0) return ranked;
    let maxLp = 0;
    for (const prob of activeLlmMap.values()) maxLp = Math.max(maxLp, prob);
    return ranked.map(item => {
      const prob = activeLlmMap.get(item.id) ?? 0;
      const embedding = activeEmbedMap.get(item.id) ?? 0;
      return { ...item, score: item.score + (maxLp ? prob / maxLp * 2.25 : 0) + (embedding >= MIN_EMBED ? embedding * 0.9 : 0) };
    }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }, [ranked, activeLlmMap, activeEmbedMap]);

  const results: OrbItem[] = useMemo(() => {
    if (thubookEntry) return [{ id: "hub:thubook", label: "THUBook", path: pathOf("hub:thubook"), hint: ui("清华手册") }];
    if (xiaodaDraft !== undefined) return [{ id: "op:xiaoda.ask", label: ui("问清小搭"), path: ui("清小搭") }];
    if (xiaodaEntry?.kind === "browse") return [{ id: "hub:xiaoda", label: ui("清小搭"), path: pathOf("hub:xiaoda") }];
    const q = query.trim();
    const typed = q.length > 0;
    const list = typed
      ? mergedRanked.filter(
          (r) =>
            r.lexical >= MIN_LEXICAL ||
            r.intent >= MIN_INTENT ||
            activeLlmMap.has(r.id) ||
            (activeEmbedMap.get(r.id) ?? 0) >= MIN_EMBED,
        )
      : mergedRanked;
    return list.slice(0, 10).map(r => ({
      id: r.id,
      label: displayResult(r.id, labelOf(r.id)),
      hint: displayHint(r.id, hintOf(r.id)),
      path: pathOf(r.id),
      deadline: deadlineByRef.get(r.id),
    }));
  }, [mergedRanked, query, xiaodaEntry, xiaodaDraft, thubookEntry, locale, activeLlmMap, activeEmbedMap, labelOf, hintOf, pathOf, displayResult, displayHint, deadlineByRef]);


  // A saved residence can inform IF predictions while the search is open.
  useEffect(() => {
    if (mode !== "real" || !orbActive || washerSummary) return;
    const saved = readSavedWasherBuilding();
    if (!saved) return;
    let cancelled = false;
    void fetchWasherData(saved)
      .then((payload) => {
        if (cancelled || !payload?.ok || !payload.building?.name) return;
        let idle = 0;
        let total = 0;
        for (const rm of payload.rooms ?? []) {
          for (const w of rm.washers ?? []) {
            if (!washerTypeMatches(w, "washer") || washerReportStale(w.updateTime) || !["idle", "working"].includes(w.status ?? "")) continue;
            total++;
            if (w.status === "idle") idle++;
          }
        }
        if (total > 0) setWasherSummary({ building: payload.building.name, idle, total, provider: payload.building.provider });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mode, orbActive, washerSummary]);

  const ambientCandidates = useMemo(
    () => buildAmbientCandidates(data, domainStore, washerSummary),
    [data, domainStore, washerSummary],
  );
  const ambientPool = useMemo(
    () =>
      ambientCandidates.map((c) => ({
        id: c.targetId,
        label: c.text,
        keywords: c.keywords,
        prior: c.prior,
      })),
    [ambientCandidates],
  );
  const ambientBrainRanked = useMemo(() => {
    return brain.search.rank("", ambientPool, searchCtx);
  }, [brain, ambientPool, searchCtx]);

  const ambientLlmKey = `${new Date().getHours()}:${mode}:${data.fetchedAt ?? 0}:${ambientCandidates.length}:${modelConfig.model.trim()}`;
  const showingPredictions = (orbActive || ifgo !== null) && !query.trim();
  const ambientScored = ambientLlm?.key === ambientLlmKey;
  useEffect(() => {
    if (!showingPredictions || !llmEngine || ambientCandidates.length === 0 || ambientScored) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      void llmEngine.selectAmbient(
        ambientCandidates.map((c) => ({ id: c.id, text: c.text, category: c.category, urgency: c.urgency })),
        ctrl.signal,
      ).then((scores) => {
        if (!ctrl.signal.aborted) setAmbientLlm({ key: ambientLlmKey, scores });
      }).catch(() => undefined);
    }, 90);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [showingPredictions, llmEngine, ambientCandidates, ambientLlmKey, ambientScored]);

  const ambientRanked = useMemo(() => {
    void brainRev;
    const lastKey = entity ? refKey(entity) : null;
    const previous = history.at(-1);
    const prev2Key = previous ? refKey(previous) : null;
    const behaviorScores = new Map<string, { score: number; fromStep: boolean }>();
    for (const candidate of ambientCandidates) {
      const affinity = brain.behavior.ambientAffinity(candidate.targetId, lastKey, prev2Key);
      if (affinity.score > 0.01) behaviorScores.set(candidate.targetId, affinity);
    }
    return rankAmbientDanmaku(ambientCandidates, ambientBrainRanked, ambientScored ? ambientLlm.scores : new Map(), new Date().getHours(), {
      limit: 6,
      maxPerCategory: 2,
      behaviorScores,
    });
  }, [ambientCandidates, ambientBrainRanked, ambientScored, ambientLlm, brain, brainRev, entity, history]);

  const catalog = useMemo(() => pointerCatalog(data), [data]);
  const pointerCandidates = useMemo(() => {
    if (!manifest) return [];
    const currentCourseId = resolveCourseId(data, manifest.entity);
    return collectPointers(manifest, catalog, {
      currentCourseId,
      courseIdOf: (ref) => resolveCourseId(data, ref),
      isValidRef: (ref) =>
        ref.kind === "text" || ref.kind === "ambig"
          ? ifgoOptions(manifest.entity, ref, data, cloudDirs).length > 0
          : findManifest(ref, data, { cloudDirs, domainStore }) !== null,
    });
  }, [manifest, catalog, data, cloudDirs, domainStore]);
  const predictedPointers = useMemo(() => [...pointerCandidates]
    .sort((a, b) => b.prior - a.prior || a.id.localeCompare(b.id))
    .slice(0, 12)
    .map(({ label, ref }, index): { label: string; ref: EntityRef; tier: "strong" | "mid" | "soft" } => ({
      label, ref, tier: index < 3 ? "strong" : index < 8 ? "mid" : "soft",
    })), [pointerCandidates]);

  const openEntity = useCallback(
    (ref: EntityRef, { pushHistory = true, homework }: { pushHistory?: boolean; homework?: MockHomework } = {}) => {
      if (ref.kind === "op" && !ref.meta?.directCommand) {
        const tab = reservationTabForOp(ref.id);
        if (tab) ref = {
          kind: "hub", id: tab === "sports" ? "venue" : "bookings", label: ref.label,
          meta: { reservationTab: tab, reservationRecords: ref.id.endsWith(".cancel") },
        };
        else if (ref.id === "visit.fill" || ref.id === "visit.connect") ref = {
          kind: "hub", id: "visit", label: "入校预约", meta: { visitDraft: ref.id === "visit.fill" },
        };
        else if (ref.id.startsWith("xiaoda.")) {
          const arg = Array.isArray(ref.meta?.args) ? ref.meta.args[0] : undefined;
          const method = ref.id.slice("xiaoda.".length);
          ref = { kind: "hub", id: "xiaoda", label: "清小搭", meta: {
            tab: method === "skills" || method === "skill" ? "skills" : method === "conversation" || method === "conversations" ? "history" : "ask",
            agent: method === "ask" && typeof arg === "string" ? arg : "",
            question: typeof ref.meta?.question === "string" ? ref.meta.question : "",
            conversation: method === "conversation" && typeof arg === "string" ? arg : "",
          } };
        }
      }
      if (ref.kind === "hub" && ref.id === "settings") {
        openSettings();
        return;
      }
      if (isPreviewRef(ref)) {
        if (mode !== "real") {
          setToast("离线演示模式暂不提供远程文件预览");
          return;
        }
        const target = buildPreviewTarget(ref);
        if (!target) {
          reportPilotError("file.preview", "PREVIEW_TARGET_INVALID");
          return;
        }
        setPreviewTarget(target);
        return;
      }
      const targetKey = refKey(ref);
      const freshHomework = homework && !data.homeworks.some(item => item.ref.id === ref.id) ? homework : undefined;
      const nextData = freshHomework ? { ...data, homeworks: [...data.homeworks, freshHomework] } : data;
      const m = findManifest(ref, nextData, { cloudDirs, domainStore });
      if (!m) {
        reportPilotError("app.navigate", "ENTITY_UNAVAILABLE");
        return;
      }
      if (freshHomework) setOpenedHomework(previous => ({ ...previous, [ref.id]: freshHomework }));
      if (pushHistory && entity && refKey(entity) !== targetKey) {
        setHistory(prev => [...prev.slice(-19), entity]);
      }
      setEntity(ref);
      setIfgo(null);
      setScreen("canvas");
    },
    [data, cloudDirs, domainStore, entity, mode, openSettings],
  );

  const pick = useCallback((id: string) => {
    let ref = resolveOption(data, id) ??
      histCourseRefMap.get(id) ??
      (id.startsWith("op:") ? { kind: "op", id: id.slice(3), label: labelOf(id), meta: {
        directCommand: explicitOp,
        ...(id === "op:xiaoda.ask" && xiaodaDraft !== undefined ? { question: xiaodaDraft } : {}),
      } } : null);
    if (ref?.kind === "hub" && ref.id === "venue") {
      const sport = sportSearchTerm(query);
      if (sport) ref = { ...ref, meta: { ...ref.meta, sport } };
    }
    if (ref?.kind === "hub" && ref.id === "services") {
      const service = /在学证明|在读证明|在校证明|成绩单|缓考|离校|补助|transcript|enrollment/i.exec(query)?.[0];
      if (service) ref = { ...ref, meta: { ...ref.meta, service } };
    }
    setQuery("");
    setOrbActive(false);
    if (ref) openEntity(ref);
    else reportPilotError("app.navigate", "ACTION_UNAVAILABLE");
  }, [data, explicitOp, histCourseRefMap, labelOf, openEntity, query, xiaodaDraft]);

  const openIfgo = useCallback(
    (src: EntityRef, ref: EntityRef) => {
      const options = ifgoOptions(src, ref, data, cloudDirs);
      if (options.length === 0) {
        setToast("这里还没有可去的地方");
        return;
      }
      const predicted = brain.predictTransitions(
        src,
        ref,
        options.map((o) => ({ id: o.id, label: o.label, prior: o.prior + 0.24 * ifgoDeadlinePriority(o.ref, data) })),
      );
      const previous = history.at(-1);
      const prevKey = previous ? refKey(previous) : null;
      const stepPred = new Map(brain.behavior.predictNext(refKey(src), prevKey, 10).map((s) => [s.id, s.prob]));
      const blended = predicted.map((r) => ({ id: r.id, prob: r.prob * 0.65 + (stepPred.get(r.id) ?? 0) * 0.35 }));
      const sumP = blended.reduce((s, x) => s + x.prob, 0) || 1;
      const itemsRanked = blended
        .map((r) => ({ option: options.find((o) => o.id === r.id), prob: r.prob / sumP }))
        .filter((x): x is { option: IfgoOption; prob: number } => !!x.option)
        .sort((a, b) => b.prob - a.prob);
      setDeadlineOrderAt(Date.now());
      setIfgo({ src, ref, ranked: itemsRanked });
    },
    [brain, data, cloudDirs, history],
  );

  const onEntityRef = useCallback(
    (ref: EntityRef) => {
      if (!entity) return;
      if (ref.kind === "schedule_event" && ref.meta?.event) {
        setDeadlineOrderAt(Date.now());
        setIfgo(null);
        setOrbActive(false);
        setMessagesOpen(false);
        setTimetableEvent(ref.meta.event as CampusEvent);
        return;
      }
      if (ref.kind !== "text" && ref.kind !== "ambig" && (isPreviewRef(ref) || findManifest(ref, data, { cloudDirs, domainStore }))) {
        openEntity(ref);
      } else {
        openIfgo(entity, ref);
      }
    },
    [entity, openIfgo, openEntity, data, cloudDirs, domainStore],
  );

  /* IF 智能直达候选：融合当前上下文 IFGO、马尔可夫转移与端侧大脑评分（排除当前页与已移除模块） */
  const scoredIfCandidates = useMemo(() => {
    void brainRev;
    const curKey = screen === "canvas" && entity ? refKey(entity) : null;
    const excluded = new Set(["hub:all", "hub:ops", "hub:organizations", "hub:contacts"]);
    if (curKey) excluded.add(curKey);
    const pool = new Map<string, { option: IfgoOption; score: number }>();
    const push = (ref: EntityRef, score: number, sublabel?: string) => {
      const id = refKey(ref);
      if (excluded.has(id) || ref.kind === "op" || ref.kind === "org" || score <= 0) return;
      if (!findManifest(ref, data, { cloudDirs, domainStore })) return;
      score += 0.24 * ifgoDeadlinePriority(ref, data);
      const prev = pool.get(id);
      if (!prev || score > prev.score) {
        pool.set(id, {
          option: { id, ref, label: ref.label, ...(sublabel ? { sublabel } : {}), prior: score },
          score: prev ? Math.max(prev.score, score) + Math.min(prev.score, score) * 0.25 : score,
        });
      }
    };

    const previous = history.at(-1);
    const prevKey = previous ? refKey(previous) : null;
    const stepMap = new Map<string, number>(
      curKey ? brain.behavior.predictNext(curKey, prevKey, 12).map((s) => [s.id, s.prob]) : [],
    );

    if (screen === "canvas" && entity) {
      for (const opt of ifgoOptions(entity, entity, data, cloudDirs)) {
        const step = stepMap.get(opt.id) ?? 0;
        push(opt.ref, 0.55 * opt.prior + 0.65 * step + 0.25, opt.sublabel);
      }
    }

    const rankPool = entityItems.filter((it) => !excluded.has(it.id));
    const ctx = ctxFor(screen === "canvas" ? (manifest?.stateBucket ?? "active") : "idle", entity?.kind ?? null);
    const known = new Map(allRefs(data).map(ref => [refKey(ref), ref]));
    for (const r of brain.search.rank("", rankPool, ctx)) {
      const ref = known.get(r.id);
      if (!ref) continue;
      const step = stepMap.get(r.id) ?? 0;
      const meta = rankPool.find((x) => x.id === r.id);
      push(ref, Math.max(0.05, r.score) * 0.72 + step * 0.9, meta?.sublabel);
    }

    for (const amb of ambientRanked.slice(0, 6)) {
      const ref = resolveOption(data, amb.targetId);
      if (!ref) continue;
      push(ref, 0.42 + (amb.urgentPulse ? 0.35 : 0), entityItems.find(item => item.id === amb.targetId)?.sublabel);
    }

    const top = [...pool.values()].sort((a, b) => b.score - a.score);
    if (!entity) return [];
    const optionsById = new Map(top.map(({ option }) => [option.id, option]));
    return brain.predictTransitions(entity, entity, top.map(({ option, score }) => ({ ...option, prior: score })))
      .map(({ id, prob }) => ({ option: optionsById.get(id)!, prob }));
  }, [brain, brainRev, screen, entity, data, cloudDirs, domainStore, entityItems, ctxFor, manifest, ambientRanked, history]);

  const ifCandidates = useMemo(() => prioritizeIfgoDeadlines(scoredIfCandidates, data, deadlineOrderAt),
    [scoredIfCandidates, data, deadlineOrderAt]);
  useEffect(() => {
    const update = () => setDeadlineOrderAt(Date.now());
    const timer = window.setInterval(update, 30_000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const displayOption = useCallback((option: { id: string; label: string; sublabel?: string; ref: EntityRef }) => ({
    id: option.id,
    label: displayResult(option.id, option.label),
    hint: displayHint(option.id, option.sublabel),
    path: entityBreadcrumb(data, option.ref),
    deadline: deadlineByRef.get(option.id),
  }), [data, displayResult, displayHint, deadlineByRef]);
  const ifSuggestions = useMemo<OrbItem[]>(() => ifCandidates.map(({ option }) => displayOption(option)), [ifCandidates, displayOption]);

  const pickPrediction = useCallback((id: string) => {
    const choice = ifCandidates.find(({ option }) => option.id === id)?.option;
    if (!choice || !entity) return;
    brain.recordTransition(entity, entity, choice.id, undefined, choice.label, ifgoDeadlineLearningWeight(choice.ref, data));
    persist();
    setQuery("");
    setOrbActive(false);
    openEntity(choice.ref);
  }, [ifCandidates, entity, brain, persist, openEntity, data]);

  const openMessages = useCallback(() => {
    setDeadlineOrderAt(Date.now());
    setOrbActive(false);
    setIfgo(null);
    setTimetableEvent(null);
    setMessagesOpen(true);
  }, []);

  const pickIfgo = useCallback(
    (option: { id: string; label: string; ref: EntityRef }) => {
      if (!ifgo) return;
      brain.recordTransition(ifgo.src, ifgo.ref, option.id, undefined, option.label, ifgoDeadlineLearningWeight(option.ref, data));
      persist();
      setIfgo(null);
      openEntity(option.ref);
    },
    [ifgo, brain, persist, openEntity, data],
  );

  const host: AtomHost = useMemo(
    () => ({
      onEntityRef,
      pointers: predictedPointers,
      onAction: (atomId, action, payload) => {
        if (action === "manage-exthw") {
          setServiceConnect("yuketang");
          return;
        }
        if (action === "files") {
          const n = Array.isArray(payload) ? payload.length : 0;
          setToast(`已暂存 ${n} 个文件（尚未提交）`);
          return;
        }
        if (action === "download") {
          if (mode === "real") {
            openEntity({ kind: "op", id: "learn.download", label: "learn.download" });
          } else {
            setToast("离线演示：切到真机后可调用 learn.download 下载附件");
          }
          return;
        }
        if (action === "gateway-open" || action === "gateway-start" || action === "gateway-stop") {
          if (mode !== "real") {
            setToast("离线演示：切到登录态后可控制 PilotTHU 校园网关");
            return;
          }
          if (!allowMutations) {
            setToast("已在设置中暂停写入权限");
            return;
          }
          const gwAction = action === "gateway-open" ? "open-browser" : action === "gateway-start" ? "start" : "stop";
          const tip = gwAction === "open-browser" ? "打开受控校园浏览器" : gwAction === "start" ? "启动校园网关" : "停止校园网关";
          if (!window.confirm(`确认${tip}？`)) return;
          setToast(`正在${tip}……`);
          void pilotFetch("/__pilot/real/gateway", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ action: gwAction, confirm: true }),
          })
            .then((r) => r.json() as Promise<{ ok?: boolean; message?: string }>)
            .then((r) => {
              setToast(r.ok ? `已${tip}` : null);
              setDomainStore((prev) => {
                const next = { ...prev };
                delete next["hub:gateway"];
                return next;
              });
            })
            .catch(() => setToast(null));
          return;
        }
        if (action === "filter" && currentKey) {
          setUiFilters((prev) => ({ ...prev, [`${currentKey}:${atomId}`]: typeof payload === "string" ? payload : "" }));
          return;
        }
        if (action === "pill" && currentKey && typeof payload === "string") {
          setUiPills((prev) => ({ ...prev, [`${currentKey}:${atomId}`]: payload }));
          return;
        }
        if (action === "search-domain" && entity?.kind === "hub" && mode === "real") {
          const q = activeUi.filter("filter").trim();
          if (!q) {
            setToast("请先输入搜索关键词");
            return;
          }
          const sem = activeUi.pill("sem", "current");
          setToast("正在检索……");
          void runDomainSearch(entity.id, q, sem).then((entry) => {
            setDomainStore((prev) => ({ ...prev, [`search:${entity.id}`]: entry }));
            if (entity.id === "news" && entry.status === "ready") {
              setUiPills((prev) => ({ ...prev, [`${currentKey}:tab`]: "search" }));
            }
          });
          return;
        }
        if (action === "retry-learn" && entity) {
          if (entity.id === "learn_notices" || atomId === "noticesWarning") {
            setCourseNotices(prev => Object.fromEntries(Object.entries(prev).filter(([id, state]) =>
              state !== "error" || (entity.kind === "course" && id !== entity.id),
            )));
          } else if (entity.kind === "homework") {
            setHwDetails(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== entity.id)));
            if (baseData.homeworks.some(hw => hw.ref.id === entity.id && hw.detailLoaded)) reload();
          } else {
            reload();
          }
          return;
        }
        if (action === "retry-domain" && entity) {
          const dKey = domainCacheKey(entity, activeUi.pill);
          if (dKey) {
            setDomainStore((prev) => {
              const next = { ...prev };
              delete next[dKey];
              return next;
            });
          }
        }
      },
      onMutation: (_atomId, action) => {
        if (action === "topup-card") {
          document.getElementById("pilot-card-recharge")?.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        const label = action === "submit-homework" ? "提交作业" : "该操作";
        setToast(mode === "real" ? `请在下方「${label}」面板中确认提交` : `离线演示：${label}不会写入学校系统`);
      },
    }),
    [onEntityRef, predictedPointers, mode, currentKey, entity, activeUi, allowMutations, openEntity, reload, baseData.homeworks],
  );

  const goBack = useCallback(() => {
    setIfgo(null);
    if (history.length > 0) {
      setHistory(h => h.slice(0, -1));
      openEntity(history.at(-1)!, { pushHistory: false });
    } else {
      setEntity(null);
    }
  }, [history, openEntity]);

  const goHome = useCallback(() => {
    setEntity(null);
    setOrbActive(false);
    setQuery("");
    setHistory([]);
    setIfgo(null);
  }, []);

  const enterMock = useCallback(() => {
    setReloginRequested(false);
    setWantReal(false);
    setSession(null);
    setHistory([]);
    setEntity(null);
    setScreen("canvas");
  }, []);

  const openLogin = useCallback(() => {
    setSettingsOpen(false);
    setOrbActive(false);
    setIfgo(null);
    setTimetableEvent(null);
    setMessagesOpen(false);
    setPreviewTarget(null);
    setReloginRequested(true);
    setWantReal(true);
  }, []);

  const finishGuide = useCallback(() => {
    rememberGuideCompletion();
    setGuidePaused(false);
    setGuideStep(null);
  }, []);
  const replayGuide = useCallback(() => {
    setSettingsOpen(false);
    setGuidePaused(false);
    setGuideStep("intro");
  }, []);
  const pauseGuideForLogin = useCallback(() => {
    setGuidePaused(true);
    openLogin();
  }, [openLogin]);
  const returnToGuide = useCallback(() => {
    setReloginRequested(false);
    setGuidePaused(false);
    setSettingsOpen(false);
  }, []);

  useEffect(() => {
    if (guidePaused && session?.status === "ready" && !reloginRequested) returnToGuide();
  }, [guidePaused, session?.status, reloginRequested, returnToGuide]);

  useEffect(() => {
    if (!session) return;
    if (session.status === "ready" && !reloginRequested) setScreen((s) => (s === "gate" ? "canvas" : s));
    if (!reloginRequested && (session.status === "logged-out" || session.status === "2fa")) setScreen("gate");
  }, [session, reloginRequested]);

  useEffect(() => {
    if (!wantReal) return;
    if (real.status === "ready" && !reloginRequested) setScreen("canvas");
    if (!reloginRequested && real.status === "auth" && session && session.status !== "loading" && session.status !== "ready") setScreen("gate");
  }, [wantReal, real.status, reloginRequested, session?.status]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("settings")) setSettingsOpen(true);
    document.documentElement.classList.toggle("pt-still", q.has("still"));
  }, []);

  useEffect(() => {
    if (screen !== "canvas" || !new URLSearchParams(window.location.search).has("focus")) return;
    document.querySelector<HTMLInputElement>(".pt-orb-input")?.focus();
  }, [screen]);

  useEffect(() => {
    if (didApplyUrlRef.current || !hydrated) return;
    if (wantReal && real.status !== "ready") return;
    const q = new URLSearchParams(window.location.search);
    const open = q.get("open");
    const ifgoRef = q.get("ifgo");
    didApplyUrlRef.current = true;
    if (open) {
      const ref = resolveOption(data, open);
      if (ref) {
        setScreen("canvas");
        openEntity(ref, { pushHistory: false });
      }
    } else if (ifgoRef) {
      const ref = resolveOption(data, ifgoRef);
      const src = resolveOption(data, q.get("from") ?? "homework:hw-pa3");
      if (ref && src) {
        setScreen("canvas");
        openEntity(src, { pushHistory: false });
        openIfgo(src, ref);
      }
    }
  }, [hydrated, wantReal, real.status, openEntity, openIfgo, data]);

  const exportDna = useCallback(() => {
    const blob = new Blob([brain.exportDna()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "pilot.pilotdna";
    a.click();
    URL.revokeObjectURL(a.href);
  }, [brain]);

  const importDna = useCallback(
    (text: string) => {
      try {
        brain.importDna(text);
        persist();
        setToast("已导入学习状态");
      } catch {
        reportPilotError("settings.import", "INVALID_PILOTDNA");
      }
    },
    [brain, persist],
  );

  const reset = useCallback(() => {
    brain.resetHabits();
    persist();
    setToast(ui("已重置 IFGO 学习记录"));
  }, [brain, persist]);

  const clearCache = useCallback(() => {
    domainGeneration.current++;
    setHwDetails({});
    setCourseNotices({});
    setCloudDirs({});
    setDomainStore({});
    inflightRef.current.clear();
  }, []);

  const cacheCount =
    Object.keys(hwDetails).length +
    Object.keys(courseNotices).length +
    Object.keys(cloudDirs).length +
    Object.keys(domainStore).length;

  const switchMode = useCallback(() => {
    setSettingsOpen(false);
    setHistory([]);
    setEntity(null);
    if (wantReal) {
      setWantReal(false);
      setScreen("canvas");
    } else {
      setWantReal(true);
      setScreen("gate");
    }
  }, [wantReal]);

  const openTimetableAction = (ref: EntityRef, tab?: CourseTab) => {
    if (ref.kind === "schedule_event") {
      onEntityRef(ref);
      return;
    }
    if (entity && timetableEvent) {
      brain.recordTransition(entity, entity, refKey(ref), undefined, ref.label, ifgoDeadlineLearningWeight(ref, data));
      persist();
    }
    setTimetableEvent(null);
    if (ref.kind === "course") {
      setUiPills(prev => ({ ...prev, [`${refKey(ref)}:courseTab`]: tab ?? "all" }));
    }
    openEntity(ref);
  };

  const ifgoWithFeed = ifgo ? {
    ...ifgo,
    ranked: refKey(ifgo.src) === refKey(ifgo.ref) ? ifCandidates : prioritizeIfgoDeadlines([
      ...ifgo.ranked,
      ...ifCandidates.filter(item => !ifgo.ranked.some(local => local.option.id === item.option.id)),
    ], data, deadlineOrderAt),
  } : null;
  const canvasInteractive = screen === "canvas" && !loginOpen;
  const openActionDestination = (ref: EntityRef, tab?: CourseTab, homework?: MockHomework) => {
    if (intentBusy) return;
    setOrbActive(false);
    setQuery("");
    if (tab && ref.kind === "course") {
      setUiPills(prev => ({ ...prev, [`${refKey(ref)}:courseTab`]: tab }));
    }
    if (ref.kind === "classroom" && typeof ref.meta?.date === "string") {
      const day = (new Date(`${ref.meta.date}T12:00:00Z`).getUTCDay() + 6) % 7;
      if (Number.isFinite(day)) setUiPills(prev => ({ ...prev, [`${refKey(ref)}:day`]: String(day) }));
    }
    if (ref.kind === "schedule_event" && ref.meta?.event) {
      setDeadlineOrderAt(Date.now());
      setTimetableEvent(ref.meta.event as CampusEvent);
    } else openEntity(ref, { homework });
  };
  const actionCompleted = (kind: string) => {
    const ref = kind === "seat" ? { id: "hub:bookings", title: "图书馆座位" }
      : kind === "recharge" ? { id: refKey(data.card.ref), title: "校园卡" }
      : kind === "calendar" ? { id: "hub:deadlines", title: "日历" } : { id: "hub:mail", title: "清华邮箱" };
    if (entity) {
      brain.recordTransition(entity, entity, ref.id, 1, ref.title);
      persist();
    }
    if (kind === "recharge") void reload();
    if (kind === "calendar" || kind === "mail") setDomainStore(prev => Object.fromEntries(
      Object.entries(prev).filter(([key]) => kind === "calendar" ? !key.startsWith("hub:agenda:") : key !== "hub:mail"),
    ));
  };
  const orbPresence = useFogPresence(canvasInteractive && orbActive ? { query, suggestions: ifSuggestions, results,
    plan: currentPlan?.plan, washerPlan: groundedWasherPlan, planning, handbookSearch,
    action: xiaodaEntry || thubookEntry ? null : quickAction, everyday: xiaodaEntry || thubookEntry ? null : everydayAction } : null);
  const canUseActions = mode === "real" && session?.status === "ready";
  const orbAction = orbPresence.content?.action;
  const orbEveryday = orbPresence.content?.everyday;
  const actionKey = `${session?.user ?? ""}:${orbPresence.content?.query}`;
  const renderCampusAction = (action: CampusIntent, id: string = action.kind, onBooked?: (booking: LibraryBooking) => void) => (
    <IfgoAction key={`${actionKey}:${id}`} intent={action} allowed={allowMutations} busy={intentBusy}
      connected={canUseActions} onBusy={setIntentBusy} onDone={actionCompleted} onBooked={onBooked}
      onOpen={records => {
        if (!canUseActions) { openLogin(); return; }
        openActionDestination(action.kind === "seat"
          ? { kind: "hub", id: "bookings", label: "图书馆座位", meta: { reservationRecords: records ?? false } }
          : data.card.ref);
      }} />
  );
  const renderEveryday = (intent: EverydayIntent, id: string) => (
    <IfgoEveryday key={`${actionKey}:${id}:${intent.kind === "read" && !intent.after ? refreshKey : ""}`} intent={intent} data={data}
      connected={canUseActions} model={llmEngine} allowed={allowMutations} busy={intentBusy}
      onBusy={setIntentBusy} onDone={actionCompleted} onLogin={openLogin} open={openActionDestination} />
  );
  const openThubookSource = (source: ThubookExcerpt) => openActionDestination({
    kind: "hub", id: "thubook", label: "THUBook", meta: { path: source.path, anchor: source.anchor },
  });
  const openWasher = (building?: WasherBuilding) => openActionDestination({
    kind: "hub", id: "washer", label: ui("宿舍洗衣机"), meta: building ? { washerBuilding: building } : undefined,
  });
  const lookupKnowledge = useCallback((question: string, hoursOn: string | undefined, signal: AbortSignal) =>
    lookupThubookKnowledge(question, { model: llmEngine, locale, hoursOn, signal }), [llmEngine, locale]);
  const renderKnowledge = (question: string, id: string, settleMs?: number, optional?: boolean) =>
    <IfgoKnowledge key={actionKey + ":" + id + ":" + question} question={question} model={llmEngine}
      onRead={openThubookSource} settleMs={settleMs} optional={optional} />;
  const orbPlan = orbPresence.content?.plan;
  const renderPlan = (plan: IfgoPlan, key: string) => <IfgoPlanCards key={key} plan={plan} query={orbPresence.content?.query ?? ""} data={data}
    connected={canUseActions} lookupKnowledge={lookupKnowledge} onLogin={openLogin} open={slot => openActionDestination(slot.ref ?? calendarRef(slot.date))}
    render={(card, id, onBooked) => card.kind === "action" ? renderCampusAction(card.intent, id, onBooked)
      : card.kind === "everyday" ? renderEveryday(card.intent, id)
        : card.kind === "knowledge" ? <KnowledgeCard result={card.result} onRead={openThubookSource} />
          : card.kind === "washers" ? <IfgoWashers card={card} open={openWasher} /> : null} />;
  const mainActionPanel = orbPlan ? renderPlan(orbPlan, actionKey)
    : orbPresence.content?.planning && (orbAction || orbEveryday || (orbPresence.content.query?.length ?? 0) >= 12)
      ? <p className="ifgo-action-note ifgo-action" role="status">{ui("正在准备结果…")}</p>
    : orbAction ? renderCampusAction(orbAction) : orbEveryday ? <>
    {renderEveryday(orbEveryday, "fallback")}
    {orbEveryday.kind === "read" && orbEveryday.actions?.map(action => renderCampusAction(action))}
  </> : null;
  const washerPlan = orbPresence.content?.washerPlan;
  const actionPanel = washerPlan ? <>
    {renderPlan(washerPlan, actionKey + ":washer")}
    {mainActionPanel}
  </> : mainActionPanel;
  const ifgoPresence = useFogPresence(canvasInteractive ? ifgoWithFeed : null);
  const timetablePresence = useFogPresence(canvasInteractive ? timetableEvent : null);
  const messagesPresence = useFogPresence(canvasInteractive && messagesOpen ? true : null);
  const servicePresence = useFogPresence(canvasInteractive ? serviceConnect : null);
  const previewPresence = useFogPresence(canvasInteractive ? previewTarget : null);
  const settingsPresence = useFogPresence(settingsOpen ? true : null);
  const gatePresence = useFogPresence(loginOpen && !guideVisible ? { session } : null);

  const agendaKey = entity?.kind === "hub" && ["trace", "deadlines"].includes(entity.id) ? domainCacheKey(entity) : null;
  const agendaEntry = agendaKey ? domainStore[agendaKey] : undefined;
  const agendaData = (agendaEntry?.data ?? {}) as CampusAgendaData;

  const androidAgendaEntry = domainStore[`hub:agenda:${campusWeek(campusDate(new Date(deadlineOrderAt)))}`];
  const androidSnapshot = useMemo(() => permissionPlatform === "android" ? buildHomeSnapshot({
    data,
    agenda: {
      ...(androidAgendaEntry?.data as CampusAgendaData | undefined),
      ...(examRows && { exams: examRows }),
    },
    active: mode === "real" && real.status === "ready" && !loginOpen,
    demo: !wantReal && !loginOpen,
    capsule: capsuleEnabled,
    now: deadlineOrderAt,
    suggestions: ifSuggestions,
  }) : undefined, [permissionPlatform, androidAgendaEntry, examRows, capsuleEnabled, data, deadlineOrderAt, ifSuggestions, loginOpen, mode, real.status, wantReal]);
  const openAndroidTarget = useCallback((target: AndroidTarget) => {
    setSettingsOpen(false);
    setQuery("");
    if (target === "messages") { openMessages(); return; }
    setMessagesOpen(false);
    setIfgo(null);
    setTimetableEvent(null);
    if (target === "ifgo") { setOrbActive(true); return; }
    setOrbActive(false);
    if (target.startsWith("calendar:")) { openEntity(calendarRef(target.slice("calendar:".length))); return; }
    const homework = target.startsWith("homework:") ? data.homeworks.find(item => item.ref.id === target.slice(9)) : undefined;
    const ref = target === "card" ? data.card.ref : target === "timetable" ? data.schedule.ref
      : homework?.ref ?? resolveOption(data, "hub:homeworks");
    if (ref) openEntity(ref);
  }, [data, openEntity, openMessages]);
  useAndroidSurfaces(androidSnapshot, canvasInteractive && !guideVisible, openAndroidTarget);

  return (
    <div ref={root} className="pt-root pilot-shell">
      <RealSessionHost enabled={wantReal && campusAvailable} onSession={setSession} onAuthenticated={() => {
        setDisconnected(false);
        setReloginRequested(false);
        void reload();
      }} onRestoreFailed={() => setDisconnected(true)} />

      <div className="pilot-app-content" inert={guideVisible || undefined}>
      {gatePresence.content && (
        <Gate
          session={gatePresence.content.session}
          platformInfo={platformInfo}
          note={wantReal && real.status === "loading" ? "正在读取校园数据……" : null}
          inactive={settingsOpen || guideVisible}
          leaving={gatePresence.leaving}
          onSettings={openSettings}
          onRetry={
            canRefresh && !refreshing && (disconnected || real.status === "error" || (real.status === "auth" && Boolean(session?.user)))
              ? () => { void requestRefresh(); }
              : undefined
          }
          onMock={guidePaused ? () => { enterMock(); returnToGuide(); } : enterMock}
          onBack={guidePaused ? returnToGuide : reloginRequested && session?.status === "ready" ? () => { setReloginRequested(false); setScreen("canvas"); } : undefined}
        />
      )}

      {screen === "canvas" && manifest && (
        <div className="pilot-canvas-underlay" inert={loginOpen || undefined}>
          <CanvasScreen
            manifest={manifest}
            host={host}
            backLabel={history.length > 0 ? history[history.length - 1]!.label : undefined}
            sectionNav={entity?.kind === "hub" && LEARN_SECTIONS.some(section => section.id === entity.id) ? (
              <>
              <nav className="pilot-learn-sections" aria-label="网络学堂">
                {LEARN_SECTIONS.map(section => (
                  <button key={section.id} type="button" aria-current={section.id === entity.id ? "page" : undefined}
                    onClick={() => { if (section.id !== entity.id) openEntity(section); }}>
                    {section.label}
                  </button>
                ))}
              </nav>
              {entity.id === "courses" && <LearnOverview data={data} onOpen={ref => openEntity(ref)} />}
              </>
            ) : undefined}
            customBody={
              entity?.kind === "hub" && entity.id === "trace" ? (
                <PilotTraceView
                  data={data}
                  sources={agendaData}
                  permissionPlatform={permissionPlatform}
                  date={entity.meta?.date ? agendaDate(entity.meta.date) : undefined}
                  stopId={typeof entity.meta?.stopId === "string" ? entity.meta.stopId : undefined}
                  onOpenRef={(r) => openEntity(r)}
                />
              ) : entity?.kind === "hub" && entity.id === "deadlines" ? (
                <CampusCalendar
                  data={data}
                  sources={agendaEntry?.status === "error" ? { failed: ["校园日程"] } : agendaData}
                  loading={mode === "real" && !agendaEntry}
                  date={agendaDate(entity.meta?.date)}
                  onNavigate={(r) => r.kind === "schedule_event" ? onEntityRef(r) : openEntity(r)}
                  onSelectDate={(date) => openEntity(calendarRef(date), { pushHistory: false })}
                  onRefresh={() => {
                    domainGeneration.current++;
                    setDomainStore((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith("hub:agenda:"))));
                    void reload();
                  }}
                />
              ) : entity?.kind === "hub" && entity.id === "washer" && mode === "real" ? (
                <PilotWasherView key={JSON.stringify(entity.meta?.washerBuilding ?? null)}
                  initialBuilding={entity.meta?.washerBuilding as WasherBuilding | undefined} onSummary={setWasherSummary} refreshKey={refreshKey} />
              ) : (entity?.kind === "hub" && entity.id === "cloud_repos" && mode === "real") ||
                (entity?.kind === "cloud_node" && mode === "real" && parseCloudRefId(entity.id)?.kind === "dir") ? (
                (() => {
                  const parsed = entity.kind === "cloud_node" ? parseCloudRefId(entity.id) : null;
                  return (
                    <PilotCloudView
                      initialRepoId={parsed?.repoId}
                      initialPath={parsed?.path ?? "/"}
                      refreshKey={baseData.fetchedAt ?? undefined}
                      isReal={mode === "real"}
                      onPreview={setPreviewTarget}
                      onNeedLogin={() => setServiceConnect("cloud")}
                      onToast={setToast}
                    />
                  );
                })()
              ) : ((entity?.kind === "hub" && entity.id === "gitlab") || entity?.kind === "gitlab_repo" || entity?.kind === "gitlab_tree") &&
                mode === "real" ? (
                (() => {
                  const init = parseGitLabInitial(entity);
                  return (
                    <PilotGitLabView
                      initialProjectId={init.projectId}
                      initialBranch={init.branch}
                      initialLabel={init.label}
                      refreshKey={refreshKey}
                      isReal={mode === "real"}
                      onPreview={setPreviewTarget}
                      onNeedLogin={openLogin}
                      onToast={setToast}
                    />
                  );
                })()
              ) : entity?.kind === "hub" && entity.id === "xk" && mode === "real" ? (
                <PilotXkView isReal={mode === "real"} refreshKey={refreshKey} onNeedLogin={openLogin} onToast={setToast} />
              ) : entity?.kind === "hub" && entity.id === "xiaoda" ? (
                <PilotXiaoda key={JSON.stringify([session?.user, entity.meta])}
                  connected={mode === "real" && session?.status === "ready"} allowMutations={allowMutations} refreshKey={refreshKey}
                  initialTab={entity.meta?.tab === "history" || entity.meta?.tab === "skills" ? entity.meta.tab : "ask"}
                  initialQuestion={typeof entity.meta?.question === "string" ? entity.meta.question : undefined}
                  initialAgent={typeof entity.meta?.agent === "string" ? entity.meta.agent : undefined}
                  initialConversation={typeof entity.meta?.conversation === "string" ? entity.meta.conversation : undefined}
                  onNeedLogin={openLogin} />
              ) : entity?.kind === "hub" && entity.id === "thubook" ? (
                <PilotThubook key={JSON.stringify([entity.meta?.path, entity.meta?.anchor])}
                  initialPath={typeof entity.meta?.path === "string" ? entity.meta.path : undefined}
                  initialAnchor={typeof entity.meta?.anchor === "string" ? entity.meta.anchor : undefined} />
              ) : entity?.kind === "hub" && (entity.id === "bookings" || entity.id === "venue") ? (
                <PilotReservations
                  key={`${session?.user ?? ""}:${entity.id}:${entity.meta?.reservationTab ?? ""}:${entity.meta?.reservationRecords ?? ""}:${entity.meta?.sport ?? ""}:${entity.meta?.date ?? ""}`}
                  initialTab={entity.id === "venue" ? "sports"
                    : entity.meta?.reservationTab === "rooms" || entity.meta?.reservationTab === "spaces" ? entity.meta.reservationTab : "seats"}
                  initialRecords={typeof entity.meta?.reservationRecords === "boolean" ? entity.meta.reservationRecords : entity.id === "bookings"}
                  initialSport={typeof entity.meta?.sport === "string" ? entity.meta.sport : undefined}
                  initialDate={typeof entity.meta?.date === "string" ? entity.meta.date : undefined}
                  connected={session?.status === "ready"}
                  allowMutations={allowMutations}
                  refreshKey={refreshKey}
                  onNeedLogin={openLogin}
                />
              ) : entity?.kind === "hub" && entity.id === "services" ? (
                <PilotCampusServices
                  key={`${session?.user ?? ""}:${entity.meta?.service ?? ""}`}
                  connected={session?.status === "ready"}
                  refreshKey={refreshKey}
                  initialQuery={typeof entity.meta?.service === "string" ? entity.meta.service : undefined}
                  onNeedLogin={openLogin}
                  onVisit={() => openEntity({ kind: "hub", id: "visit", label: "入校预约" })}
                />
              ) : entity?.kind === "hub" && entity.id === "visit" ? (
                <PilotVisitReservations
                  key={`${session?.user ?? ""}:${entity.meta?.visitDraft ?? ""}`}
                  connected={session?.status === "ready"}
                  refreshKey={refreshKey}
                  allowMutations={allowMutations}
                  initialDraft={entity.meta?.visitDraft === true}
                  initialDate={typeof entity.meta?.date === "string" ? entity.meta.date : undefined}
                  onNeedLogin={openLogin}
                />
              ) : entity?.kind === "hub" && entity.id === "ops" ? (
                <PilotOpsDirectory
                  operations={daemonOps}
                  onOpenOp={(op) => openEntity({ kind: "op", id: op.name, label: op.name, meta: { directCommand: true } })}
                />
              ) : entity?.kind === "op" ? (
                <PilotOpRunner
                  op={daemonOps.find((o) => o.name === entity.id) ?? null}
                  displayTitle={entity.label}
                  initialArgs={Array.isArray(entity.meta?.args) ? (entity.meta.args as unknown[]) : undefined}
                  allowMutations={allowMutations}
                  isReal={mode === "real"}
                  onToast={setToast}
                />
              ) : undefined
            }
            afterCanvas={
              entity?.kind === "card" ? (
                <div id="pilot-card-recharge">
                  <CardRechargePanel isReal={mode === "real"} cardError={data.card.errorCode} onPaid={reload} onToast={setToast} />
                </div>
              ) : entity?.kind === "hub" && entity.id === "dorm" ? (
                <DormRechargePanel
                  isReal={mode === "real"}
                  onPaid={() => {
                    setDomainStore((prev) => {
                      const next = { ...prev };
                      delete next["hub:dorm"];
                      return next;
                    });
                  }}
                  onToast={setToast}
                />
              ) : entity?.kind === "homework" ? (
                (() => {
                  const hw = data.homeworks.find((h) => h.ref.id === entity.id);
                  if (!hw) return undefined;
                  const hwId = hw.detailRef?.homeworkId ?? (hw.ref.id.includes("__") ? hw.ref.id.split("__").slice(1).join("__") : hw.ref.id);
                  return (
                    <HomeworkSubmitBox
                      key={hw.ref.id}
                      homeworkId={hwId}
                      account={session?.user ?? data.account ?? mode}
                      title={hw.ref.label}
                      initialContent={hw.submittedContent ?? ""}
                      submitted={hw.submitted}
                      submittedAttachment={hw.attachments.find(attachment => attachment.role === "submission")?.name}
                      submitTime={hw.submitTime}
                      submitAt={hw.submitAt}
                      deadlineAt={hw.deadlineAt}
                      isReal={mode === "real"}
                      onSubmitted={() => {
                        setHwDetails(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== hw.ref.id)));
                        reload();
                      }}
                      onToast={setToast}
                    />
                  );
                })()
              ) : undefined
            }
            onBack={onStartupPage ? undefined : goBack}
            onHome={history.length > 0 ? goHome : undefined}
            onSettings={openSettings}
          />
          <button type="button" className={`pilot-orb-mist pilot-fog-watermark ${orbPresence.leaving ? "is-leaving" : orbActive ? "is-active" : ""}`}
            tabIndex={-1} aria-label={ui("关闭搜索")} aria-hidden={!orbActive} hidden={!orbPresence.content} onMouseDown={e => e.preventDefault()}
            onClick={() => {
              if (intentBusy) return;
              setOrbActive(false);
              if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            }}
          />
          <div className="pilot-orb-pin" data-expanded={Boolean(orbPresence.content) || undefined}>
            <div className="pilot-orb-bar" data-search-open={orbActive}>
              <SearchOrb
                value={orbPresence.content?.query ?? query}
                onChange={value => { if (!intentBusy) setQuery(value); }}
                active={orbActive}
                leaving={orbPresence.leaving}
                onActiveChange={changeOrbActive}
                suggestions={orbPresence.content?.suggestions ?? ifSuggestions}
                results={orbPresence.content?.results ?? results}
                actionPanel={actionPanel}
                searchSummary={orbPresence.content?.handbookSearch && !orbPresence.content.planning &&
                  !orbPlan?.steps.some(step => step.tool === "knowledge" || step.tool === "washers")
                  ? renderKnowledge(orbPresence.content.query, "handbook", 180, true) : undefined}
                actionBusy={intentBusy}
                status={orbActive ? modelStatus ?? (planning || llmState.pending && llmState.query === query.trim() ? ui("模型搜索中") : undefined) : undefined}
                voice={voiceControl}
                onPick={query.trim() ? pick : pickPrediction}
              />
              <div className="pilot-message-slot" inert={orbActive} aria-hidden={orbActive || undefined}>
                <MessagesButton open={messagesOpen} urgentCount={appBadgeCount} onClick={openMessages} />
              </div>
            </div>
          </div>
        </div>
      )}

      {timetablePresence.content && <TimetableIfgo event={timetablePresence.content} data={data} deadlines={deadlineByRef} exams={campusExams}
        leaving={timetablePresence.leaving} onNavigate={openTimetableAction} onClose={() => setTimetableEvent(null)} />}
      {ifgoPresence.content && <IfgoOverlay ifgo={ifgoPresence.content} displayOption={displayOption} leaving={ifgoPresence.leaving} status={modelStatus}
        onPick={pickIfgo} onClose={() => setIfgo(null)} />}
      {messagesPresence.content && <CampusMessages data={data} deadlines={deadlineByRef} exams={campusExams} news={newsEntry}
        examsLoading={canLoadMessages && !examEntry && !examRows} newsLoading={canLoadMessages && !newsEntry} leaving={messagesPresence.leaving}
        onOpen={ref => { setMessagesOpen(false); if (ref.kind === "schedule_event") onEntityRef(ref); else openEntity(ref); }}
        onClose={() => setMessagesOpen(false)} />}
      {servicePresence.content && (
        <IfgoFog label={ui(servicePresence.content === "cloud" ? "连接清华云盘" : "连接荷塘雨课堂")}
          leaving={servicePresence.leaving} onClose={() => setServiceConnect(null)}>
          <div className="ifgo-action">
            <h2>{ui(servicePresence.content === "cloud" ? "连接清华云盘" : "连接荷塘雨课堂")}</h2>
            <ThirdPartyAuthPanel key={servicePresence.content} mode={mode} onlyPanel={servicePresence.content}
              refreshKey={refreshKey} onFeedback={message => setToast(ui(message))}
              onChanged={() => { setServiceConnect(null); void reload(); }} />
          </div>
        </IfgoFog>
      )}
      {previewPresence.content && <FilePreviewView {...previewPresence.content} leaving={previewPresence.leaving} onClose={() => setPreviewTarget(null)} />}

      {settingsPresence.content && (
        <SettingsDrawer
          leaving={settingsPresence.leaving}
          platformInfo={platformInfo}
          user={mode === "real" ? session?.user ?? data.account ?? (real.status === "ready" ? real.account : null) : "离线演示"}
          accountNote={
            !campusAvailable
              ? `移动端原生模式 (${platformInfo.os}), 校园协议适配器待接入`
              : mode === "real"
                ? "PilotTHU 独立会话"
                : null
          }
          hasCredentials={session?.hasCredentials !== false && data.hasCredentials !== false}
          dataDir={session?.dataDir ?? null}
          mode={mode}
          refreshKey={refreshKey}
          theme={theme}
          onTheme={setTheme}
          startupPage={startupPage}
          onStartupPage={changeStartupPage}
          cacheCount={cacheCount}
          voiceEnabled={searchVoice.enabled}
          voiceSupported={searchVoice.supported}
          capsuleEnabled={capsuleEnabled}
          onCapsuleChange={changeCapsule}
          learningSync={learningSync}
          commands={daemonOps}
          refreshCommandTrace={refreshCommandTrace}
          onOpenCommand={name => openEntity({ kind: "op", id: name, label: name, meta: { directCommand: true } })}
          onVoiceEnabled={searchVoice.changeEnabled}
          onClearCache={clearCache}
          onReload={canRefresh ? () => { void requestRefresh(); } : undefined}
          onRelogin={wantReal ? openLogin : undefined}
          onSwitchMode={switchMode}
          onOpenHub={(id, label) => openEntity({ kind: "hub", id, label })}
          onOpenGuide={replayGuide}
          onReset={reset}
          onExport={exportDna}
          onImport={importDna}
          onLogout={
            session
              ? () => {
                  void session.logout();
                  setSettingsOpen(false);
                }
              : mode === "real"
                ? () => {
                    if (!window.confirm("确认退出当前 PilotTHU 账号登录？")) return;
                    void pilotFetch("/__pilot/real/auth", {
                      method: "POST",
                      headers: { "Content-Type": "application/json", Accept: "application/json" },
                      body: JSON.stringify({ action: "logout", confirm: true }),
                    }).finally(() => {
                      setSettingsOpen(false);
                      reload();
                    });
                  }
                : undefined
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {(pullDistance > 0 || refreshing) && <div
        className="pilot-pull-refresh"
        role="status"
        style={{ transform: `translate(-50%, ${pullDistance * 0.4}px)` }}
      >
        <span aria-hidden="true">{refreshing ? "↻" : pullDistance >= REFRESH_PULL_DISTANCE ? "↑" : "↓"}</span>
        {ui(refreshing ? "正在刷新…" : pullDistance >= REFRESH_PULL_DISTANCE ? "松开刷新" : "下拉刷新")}
      </div>}
      {canRefresh && disconnected && !refreshing && session?.status !== "2fa" && session?.status !== "logged-out" && <div className="pilot-connection-alert" role="alert">
        <span>{ui("校园连接中断，请下拉刷新")}</span>
        <button type="button" onClick={() => { void requestRefresh(); }} disabled={refreshing}>{ui("刷新")}</button>
      </div>}
      {toast && <div className="pilot-toast" role="status">{ui(toast)}
        {(toast === "麦克风权限未开启" || toast === "语音识别权限未开启") && canOpenDevicePermissionSettings(permissionPlatform) &&
          <button type="button" className="pilot-tool" onClick={() => {
            void openDevicePermissionSettings(permissionPlatform, toast === "麦克风权限未开启" ? "microphone" : "speech")
              .catch(error => reportPilotError("voice.settings", error));
          }}>{ui("打开系统权限")}</button>}
      </div>}
      </div>
      {guidePresence.content && <PilotGuide
        step={guidePresence.content}
        leaving={guidePresence.leaving}
        startupPage={startupPage}
        onStartupPage={changeStartupPage}
        onStep={setGuideStep}
        onFinish={finishGuide}
        signedIn={wantReal && session?.status === "ready"}
        canSignIn={campusAvailable}
        onSignIn={pauseGuideForLogin}
        onConnectionChanged={() => { void reload(); }}
        learningSync={learningSync}
      />}
    </div>
  );
}
