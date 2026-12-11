import {
  clearOutstandingLogin, createAuthFlow, HttpClient, InfoClient, InfoHelper, LearnClient,
  makeFingerprint, probeUniversityIdentity, roam, setPlatformFetch, uFetch, webvpnWrap,
  type CampusRow, type TwoFactorMethod,
} from "../packages/pilot-sdk/mobile.mjs";
import {
  androidCampusCredentials, clearNativeCampusSession, pilotNativeFetch, seedNativeCampusCookie,
  type NativeFetchRequest, type NativeFetchResponse,
} from "./runtimeBridge.ts";

interface SavedAccount {
  username: string;
  fingerprint: string;
  trustedDevice: string;
  password?: string;
}
interface MobileCampusPort {
  fetch(request: NativeFetchRequest): Promise<NativeFetchResponse>;
  clear(): Promise<void>;
  seed(url: string, pair: string, path: string, generation?: number): Promise<void>;
  vault(action: "read" | "write" | "clear", value?: string): Promise<string | null>;
}

const nativePort: MobileCampusPort = {
  fetch: pilotNativeFetch, clear: clearNativeCampusSession,
  seed: seedNativeCampusCookie, vault: androidCampusCredentials,
};
const LEARN_ROAM_ID = "bb5df85216504820be7bba2b0ae1535b/0";
const error = (code: string) => Object.assign(new Error(code), { code });
const methodNames = { mobile: "短信验证码", wechat: "微信验证码", totp: "动态口令" } as const;

function requestUrl(input: string): string {
  const url = new URL(input);
  if (url.protocol === "http:" && url.hostname.endsWith(".tsinghua.edu.cn") && !url.username && !url.password) {
    return webvpnWrap(url.href);
  }
  return url.href;
}

function decodeResponse(reply: NativeFetchResponse): string | Uint8Array<ArrayBuffer> {
  if (!reply.bodyBase64) return reply.body;
  const bytes = Uint8Array.from(atob(reply.bodyBase64), c => c.charCodeAt(0));
  const type = reply.headers["content-type"] ?? "";
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1];
  if (charset || /^(?:text\/|application\/(?:json|javascript|xml))/i.test(type)) {
    try { return new TextDecoder(charset ?? "utf-8").decode(bytes); } catch { /* Preserve unrecognized bytes. */ }
  }
  return bytes;
}

function result(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function failureCode(reason: unknown, fallback = "CAMPUS_REQUEST_FAILED"): string {
  const code = (reason as { code?: unknown })?.code ?? reason;
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(code)) return code;
  if (reason instanceof Error && /密码.*错误|用户名.*错误|账号.*错误|invalid (?:password|credentials)/i.test(reason.message)) {
    return "AUTH_INVALID_CREDENTIALS";
  }
  if (reason instanceof Error && /验证码.*(?:错误|无效|过期)|invalid.*code/i.test(reason.message)) {
    return "AUTH_INVALID_CODE";
  }
  return fallback;
}

function dateOffset(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

export function createMobileCampus(port: MobileCampusPort = nativePort) {
  const fetchCampus = async (url: string, init?: RequestInit) => {
    const revision = epoch;
    init?.signal?.throwIfAborted();
    // The SDK serializes campus forms before sending them through this adapter.
    if (init?.body != null && typeof init.body !== "string" && !(init.body instanceof URLSearchParams)) {
      throw error("MOBILE_REQUEST_BODY_UNSUPPORTED");
    }
    const requestHeaders = new Headers(init?.headers);
    if (init?.body instanceof URLSearchParams && !requestHeaders.has("content-type")) {
      requestHeaders.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    const reply = await port.fetch({
      url: requestUrl(url), method: init?.method,
      headers: Object.fromEntries(requestHeaders),
      ...(init?.body != null ? { body: String(init.body) } : {}),
      followRedirects: init?.redirect !== "manual", timeoutMs: 9000,
    });
    init?.signal?.throwIfAborted();
    check(revision);
    const headers = new Headers(reply.headers);
    headers.set("x-onethu-final-url", reply.url);
    if (reply.sessionGeneration !== undefined) headers.set("x-onethu-cookie-epoch", String(reply.sessionGeneration));
    const body = [204, 205, 304].includes(reply.status) ? null : decodeResponse(reply);
    const response = new Response(body, { status: reply.status, headers });
    return Object.assign(response, { assertNativeSession: async () => check(revision) });
  };

  const http = new HttpClient({ fetch: fetchCampus, webVPN: true });
  http.webVPNEncoder = webvpnWrap;
  http.nativeSeedHook = (url, pair, path, generation) => port.seed(url, pair, path, generation);
  const info = new InfoClient(http);
  const learn = new LearnClient(http);
  const helper = new InfoHelper();
  helper.MOCK = "__PILOT_NO_MOCK__";
  helper.clearCookieHandler = async () => undefined;
  setPlatformFetch(async (url, request) => {
    const reply = await port.fetch({ ...request, url: requestUrl(http.resolveUrl(url)) });
    const body = decodeResponse(reply);
    return {
      status: reply.status, headers: Object.entries(reply.headers), finalUrl: reply.url,
      text: typeof body === "string" ? body : reply.bodyBase64 ?? "",
    };
  });

  let saved: SavedAccount | undefined;
  let account = "";
  let fingerprint = "";
  let password = "";
  let remember = false;
  let authenticated = false;
  let epoch = 0;
  let authFlight: Promise<Response> | undefined;
  let learnFlight: Promise<void> | undefined;
  let snapshotFlight: Promise<unknown> | undefined;
  let restoreFlight: Promise<unknown> | undefined;
  const loadAccount = port.vault("read").then(value => {
    if (!value) return;
    const local = JSON.parse(value) as Partial<SavedAccount>;
    if (typeof local.username !== "string" || !/^\d{1,32}$/.test(local.username)) return;
    saved = {
      username: local.username,
      fingerprint: typeof local.fingerprint === "string" ? local.fingerprint : "",
      trustedDevice: typeof local.trustedDevice === "string" ? local.trustedDevice : "",
      ...(typeof local.password === "string" ? { password: local.password } : {}),
    };
    account = saved.username;
    fingerprint = saved.fingerprint;
    helper.userId = account;
    helper.fingerprint = fingerprint;
    helper.fingerGenPrint = saved.trustedDevice;
    helper.password = saved.password ?? "";
  }).catch(() => undefined);

  const invalidate = () => {
    epoch++;
    authenticated = false;
    learnFlight = undefined;
    snapshotFlight = undefined;
    learn.applyCsrf("");
    info.resetStaticSessionCaches();
    http.jar.clear();
  };
  const scrub = () => { password = ""; helper.password = ""; };
  const check = (revision: number) => { if (revision !== epoch) throw error("AUTH_SESSION_CHANGED"); };
  info.setIdCredentials(() => ({
    username: account, password: authenticated ? password : "", fingerprint,
    finger3: helper.fingerGenPrint || undefined,
  }));
  learn.reloginHook = async () => {
    if (!authenticated || flow.status().pending) return false;
    const revision = epoch;
    await roam(helper, "id", LEARN_ROAM_ID);
    check(revision);
    return true;
  };

  const flow = createAuthFlow({
    helper, trustDeviceName: () => "PilotTHU Android",
    async prepare(username, nextPassword) {
      invalidate();
      await port.clear();
      if (saved && saved.username !== username) {
        saved = undefined;
        await port.vault("clear");
      }
      account = username;
      password = nextPassword;
      fingerprint ||= makeFingerprint();
      helper.fingerprint = fingerprint;
      helper.fingerGenPrint = saved?.username === account ? saved.trustedDevice : "";
    },
    async ready() {
      const revision = epoch;
      const next = {
        username: account, fingerprint, trustedDevice: helper.fingerGenPrint || "",
        ...(remember ? { password } : {}),
      };
      await port.vault("write", JSON.stringify(next));
      check(revision);
      saved = next;
      authenticated = true;
    },
    failed() { authenticated = false; scrub(); },
    cancel() { clearOutstandingLogin(); invalidate(); scrub(); },
    async resend(type) {
      const body = JSON.parse(await uFetch("https://id.tsinghua.edu.cn/b/doubleAuth/login", { action: "SEND_CODE", type }));
      if (body.result !== "success") throw error("AUTH_2FA_SEND_FAILED");
    },
  });

  const session = () => {
    const twoFactor = flow.status();
    return {
      authenticated, epoch, account: account ? `***${account.slice(-4)}` : null,
      state: authenticated ? "ready" : twoFactor.pending && twoFactor.methods.length ? "2fa" : "idle",
      twoFactor: twoFactor.pending
        ? { ...twoFactor, methods: twoFactor.methods.map(method => ({ ...method, name: methodNames[method.type] })) }
        : null,
    };
  };
  const status = () => ({ session: session(), hasCredentials: Boolean(password || saved?.password) });
  async function restore(verify: boolean) {
    if ((!verify && authenticated) || !account || flow.status().pending) return;
    if (restoreFlight) return restoreFlight;
    const revision = epoch;
    const promise = (async () => {
      const identity = await probeUniversityIdentity(fetchCampus, http.jar, () => check(revision));
      check(revision);
      if (identity && identity !== account) {
        invalidate();
        saved = undefined;
        account = "";
        scrub();
        await port.clear();
        await port.vault("clear");
        throw error("AUTH_SESSION_CONFLICT");
      }
      if (identity) {
        authenticated = true;
        password = saved?.password ?? "";
        helper.password = password;
        return;
      }
      invalidate();
      const remembered = saved?.username === account ? saved.password : undefined;
      if (remembered) {
        remember = true;
        await flow.login({ username: account, password: remembered, trustDevice: Boolean(saved?.trustedDevice) });
      }
    })();
    restoreFlight = promise;
    try { await promise; } finally { if (restoreFlight === promise) restoreFlight = undefined; }
  }

  async function authenticate(body: Record<string, unknown>) {
    const action = String(body.action ?? "");
    if (authFlight) return result({ ok: false, code: "AUTH_LOGIN_IN_PROGRESS", ...status() }, 409);
    const task = (async () => {
      try {
        const type = String(body.type ?? "") as TwoFactorMethod;
        switch (action) {
          case "restore": await restore(body.verify === true); break;
          case "login":
            remember = body.rememberCredentials === true;
            await flow.login({ username: String(body.username ?? "").trim(), password: String(body.password ?? ""), trustDevice: body.trustDevice === true });
            break;
          case "choose": await flow.chooseMethod(type); break;
          case "send": await flow.sendCode(type); break;
          case "verify":
            remember = body.rememberCredentials === true;
            await flow.verify(type, String(body.code ?? ""), body.trustDevice === true);
            break;
          case "cancel": flow.cancel(); await port.clear(); break;
          case "logout":
            if (body.confirm !== true) throw error("CONFIRMATION_REQUIRED");
            flow.cancel();
            account = "";
            helper.userId = "";
            helper.fingerGenPrint = "";
            saved = undefined;
            await Promise.all([port.clear(), port.vault("clear")]);
            break;
          default: throw error("AUTH_BAD_ACTION");
        }
        return result({ ok: true, ...status() });
      } catch (reason) {
        return result({ ok: false, code: failureCode(reason, "AUTH_REQUEST_FAILED"), ...status() }, 400);
      }
    })();
    authFlight = task;
    try { return await task; } finally { if (authFlight === task) authFlight = undefined; }
  }

  async function ensureLearn() {
    if (learn.csrfToken) return;
    if (!learnFlight) {
      const revision = epoch;
      const promise = (async () => {
        if (!await learn.resume()) throw error("LEARN_SESSION_UNAVAILABLE");
        check(revision);
      })();
      learnFlight = promise;
      void promise.catch(() => { if (learnFlight === promise) learnFlight = undefined; });
    }
    await learnFlight;
  }
  async function campusCall(method: string, args: unknown[]) {
    if (!authenticated) throw error("SESSION_NOT_READY");
    const revision = epoch;
    const first = String(args[0] ?? "");
    const second = String(args[1] ?? "");
    if (method.startsWith("learn.")) await ensureLearn();
    check(revision);
    const operations: Record<string, () => Promise<unknown>> = {
      "user.info": () => info.getUserInfo(),
      "info.schedule": () => info.getSchedule(first, second),
      "info.exams": () => info.getExams(),
      "info.deadlines": () => info.getDeadlines(),
      "info.news": () => info.getNews(Number(first) || 1),
      "info.newsDetail": () => info.getNewsDetail(first),
      "info.classroomList": () => info.getClassroomList(),
      "info.classroomState": () => info.getClassroomState(first, Number(second)),
      "info.report": () => info.getReport(),
      "card.info": () => info.getCardInfo(),
      "card.transactions": () => info.getCardTransactions(first, second),
      "learn.currentSemester": () => learn.getCurrentSemester(),
      "learn.semesters": () => learn.getSemesterIdList(),
      "learn.courses": async () => learn.getCourseList(first || (await learn.getCurrentSemester()).id),
      "learn.homework": () => learn.getAllHomework([first]),
      "learn.files": () => learn.getFileList(first),
      "learn.notifications": () => learn.getNotificationList(first),
      "learn.notificationDetail": () => learn.getNotificationPageDetail(first, second),
      "learn.homeworkDetail": () => learn.getHomeworkReadDetail(first, second),
      "learn.groups": () => learn.getCourseGroups(first),
      "learn.bbsBoards": () => learn.getBbsBoards(first),
    };
    if (!Object.hasOwn(operations, method)) throw error("MOBILE_OPERATION_UNAVAILABLE");
    const value = await operations[method]!();
    check(revision);
    return value;
  }

  function snapshot() {
    if (snapshotFlight) return snapshotFlight;
    if (!authenticated) return Promise.resolve({ ok: false, code: "SESSION_NOT_READY", session: session() });
    const revision = epoch;
    const errors: Record<string, string> = {};
    const read = async <T>(area: string, operation: () => Promise<T>, fallback: T) => {
      try { return await operation(); } catch (e) { errors[area] = failureCode(e); return fallback; }
    };
    const task = (async () => {
      const overview = Promise.all([
        read("user", () => info.getUserInfo(), null),
        read("schedule", () => info.getSchedule(dateOffset(-7), dateOffset(14)), []),
        read("card", () => info.getCardInfo(), null),
      ]);
      const semester = await read("semester", async () => { await ensureLearn(); return learn.getCurrentSemester(); }, null);
      const courses = semester ? await read("courses", () => learn.getCourseList(semester.id), []) : [];
      if (!semester) errors.courses = errors.semester ?? "LEARN_SESSION_UNAVAILABLE";
      const homework: Record<string, CampusRow[]> = {};
      const files: Record<string, CampusRow[]> = {};
      for (let i = 0; i < courses.length; i += 4) {
        check(revision);
        await Promise.all(courses.slice(i, i + 4).map(async ({ id }) => {
          [homework[id], files[id]] = await Promise.all([
            read(`homework:${id}`, () => learn.getAllHomework([id]), []),
            read(`files:${id}`, () => learn.getFileList(id), []),
          ]);
        }));
      }
      const [user, schedule, card] = await overview;
      check(revision);
      return { ok: true, ...status(), user, schedule, card, semester, courses, homework, files, errors, fetchedAt: Date.now() };
    })();
    snapshotFlight = task;
    void task.finally(() => { if (snapshotFlight === task) snapshotFlight = undefined; }).catch(() => undefined);
    return task;
  }

  return async function handle(input: string, init?: RequestInit): Promise<Response> {
    await loadAccount;
    init?.signal?.throwIfAborted();
    const path = input.split("?")[0];
    try {
      switch (path) {
        case "/__pilot/real/status": return result({ ok: true, ...status() });
        case "/__pilot/real/auth": return authenticate(JSON.parse(String(init?.body ?? "{}")));
        case "/__pilot/real/snapshot": return result(await snapshot());
        case "/__pilot/real/call": {
          const body = JSON.parse(String(init?.body ?? "{}"));
          const value = await campusCall(String(body.method ?? ""), Array.isArray(body.args) ? body.args : []);
          return result({ ok: true, value });
        }
        default: return result({ ok: false, code: "MOBILE_OPERATION_UNAVAILABLE" }, 404);
      }
    } catch (reason) {
      const code = failureCode(reason);
      return result({ ok: false, code, ...(code === "MOBILE_OPERATION_UNAVAILABLE" ? { message: "此功能暂未接入 Android" } : {}) }, 400);
    }
  };
}

let nativeCampus: ReturnType<typeof createMobileCampus> | undefined;
export function mobileCampusFetch(input: string, init?: RequestInit): Promise<Response> {
  nativeCampus ??= createMobileCampus();
  return nativeCampus(input, init);
}
