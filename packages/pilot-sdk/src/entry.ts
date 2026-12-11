/**
 * PilotTHU SDK (@pilotthu/sdk) — based on OneTHU SDK (@onethu/sdk, @onethu/core, @onethu/info-lib, @onethu/gateway).
 * Wraps the full battle-tested Tsinghua campus runtime with:
 * - Automatic Learn login-timeout classification and WebVPN/CAS roaming
 * - Silent post-login and on-demand sub-service roaming (learn, card, gitlab, cloud Seafile, visit, venue, xiaoda)
 * - In-memory remembered credential hydration hooks (persisted externally by the host's encrypted vault)
 * - Authenticated homework submission (text + binary file attachment)
 * - Full undergraduate course selection (zhjwxk) read + queue + confirmed write helpers
 * - Authenticated binary download URL resolvers for Learn, Seafile cloud, and GitLab
 */
import { createHash } from "node:crypto";
import {
  getXkCatalog,
  getXkSelectedFull,
  getXkPlan,
  getQueueStatus,
  resolveZhjwxkSemester,
  getXkCourseDetail,
  searchXkCourses,
  getXkQueueData,
  fetchXkVolunteerByDept,
  fetchXkVolunteerForCourses,
  deptCodeOf,
  matchVolRow,
  getXkLevelTypes,
  submitXkCourse,
  dropXkCourse,
  changeXkVolunteer,
  VisitClient,
  visitTokenExpiresAt,
  webvpnWrap,
  dsaLogin,
  tuojLogin,
  tuojRoam,
  tycheLogin,
  TUOJ_CLASSIC_BASE,
  yuketangBuildCookie,
  yuketangQrStart,
  yuketangQrPoll,
  type ZhjwxkSession,
  type XkFlag,
} from "@onethu/core";
import { roam } from "@onethu/info-lib";
import { createOneThu, createNodeSession, VERSION } from "@onethu/sdk-src";
export { sanitizeLearningContribution } from "../../pilot-brain/src/learningSync.ts";

export { createOneThu, createNodeSession, VERSION, roam, webvpnWrap };
export const PILOT_SDK_NAME = "PilotTHU SDK";
export const PILOT_SDK_ATTRIBUTION = "PilotTHU SDK (based on OneTHU SDK)";
export { yuketangQrStart, yuketangQrPoll };

const CLOUD_BASE = "https://cloud.tsinghua.edu.cn";
const CLOUD_PROFILE = `${CLOUD_BASE}/profile/`;
const LEARNING_LIBRARY = "PilotTHU 学习同步";
const CHECKSINGLE_RE = /checkSingle/;
const CAS_LOGIN_RE = /id=["']sm2publicKey["']|name=["']sm2publicKey["']|name=["']i_pass["']/;
const TWO_FACTOR_RE = /二次认证|双因素|二次验证|双因子|twoFactorAuthView|FIND_APPROACHES/;

function accountStoreKey(username: string, name: string): string {
  return `${name}-${createHash("sha256").update(username).digest("hex").slice(0, 24)}`;
}

function extractSeafileToken(htmlOrJson: string): string | null {
  const m =
    /["']?apiToken["']?\s*[:=]\s*["']([0-9a-f]{40})["']/i.exec(htmlOrJson) ??
    /["']?api_token["']?\s*[:=]\s*["']([0-9a-f]{40})["']/i.exec(htmlOrJson) ??
    /["']?token["']?\s*[:=]\s*["']([0-9a-f]{40})["']/i.exec(htmlOrJson);
  if (m?.[1]) return m[1];
  const ctx = /(?:value|id|class)\s*=\s*["'][^"']*token[^"']*["'][^>]*value\s*=\s*["']([0-9a-f]{40})["']/i.exec(htmlOrJson);
  if (ctx?.[1]) return ctx[1];
  const bare = /^\s*"?([0-9a-f]{40})"?\s*$/i.exec(htmlOrJson);
  return bare?.[1] ?? null;
}

function extractDjangoCsrf(html: string): string {
  const m = /csrfToken\s*:\s*['"]([^'"]+)['"]/.exec(html);
  return m?.[1] ?? "";
}

function safeRepoId(id: string): string {
  const s = String(id ?? "").trim();
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(s)) throw Object.assign(new Error("CLOUD_REPO_INVALID"), { code: "CLOUD_REPO_INVALID" });
  return s;
}

function safeCloudPath(p: string): string {
  const s = String(p ?? "/");
  if (/[\x00-\x1f]/.test(s) || s.split("/").includes("..")) {
    throw Object.assign(new Error("CLOUD_PATH_INVALID"), { code: "CLOUD_PATH_INVALID" });
  }
  return s.startsWith("/") ? s : `/${s}`;
}

export interface WarmupStatus {
  hasCredentials: boolean;
  services: Record<string, "ok" | "pending" | "need-login" | "need-2fa" | "error">;
}

export async function createPilotRuntime(options: { dataDir: string }) {
  const base = (await createOneThu({ dataDir: options.dataDir })) as any;
  const rt = base.coreRuntime;
  const store = base.coreStore;

  const serviceStatus: WarmupStatus["services"] = {};
  let cloudConnectInflight: Promise<{ ok: boolean; account?: string | null; code?: string; message?: string }> | null = null;
  let visitConnectInflight: Promise<{ ok: boolean; code?: string }> | null = null;
  let gitlabConnectInflight: Promise<boolean> | null = null;
  let gitlabEpoch = -1;
  let cardEpoch = -1;
  let warmupInflight: Promise<WarmupStatus> | null = null;

  // Bind credentialProvider onto LearnClient so silentRelogin can also recover after timeout when trusted finger3 is present.
  rt.learn.credentialProvider = () => {
    const cred = rt.session.getIdCredentials();
    if (!cred?.username || !cred?.password) return null;
    return {
      username: cred.username,
      password: cred.password,
      fingerprint: rt.session.fingerprint,
      finger3: rt.session.finger3,
    };
  };

  function hasCredentials(): boolean {
    const cred = rt.session.getIdCredentials();
    return Boolean(cred?.username && cred?.password);
  }

  function injectCredentials(username: string, password: string): void {
    if (!username || !password) return;
    rt.session.injectCredentials(username, password);
    rt.helper.userId = username;
    rt.helper.password = password;
    rt.helper.fingerprint = rt.session.fingerprint;
    rt.helper.fingerGenPrint = rt.session.finger3 ?? "";
  }

  function clearCredentials(): void {
    const user = rt.session.username || "";
    rt.session.injectCredentials(user, "");
    rt.helper.password = "";
    gitlabEpoch = -1;
    cardEpoch = -1;
    for (const k of Object.keys(serviceStatus)) delete serviceStatus[k];
  }

  function makeXkSession(): ZhjwxkSession {
    const cred = rt.session.getIdCredentials();
    return {
      http: rt.http,
      username: rt.session.username,
      password: cred?.password ?? "",
      fingerprint: rt.session.fingerprint,
      finger3: rt.session.finger3,
      isoFetch: rt.fetch,
    };
  }

  let englishXk: { session: ZhjwxkSession; epoch: number; hasPassword: boolean } | undefined;
  function englishXkSession(): ZhjwxkSession {
    const epoch = rt.epoch();
    const session = makeXkSession();
    const hasPassword = Boolean(session.password);
    if (!englishXk || englishXk.epoch !== epoch || englishXk.hasPassword !== hasPassword) {
      englishXk = { session: { ...session, catalogLanguage: "en-US" }, epoch, hasPassword };
    }
    return englishXk.session;
  }

  async function readCloudConfig(): Promise<{ token: string; email: string } | null> {
    const user = rt.session.username;
    if (!user) return null;
    return store.read(accountStoreKey(user, "cloud"), null);
  }

  async function saveCloudConfig(cfg: { token: string; email: string } | null): Promise<void> {
    const user = rt.session.username;
    if (!user) return;
    await store.write(accountStoreKey(user, "cloud"), cfg);
  }

  async function ensureLearn(force = false): Promise<boolean> {
    if (rt.status().state !== "ready") return false;
    if (!force && rt.learn.csrfToken) {
      serviceStatus.learn = "ok";
      return true;
    }
    try {
      if (force) await rt.learn.resume();
      else await rt.ensureLearnReady();
      if (rt.learn.csrfToken) {
        serviceStatus.learn = "ok";
        await rt.persist().catch(() => undefined);
        return true;
      }
    } catch {
      /* try explicit roam below */
    }
    if (hasCredentials()) {
      try {
        await roam(rt.helper, "id", "bb5df85216504820be7bba2b0ae1535b/0");
        const ok = await rt.learn.resume();
        if (ok && rt.learn.csrfToken) {
          serviceStatus.learn = "ok";
          await rt.persist().catch(() => undefined);
          return true;
        }
        // Fallback: scrape _csrf directly from the WebVPN student course page after roaming.
        const html = await rt.http.text("https://learn.tsinghua.edu.cn/f/wlxt/index/course/student/");
        const m = /name=["']_csrf["'][^>]*value=["']([^"']+)["']|_csrf=([0-9a-f-]{20,})/i.exec(html);
        if (m?.[1] || m?.[2]) {
          rt.learn.applyCsrf(m[1] || m[2]);
          serviceStatus.learn = "ok";
          await rt.persist().catch(() => undefined);
          return true;
        }
      } catch {
        /* report below */
      }
      serviceStatus.learn = "error";
      return false;
    }
    serviceStatus.learn = "need-login";
    return false;
  }

  async function ensureCard(): Promise<boolean> {
    if (rt.status().state !== "ready") return false;
    const ep = rt.epoch();
    if (cardEpoch === ep) return true;
    try {
      await rt.info.getCardInfo();
      cardEpoch = ep;
      serviceStatus.card = "ok";
      await rt.persist().catch(() => undefined);
      return true;
    } catch {
      serviceStatus.card = hasCredentials() ? "error" : "need-login";
      return false;
    }
  }

  async function ensureGitlab(force = false): Promise<boolean> {
    if (rt.status().state !== "ready") return false;
    const ep = rt.epoch();
    if (!force && gitlabEpoch === ep) return true;
    if (gitlabConnectInflight) return gitlabConnectInflight;
    gitlabConnectInflight = (async () => {
      try {
        await roam(rt.helper, "gitlab", "");
        gitlabEpoch = ep;
        serviceStatus.gitlab = "ok";
        await rt.persist().catch(() => undefined);
        return true;
      } catch {
        serviceStatus.gitlab = hasCredentials() ? "error" : "need-login";
        return false;
      }
    })().finally(() => {
      gitlabConnectInflight = null;
    });
    return gitlabConnectInflight;
  }

  async function autoConnectCloud(interactive = false): Promise<{ ok: boolean; account?: string | null; code?: string; message?: string }> {
    if (rt.status().state !== "ready") {
      return { ok: false, code: "SCHOOL_SESSION_REQUIRED", message: "请先登录清华统一身份认证" };
    }
    const existing = await readCloudConfig();
    // A saved connection allows silent renewal. First-time setup needs an explicit connection action.
    if (!existing?.token && !interactive) return { ok: false, code: "CLOUD_NOT_CONFIGURED" };
    if (existing?.token) {
      try {
        const res = await rt.fetch(`${CLOUD_BASE}/api2/account/info/`, {
          redirect: "error",
          headers: { Authorization: `Bearer ${existing.token}` },
        });
        if (res.ok) {
          const info = (await res.json()) as { email?: string };
          serviceStatus.cloud = "ok";
          return { ok: true, account: info.email ?? existing.email ?? null };
        }
        if (res.status !== 401 && res.status !== 403) {
          return { ok: true, account: existing.email ?? null };
        }
      } catch {
        return { ok: true, account: existing.email ?? null };
      }
    }
    if (cloudConnectInflight) return cloudConnectInflight;
    cloudConnectInflight = (async () => {
      const epoch = rt.epoch();
      let confirmed = false;
      let renewed = false;
      try {
        for (let step = 0; step < 4; step++) {
          if (rt.epoch() !== epoch || rt.status().state !== "ready") {
            return { ok: false, code: "AUTH_SESSION_CHANGED", message: "会话已变更" };
          }
          // Cloud Drive's public SSO uses the direct identity and cloud cookie jars.
          const resp = await rt.http.request(CLOUD_PROFILE, { direct: true, redirect: "follow" });
          const finalUrl = new URL(resp.headers.get("x-onethu-final-url") || resp.url || CLOUD_PROFILE);
          const html = await resp.text();
          const atIdentity = finalUrl.origin === "https://id.tsinghua.edu.cn";
          const atProfile = resp.ok && finalUrl.origin === CLOUD_BASE && finalUrl.pathname.startsWith("/profile/");
          if (atIdentity && (CHECKSINGLE_RE.test(html) || CHECKSINGLE_RE.test(finalUrl.pathname)) && !confirmed) {
            confirmed = true;
            const ok = await rt.info.confirmIdCheckSingle(finalUrl.href);
            if (!ok) {
              serviceStatus.cloud = "error";
              return { ok: false, code: "CLOUD_SSO_CONFIRM_FAILED", message: "未能确认云盘统一认证会话" };
            }
            continue;
          }
          if (atIdentity && CAS_LOGIN_RE.test(html) && !renewed && hasCredentials()) {
            renewed = true;
            const ok = await rt.info.ensureDirectIdLogin(finalUrl.href, { consumeServiceTicket: true });
            if (!ok) {
              serviceStatus.cloud = "need-2fa";
              return { ok: false, code: "CLOUD_SSO_LOGIN_FAILED", message: "云盘自动认证未通过，可重新登录并信任设备" };
            }
            continue;
          }
          if (atIdentity && TWO_FACTOR_RE.test(html)) {
            serviceStatus.cloud = "need-2fa";
            return { ok: false, code: "CLOUD_2FA_REQUIRED", message: "云盘需要二次认证，请重新登录并勾选信任此设备" };
          }
          let token = atProfile ? extractSeafileToken(html) : null;
          if (!token && atProfile) {
            const csrf = extractDjangoCsrf(html);
            const headers: Record<string, string> = {
              Accept: "application/json",
              Referer: CLOUD_PROFILE,
            };
            if (csrf) headers["X-CSRFToken"] = csrf;
            const tokResp = await rt.http.request(`${CLOUD_BASE}/api/v2.1/auth-token-by-session/`, {
              direct: true,
              headers,
              redirect: "manual",
            });
            const tokBody = await tokResp.text();
            token = tokResp.ok ? extractSeafileToken(tokBody) : null;
          }
          if (!token) {
            serviceStatus.cloud = hasCredentials() ? "error" : "need-login";
            return {
              ok: false,
              code: hasCredentials() ? "CLOUD_TOKEN_NOT_FOUND" : "CLOUD_NEED_LOGIN",
              message: hasCredentials() ? "未能自动获取云盘口令，可在设置中展开备用口令填入" : "重新登录一次即可自动连接清华云盘",
            };
          }
          const verifyRes = await rt.fetch(`${CLOUD_BASE}/api2/account/info/`, {
            redirect: "error",
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!verifyRes.ok) {
            serviceStatus.cloud = "error";
            return { ok: false, code: "CLOUD_TOKEN_REJECTED", message: "云盘口令校验未通过" };
          }
          const acct = (await verifyRes.json()) as { email?: string };
          const email = typeof acct.email === "string" ? acct.email : "";
          rt.assertCurrent(epoch);
          await saveCloudConfig({ token, email });
          await rt.persist().catch(() => undefined);
          serviceStatus.cloud = "ok";
          return { ok: true, account: email || null };
        }
        serviceStatus.cloud = "error";
        return { ok: false, code: "CLOUD_SSO_LOOP", message: "云盘自动连接重定向过多" };
      } catch {
        serviceStatus.cloud = hasCredentials() ? "error" : "need-login";
        return { ok: false, code: "CLOUD_AUTO_CONNECT_FAILED", message: "暂时无法自动连接清华云盘" };
      }
    })().finally(() => {
      cloudConnectInflight = null;
    });
    return cloudConnectInflight;
  }

  async function ensureVisit(force = false): Promise<{ ok: boolean; code?: string }> {
    const user = rt.session.username;
    if (!user || rt.status().state !== "ready") return { ok: false, code: "SCHOOL_SESSION_REQUIRED" };
    const epoch = rt.epoch();
    const stored = force ? null : await store.read(accountStoreKey(user, "visit-session"), null);
    rt.assertCurrent(epoch);
    if ((stored?.token ? visitTokenExpiresAt(stored.token) ?? 0 : 0) > Date.now() + 60_000) {
      serviceStatus.visit = "ok";
      return { ok: true };
    }
    if (!hasCredentials()) {
      serviceStatus.visit = "need-login";
      return { ok: false, code: "VISIT_NEED_LOGIN" };
    }
    if (visitConnectInflight) return visitConnectInflight;
    visitConnectInflight = (async () => {
      try {
        const c = new VisitClient({
          fetch: async (url: string, init: RequestInit = {}) => {
            const u = new URL(url);
            if (u.protocol !== "https:" || !["id.tsinghua.edu.cn", "visit.tsinghua.edu.cn"].includes(u.hostname)) {
              throw new Error("VISIT_URL_REJECTED");
            }
            if (typeof init.body === "string" && /(?:^|&)i_pass=/.test(init.body) && u.hostname !== "id.tsinghua.edu.cn") {
              throw new Error("VISIT_CREDENTIAL_TARGET_REJECTED");
            }
            return rt.fetch(url, init);
          },
        });
        const cred = rt.session.getIdCredentials();
        await c.login(cred?.username, cred?.password, rt.session.fingerprint, rt.session.finger3);
        rt.assertCurrent(epoch);
        await store.write(accountStoreKey(user, "visit-session"), c.session());
        rt.assertCurrent(epoch);
        serviceStatus.visit = "ok";
        return { ok: true };
      } catch {
        serviceStatus.visit = "error";
        return { ok: false, code: "VISIT_CONNECT_FAILED" };
      }
    })().finally(() => {
      visitConnectInflight = null;
    });
    return visitConnectInflight;
  }

  async function autoRoamAll(): Promise<WarmupStatus> {
    if (rt.status().state !== "ready") {
      return { hasCredentials: false, services: {} };
    }
    if (warmupInflight) return warmupInflight;
    warmupInflight = (async () => {
      // Run learn first so courses/homework/files are immediately ready with fresh cookies.
      await ensureLearn();
      // Warm remaining campus sub-services concurrently without blocking one another.
      await Promise.allSettled([ensureCard(), ensureGitlab(), autoConnectCloud(), ensureVisit()]);
      return { hasCredentials: hasCredentials(), services: { ...serviceStatus } };
    })().finally(() => {
      warmupInflight = null;
    });
    return warmupInflight;
  }

  async function requireCloudToken(): Promise<string> {
    let cfg = await readCloudConfig();
    if (!cfg?.token) {
      const auto = await autoConnectCloud();
      if (auto.ok) cfg = await readCloudConfig();
    }
    if (!cfg?.token) throw Object.assign(new Error("CLOUD_NOT_CONFIGURED"), { code: "CLOUD_NOT_CONFIGURED" });
    return cfg.token;
  }

  async function cloudRequest(apiPath: string, init: RequestInit = {}): Promise<Response> {
    const token = await requireCloudToken();
    return rt.fetch(`${CLOUD_BASE}${apiPath}`, {
      ...init,
      redirect: "error",
      headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${token}` },
    });
  }

  async function readCloudDownloadUrl(repoId: string, filePath: string): Promise<string> {
    const rid = encodeURIComponent(safeRepoId(repoId));
    const p = encodeURIComponent(safeCloudPath(filePath));
    const res = await cloudRequest(`/api2/repos/${rid}/file/?p=${p}`);
    if (!res.ok) throw Object.assign(new Error(`CLOUD_HTTP_${res.status}`), { code: "CLOUD_DOWNLOAD_FAILED" });
    const link = (await res.json()) as unknown;
    if (typeof link !== "string" || !link.startsWith("https://cloud.tsinghua.edu.cn/")) {
      throw Object.assign(new Error("CLOUD_DOWNLOAD_URL_REJECTED"), { code: "CLOUD_DOWNLOAD_URL_REJECTED" });
    }
    return link;
  }

  async function cloudMkdir(repoId: string, dirPath: string): Promise<{ ok: boolean }> {
    const rid = encodeURIComponent(safeRepoId(repoId));
    const p = encodeURIComponent(safeCloudPath(dirPath));
    const body = new URLSearchParams({ operation: "mkdir" }).toString();
    const res = await cloudRequest(`/api2/repos/${rid}/dir/?p=${p}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw Object.assign(new Error(`CLOUD_HTTP_${res.status}`), { code: "CLOUD_MKDIR_FAILED" });
    return { ok: true };
  }

  async function cloudDelete(repoId: string, itemPath: string, kind: "file" | "dir"): Promise<{ ok: boolean }> {
    const rid = encodeURIComponent(safeRepoId(repoId));
    const p = encodeURIComponent(safeCloudPath(itemPath));
    const seg = kind === "dir" ? "dir" : "file";
    const res = await cloudRequest(`/api2/repos/${rid}/${seg}/?p=${p}`, { method: "DELETE" });
    if (!res.ok) throw Object.assign(new Error(`CLOUD_HTTP_${res.status}`), { code: "CLOUD_DELETE_FAILED" });
    return { ok: true };
  }

  async function learningCloudOwner() {
    const config = await readCloudConfig();
    return config?.email?.toLowerCase() || null;
  }

  async function cloudLearningLibraries(beforeCreate: () => Promise<void>): Promise<{ libraries: string[]; owner: string }> {
    const config = await readCloudConfig();
    if (!config?.token || !config.email?.includes("@")) throw new Error("LEARNING_SYNC_CLOUD_NOT_CONNECTED");
    const owner = config.email.toLowerCase();
    const rows = async (endpoint: string): Promise<any[]> => {
      const response = await cloudRequest(endpoint);
      if (!response.ok) throw new Error("LEARNING_SYNC_CLOUD_UNAVAILABLE");
      const value = await response.json();
      if (!Array.isArray(value)) throw new Error("LEARNING_SYNC_CLOUD_RESPONSE");
      return value;
    };
    const owned = async () => (await rows("/api2/repos/"))
      .filter(repo => repo.name === LEARNING_LIBRARY && ["repo", "mine"].includes(repo.type) &&
        repo.owner?.toLowerCase() === owner && repo.virtual === false && repo.permission !== "r")
      .map(repo => safeRepoId(repo.id)).sort();
    let libraries = await owned();
    if (!libraries.length) {
      await beforeCreate();
      try {
        await cloudRequest("/api2/repos/", {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ name: LEARNING_LIBRARY }).toString(),
        });
      } catch { /* Listing resolves whether the creation reached the service. */ }
      libraries = await owned();
      if (!libraries.length) throw new Error("LEARNING_SYNC_LIBRARY_UNCONFIRMED");
    }
    const [shares, folders] = await Promise.all([rows("/api/v2.1/shared-repos/"), rows("/api/v2.1/shared-folders/")]);
    for (const library of libraries) {
      if ([...shares, ...folders].some(item => item.repo_id === library)) throw new Error("LEARNING_SYNC_LIBRARY_SHARED");
      const [users, links] = await Promise.all([
        rows(`/api2/repos/${library}/dir/shared_items/?p=%2F&share_type=user`),
        rows(`/api/v2.1/share-links/?repo_id=${library}&per_page=1`),
      ]);
      if (users.length || links.length) throw new Error("LEARNING_SYNC_LIBRARY_SHARED");
    }
    return { libraries, owner };
  }

  async function cloudUpload(repoId: string, parentDir: string, filename: string, bytes: Uint8Array): Promise<{ ok: boolean }> {
    const rid = encodeURIComponent(safeRepoId(repoId));
    const dir = safeCloudPath(parentDir);
    const linkRes = await cloudRequest(`/api2/repos/${rid}/upload-link/?p=${encodeURIComponent(dir)}`);
    if (!linkRes.ok) throw Object.assign(new Error(`CLOUD_HTTP_${linkRes.status}`), { code: "CLOUD_UPLOAD_LINK_FAILED" });
    const uploadUrl = (await linkRes.json()) as unknown;
    if (typeof uploadUrl !== "string" || !uploadUrl.startsWith("https://cloud.tsinghua.edu.cn/")) {
      throw Object.assign(new Error("CLOUD_UPLOAD_URL_REJECTED"), { code: "CLOUD_UPLOAD_URL_REJECTED" });
    }
    const cleanName = String(filename || "upload.bin").replace(/[\\/\0\r\n]/g, "_").slice(0, 200);
    const token = await requireCloudToken();
    const fd = new FormData();
    fd.append("file", new File([bytes], cleanName));
    fd.append("parent_dir", dir.endsWith("/") ? dir : `${dir}/`);
    fd.append("replace", "1");
    const upRes = await rt.fetch(uploadUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
    if (!upRes.ok) throw Object.assign(new Error(`CLOUD_UPLOAD_HTTP_${upRes.status}`), { code: "CLOUD_UPLOAD_FAILED" });
    return { ok: true };
  }

  async function submitHomework(
    studentHomeworkId: string,
    opts: { content?: string; file?: { name: string; mime?: string; bytes: Uint8Array } | null; remove?: boolean },
  ) {
    const ready = await ensureLearn();
    if (!ready) throw Object.assign(new Error("网络学堂会话未就绪，请重新登录后再试"), { code: "LEARN_SESSION_UNAVAILABLE" });
    const file = opts.file
      ? new File([opts.file.bytes], opts.file.name.replace(/[\\/\0\r\n]/g, "_"), {
          type: opts.file.mime || "application/octet-stream",
        })
      : null;
    return rt.learn.submitHomework(studentHomeworkId, {
      content: opts.content ?? "",
      file,
      remove: opts.remove === true,
    });
  }

  async function fetchLearnBinary(targetUrl: string): Promise<{ status: number; contentType: string; contentDisposition: string; bytes: Uint8Array; finalUrl: string }> {
    const ready = await ensureLearn();
    if (!ready) throw Object.assign(new Error("LEARN_SESSION_UNAVAILABLE"), { code: "LEARN_SESSION_UNAVAILABLE" });
    const parsed = new URL(targetUrl);
    const isLearnDirect = parsed.protocol === "https:" && parsed.hostname === "learn.tsinghua.edu.cn";
    const isLearnWebvpn =
      parsed.protocol === "https:" &&
      parsed.hostname === "webvpn.tsinghua.edu.cn" &&
      parsed.pathname.startsWith("/https/77726476706e69737468656265737421fcf2408e297e7c4377068ea48d546d30ca8cc97bcc/");
    if (!isLearnDirect && !isLearnWebvpn) {
      throw Object.assign(new Error("LEARN_URL_REJECTED"), { code: "LEARN_URL_REJECTED" });
    }
    const withCsrf = new URL(parsed.href);
    if (rt.learn.csrfToken && !withCsrf.searchParams.has("_csrf")) {
      withCsrf.searchParams.set("_csrf", rt.learn.csrfToken);
    }
    const resp = await rt.http.request(withCsrf.href, { redirect: "follow" });
    const buf = new Uint8Array(await resp.arrayBuffer());
    return {
      status: resp.status,
      contentType: resp.headers.get("content-type") || "application/octet-stream",
      contentDisposition: resp.headers.get("content-disposition") || "",
      bytes: buf,
      finalUrl: resp.headers.get("x-onethu-final-url") || withCsrf.href,
    };
  }

  async function fetchCloudBinary(repoId: string, filePath: string): Promise<{ status: number; contentType: string; bytes: Uint8Array }> {
    const link = await readCloudDownloadUrl(repoId, filePath);
    const resp = await rt.fetch(link, { redirect: "follow" });
    const buf = new Uint8Array(await resp.arrayBuffer());
    return {
      status: resp.status,
      contentType: resp.headers.get("content-type") || "application/octet-stream",
      bytes: buf,
    };
  }

  async function fetchGitlabBinary(projectId: number, sha: string): Promise<{ status: number; contentType: string; bytes: Uint8Array }> {
    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      throw Object.assign(new Error("GITLAB_PROJECT_INVALID"), { code: "GITLAB_PROJECT_INVALID" });
    }
    if (!/^[a-fA-F0-9]{7,64}$/.test(sha)) {
      throw Object.assign(new Error("GITLAB_SHA_INVALID"), { code: "GITLAB_SHA_INVALID" });
    }
    await ensureGitlab();
    const url = `https://git.tsinghua.edu.cn/api/v4/projects/${projectId}/repository/blobs/${sha}/raw`;
    let resp = await rt.http.request(url, { redirect: "follow" });
    if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
      const ok = await ensureGitlab(true);
      if (ok) resp = await rt.http.request(url, { redirect: "follow" });
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    return {
      status: resp.status,
      contentType: resp.headers.get("content-type") || "application/octet-stream",
      bytes: buf,
    };
  }

  async function getHomeworkDownloadUrl(courseId: string, homeworkId: string, resourceId: string, baseId?: string): Promise<{ url: string; name?: string } | null> {
    await ensureLearn();
    if (baseId) {
      const rows = await rt.learn.getAllHomework([courseId]);
      if (!rows.some((row: { id: string; baseId?: string }) => row.id === homeworkId && row.baseId === baseId)) return null;
    }
    const detail = await rt.learn.getHomeworkReadDetail(courseId, homeworkId);
    const all = detail.attachments ?? [];
    const match = all.find(
      (a: any) => String(a.id ?? a.resourceId ?? "") === resourceId || String(a.name ?? a.filename ?? a.title ?? "") === resourceId,
    );
    return match?.downloadUrl ? { url: String(match.downloadUrl), name: String(match.name ?? match.filename ?? match.title ?? "") } : null;
  }

  async function getNotificationDownloadUrl(courseId: string, noticeId: string, resourceId: string): Promise<{ url: string; name?: string } | null> {
    await ensureLearn();
    const detail = await rt.learn.getNotificationPageDetail(courseId, noticeId);
    const all = detail.attachments ?? [];
    const match = all.find((a: any) => String(a.id ?? a.resourceId ?? "") === resourceId || String(a.name ?? "") === resourceId);
    return match?.downloadUrl ? { url: String(match.downloadUrl), name: String(match.name ?? "") } : null;
  }

  async function getCourseFileDownloadUrl(courseId: string, fileId: string): Promise<{ url: string; name?: string }> {
    await ensureLearn();
    const list = await rt.learn.getFileList(courseId).catch(() => []);
    const hit = (Array.isArray(list) ? list : []).find((f: any) => String(f?.id ?? f?.fileId ?? "") === fileId);
    const url = hit?.downloadUrl
      ? String(hit.downloadUrl)
      : `https://learn.tsinghua.edu.cn/b/wlxt/kj/wlkc_kjxxb/student/downloadFile?sfgk=0&wjid=${encodeURIComponent(fileId)}`;
    return { url, name: hit?.title ? String(hit.title) : undefined };
  }

  async function getAcademicCalendar() {
    if (await ensureLearn()) {
      try {
        return await rt.learn.getCalendarData();
      } catch {
        // The registrar can still provide the same term boundaries.
      }
    }
    return rt.info.getSchoolCalendar();
  }

  async function configuredExternalSources() {
    const user = rt.session.username;
    if (!user) return [];
    const config = await store.read(accountStoreKey(user, "exthw"), {});
    return ["yuketang", "tuoj", "tuojClassic", "dsa", "tyche"].filter(source => Boolean(config?.[source]?.cookie));
  }

  async function loginJudge(source: string, kind: string, username?: string, password?: string) {
    if (kind === "campus" && (source === "tuoj" || source === "tuojClassic")) {
      return tuojRoam(rt.http.withWebVPN(false), {
        base: source === "tuojClassic" ? TUOJ_CLASSIC_BASE : undefined,
        ensureIdSession: (url: string) => rt.info.ensureDirectIdLogin(url),
        hasIdCredentials: () => hasCredentials(),
        confirmIdCheckSingle: (url: string) => rt.info.confirmIdCheckSingle(url),
      });
    }
    if (kind === "password" && username && password) {
      if (source === "tuoj" || source === "tuojClassic") {
        return tuojLogin(username, password, fetch, source === "tuojClassic" ? TUOJ_CLASSIC_BASE : undefined);
      }
      if (source === "dsa") return dsaLogin(username, password, fetch);
      if (source === "tyche") return tycheLogin(username, password, fetch);
    }
    throw new Error("OJ_LOGIN_METHOD_INVALID");
  }

  async function cloudTokenFromWebSession(cookie: string) {
    const profile = await fetch(CLOUD_PROFILE, {
      headers: { Cookie: cookie }, redirect: "manual", signal: AbortSignal.timeout(12_000),
    });
    if (!profile.ok) throw new Error("CLOUD_WEB_SESSION_REQUIRED");
    const html = await profile.text();
    const embedded = extractSeafileToken(html);
    if (embedded) return embedded;
    const csrf = extractDjangoCsrf(html) || /(?:^|;\s*)csrftoken=([^;]+)/.exec(cookie)?.[1];
    const response = await fetch(`${CLOUD_BASE}/api/v2.1/auth-token-by-session/`, {
      headers: { Cookie: cookie, Referer: CLOUD_PROFILE, Accept: "application/json", ...(csrf ? { "X-CSRFToken": csrf } : {}) },
      redirect: "error", signal: AbortSignal.timeout(12_000),
    });
    const token = response.ok ? extractSeafileToken(await response.text()) : null;
    if (!token) throw new Error("CLOUD_WEB_TOKEN_UNAVAILABLE");
    return token;
  }

  function normalizeRainCookie(cookie: string) {
    const pairs = new Map<string, string>();
    for (const part of cookie.split(";")) {
      const equal = part.indexOf("=");
      if (equal > 0) pairs.set(part.slice(0, equal).trim(), part.slice(equal + 1).trim());
    }
    if (!pairs.get("sessionid")) throw new Error("YUKETANG_WEB_SESSION_REQUIRED");
    return yuketangBuildCookie(pairs);
  }

  return {
    ...base,
    runtime: rt,
    store,
    hasCredentials,
    injectCredentials,
    clearCredentials,
    username: () => (typeof rt.session.username === "string" && rt.session.username ? rt.session.username : null),
    warmupStatus: (): WarmupStatus => ({ hasCredentials: hasCredentials(), services: { ...serviceStatus } }),
    ensureLearn,
    ensureCard,
    ensureGitlab,
    autoConnectCloud,
    ensureVisit,
    autoRoamAll,
    cloudMkdir,
    cloudDelete,
    cloudUpload,
    cloudLearningLibraries,
    learningCloudOwner,
    submitHomework,
    fetchLearnBinary,
    fetchCloudBinary,
    fetchGitlabBinary,
    getHomeworkDownloadUrl,
    getNotificationDownloadUrl,
    getCourseFileDownloadUrl,
    getAcademicCalendar,
    configuredExternalSources,
    loginJudge,
    cloudTokenFromWebSession,
    normalizeRainCookie,
    card: {
      rechargeBank: async (amountYuan: number) => {
        if (!Number.isFinite(amountYuan) || amountYuan < 10 || amountYuan > 5000) {
          throw Object.assign(new Error("充值金额需在 10 至 5000 元之间"), { code: "INVALID_AMOUNT" });
        }
        await rt.info.cardRechargeFromBank(amountYuan);
        return { ok: true };
      },
      rechargeQrcode: async (amountYuan: number, channel: "alipay" | "wechat") => {
        if (!Number.isFinite(amountYuan) || amountYuan < 10 || amountYuan > 5000) {
          throw Object.assign(new Error("充值金额需在 10 至 5000 元之间"), { code: "INVALID_AMOUNT" });
        }
        const ch = channel === "wechat" ? "wechat" : "alipay";
        const url = await rt.info.cardRechargeQrcode(amountYuan, ch);
        return { ok: true, channel: ch, url };
      },
    },
    dorm: {
      eleRechargePayCode: async (amountYuan: number) => {
        if (!Number.isFinite(amountYuan) || amountYuan < 10 || amountYuan > 5000) {
          throw Object.assign(new Error("电费充值金额需在 10 至 5000 元之间"), { code: "INVALID_AMOUNT" });
        }
        const payCode = await rt.helper.getEleRechargePayCode(amountYuan);
        const qrUrl = /^https?:\/\//i.test(payCode)
          ? payCode
          : `https://qr.alipay.com/${encodeURIComponent(payCode)}`;
        return { ok: true, payCode, qrUrl };
      },
    },
    xk: {
      catalog: (semester?: string) => getXkCatalog(makeXkSession(), semester ? { semester } : {}),
      search: (opts: Record<string, unknown> = {}) => searchXkCourses(makeXkSession(), opts as any),
      searchEnglish: (opts: Record<string, unknown> = {}) => searchXkCourses(englishXkSession(), opts as any),
      selectedEnglish: (semester: string) => getXkSelectedFull(englishXkSession(), { semester }),
      currentSemester: () => resolveZhjwxkSemester(makeXkSession()),
      selected: (semester?: string, requireTable = false) => getXkSelectedFull(makeXkSession(), { semester, requireTable }),
      candidates: (semester: string) => getQueueStatus(makeXkSession(), { semester }),
      trainingPlan: (semester: string) => getXkPlan(makeXkSession(), { semester }),
      detail: (teacherId: string, code: string) => getXkCourseDetail(makeXkSession(), { teacherId, code }),
      queue: (opts: { semester?: string; codes?: string[] } = {}) => getXkQueueData(makeXkSession(), opts),
      volByDept: (opts: any) => fetchXkVolunteerByDept(makeXkSession(), opts),
      volByCodes: (term: string, codes: string[]) => fetchXkVolunteerForCourses(makeXkSession(), term, codes),
      volunteerDepartment: deptCodeOf,
      matchVolunteer: matchVolRow,
      levelTypes: (semester?: string) => getXkLevelTypes(makeXkSession(), semester),
      submit: (opts: { semester?: string; code: string; seq: string; zy: number; flag: XkFlag }) =>
        submitXkCourse(makeXkSession(), opts),
      drop: (opts: { semester?: string; code: string; seq: string; isQueue: boolean }) =>
        dropXkCourse(makeXkSession(), opts),
      changeVolunteer: (opts: { semester?: string; code: string; seq: string; zy: number }) =>
        changeXkVolunteer(makeXkSession(), opts),
    },
  };
}
