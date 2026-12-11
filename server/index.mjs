#!/usr/bin/env node
/**
 * PilotTHU independent standalone loopback backend powered by @pilotthu/sdk
 * (based on OneTHU SDK). Runs strictly inside PilotTHU's own isolated data directory
 * with zero external CLI daemon socket or spawning.
 */
import crypto from "node:crypto";
import { chmod, mkdir, readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createCredVault } from "./credVault.mjs";
import { createSessionRecovery } from "./sessionRecovery.mjs";
import { createLocalStoreService, readBrainState, writeBrainState } from "./localStores.mjs";
import { createPilotRuntime, PILOT_SDK_ATTRIBUTION, yuketangQrStart, yuketangQrPoll } from "./sdk/index.mjs";
import { getWasherBuildingGroups, getWasherDevices } from "./sdk/washer.mjs";
import { createLearningSync } from "./learningSync.mjs";
import { createCommandBridge } from "./commandBridge.mjs";

const VERSION = "0.2.0";
const DEFAULT_PORT = 17421;
const PORT_SCAN_COUNT = 19;
const CALL_TIMEOUT_MS = 45_000;
const SNAPSHOT_TTL_MS = 300_000;
const PARTIAL_TTL_MS = 20_000;
const WASHER_TTL_MS = 600_000;
const MAX_UPLOAD_JSON_BYTES = 42 * 1024 * 1024;
const MAX_UPLOAD_RAW_BYTES = 30 * 1024 * 1024;

const ALLOWED_GATEWAY_ACTIONS = new Set([
  "status",
  "sites",
  "start",
  "stop",
  "setup",
  "trust",
  "untrust",
  "open-browser",
  "system-enable",
  "system-disable",
  "set-site",
  "add-site",
  "remove-site",
  "set-banner-mode",
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".zip": "application/zip",
  ".jar": "application/java-archive",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function defaultPilotDataDir() {
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "PilotTHU");
  }
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "PilotTHU");
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "pilotthu");
}

function parseArgs(argv) {
  const out = {
    port: process.env.PILOT_PORT !== undefined ? Number(process.env.PILOT_PORT) : DEFAULT_PORT,
    strictPort: false,
    dataDir: process.env.PILOT_DATA_DIR || defaultPilotDataDir(),
    staticDir: process.env.PILOT_STATIC_DIR || "",
    vitePort: 0,
    watchParentStdin: false,
    dev: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1] !== undefined) out.port = Number(argv[++i]);
    else if (arg === "--strict-port") out.strictPort = true;
    else if (arg === "--data-dir" && argv[i + 1] !== undefined) out.dataDir = argv[++i];
    else if (arg === "--static-dir" && argv[i + 1] !== undefined) out.staticDir = argv[++i];
    else if (arg === "--vite-port" && argv[i + 1] !== undefined) out.vitePort = Number(argv[++i]);
    else if (arg === "--watch-parent-stdin") out.watchParentStdin = true;
    else if (arg === "--dev") out.dev = true;
  }
  if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) out.port = DEFAULT_PORT;
  if (!Number.isInteger(out.vitePort) || out.vitePort < 1 || out.vitePort > 65535) out.vitePort = 0;
  out.dataDir = path.resolve(out.dataDir);
  if (out.staticDir) out.staticDir = path.resolve(out.staticDir);
  return out;
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const da = crypto.createHash("sha256").update(a).digest();
  const db = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(da, db);
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  setSecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", String(Buffer.byteLength(body, "utf8")));
  res.end(body);
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("BODY_TOO_LARGE"), { code: "BODY_TOO_LARGE" }));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function friendlyMessage(code, rawMessage, hasCreds) {
  const msg = String(rawMessage ?? "").replace(/[\r\n]+/g, " ");
  if (/LEARN_SESSION_UNAVAILABLE|LEARN_RESPONSE_UNEXPECTED/.test(code) || /LEARN_RESPONSE_UNEXPECTED/.test(msg)) {
    return hasCreds ? "网络学堂暂时响应异常，请点刷新重试" : "请重新登录一次以自动连通网络学堂";
  }
  if (/XIAODA_AUTH_REQUIRED/.test(code) || /XIAODA_AUTH_REQUIRED|未记住密码/.test(msg)) {
    return "请重新登录一次并保持记住凭据，即可自动使用清小搭";
  }
  if (/VENUE_AUTH_REQUIRED/.test(code) || /VENUE_AUTH_REQUIRED/.test(msg)) {
    return hasCreds ? "体育场馆认证未通过，请稍后重试" : "请重新登录一次以自动连通体育场馆";
  }
  if (/CLOUD_NOT_CONFIGURED/.test(code) || /CLOUD_NOT_CONFIGURED/.test(msg)) {
    return hasCreds ? "清华云盘暂未完成自动连接，请点击重试" : "请重新登录一次以自动连接清华云盘";
  }
  if (/VISIT_LOGIN_REQUIRED/.test(code) || /VISIT_LOGIN_REQUIRED/.test(msg)) {
    return "请重新登录一次以自动连通入校预约";
  }
  if (/Please login|id-login skip/i.test(msg)) {
    return hasCreds ? "该校内服务会话已过期，请刷新重试" : "请重新登录一次以自动连通全部校内服务";
  }
  if (/getNetworkVerificationImageUrl|loginUsereg/.test(msg)) {
    return "校园网自服务需要图形验证码，暂请在浏览器中完成登录";
  }
  return msg.slice(0, 220) || code;
}

function sanitizeError(err, fallbackCode = "BACKEND_ERROR", hasCreds = true) {
  const code = typeof err?.message === "string" && err.message.startsWith("校园卡会话未能建立")
    ? "CARD_SESSION_REQUIRED" : typeof err?.code === "string" && /^[A-Z0-9_]+$/.test(err.code)
    ? err.code : err?.name === "AuthRequiredError" ? "SCHOOL_SESSION_REQUIRED" : fallbackCode;
  const raw = typeof err?.message === "string" ? err.message : code;
  return { ok: false, code, message: friendlyMessage(code, raw, hasCreds) };
}

function guessMime(filename, headerType = "") {
  const cleanHeader = String(headerType || "").split(";")[0].trim().toLowerCase();
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext && MIME_TYPES[ext]) {
    if (!cleanHeader || cleanHeader === "application/octet-stream" || cleanHeader === "binary/octet-stream") {
      return MIME_TYPES[ext];
    }
  }
  return cleanHeader || "application/octet-stream";
}

function extractFilenameFromDisposition(disposition) {
  if (!disposition) return "";
  const star = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(disposition);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch {
      /* ignore */
    }
  }
  const plain = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(disposition);
  return plain?.[1]?.trim() ?? "";
}

function looksLikeLoginWallHtml(bytes, contentType, filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext === ".html" || ext === ".htm") return false;
  if (!/text\/html/i.test(contentType)) return false;
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 4096))).toString("utf8");
  return /<!doctype html|<html/i.test(head) && /登录|sm2publicKey|i_pass|j_spring_security|__vpn_hostname_data|checkSingle/i.test(head);
}

function sendBinary(res, bytes, filename, contentType, download) {
  const cleanName = String(filename || "file").replace(/[\\/\0\r\n"]/g, "_").slice(0, 180) || "file";
  const mime = guessMime(cleanName, contentType);
  const asciiFallback = cleanName.replace(/[^\x20-\x7e]/g, "_") || "file";
  const encoded = encodeURIComponent(cleanName);
  setSecurityHeaders(res);
  res.statusCode = 200;
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Length", String(bytes.byteLength));
  res.setHeader(
    "Content-Disposition",
    `${download ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
  );
  res.end(Buffer.from(bytes));
}

function decodeBase64File(b64) {
  if (typeof b64 !== "string" || !b64) {
    throw Object.assign(new Error("缺少文件内容"), { code: "INVALID_FILE" });
  }
  const clean = b64.includes(",") ? b64.slice(b64.indexOf(",") + 1) : b64;
  const buf = Buffer.from(clean, "base64");
  if (buf.byteLength > MAX_UPLOAD_RAW_BYTES) {
    throw Object.assign(new Error("文件大小超过 30 MB 上限"), { code: "FILE_TOO_LARGE" });
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function timeOf(v) {
  if (typeof v !== "string" || !v.trim()) return 0;
  const t = Date.parse(v.trim().replace(" ", "T"));
  return Number.isNaN(t) ? 0 : t;
}

function normalizeSession(value) {
  if (typeof value === "string") {
    const state = value === "need-2fa" ? "2fa" : value;
    return { state, authenticated: state === "ready" };
  }
  if (value && typeof value === "object") {
    const rawState = value.state === "need-2fa" ? "2fa" : value.state;
    const pending2fa = value.twoFactor?.pending === true && value.twoFactor.methods?.length > 0;
    const state = pending2fa ? "2fa" : rawState || (value.authenticated === true ? "ready" : "logged-out");
    return { ...value, state, authenticated: value.authenticated === true || state === "ready",
      ...(value.twoFactor?.pending && !pending2fa ? { twoFactor: null } : {}) };
  }
  return { state: "logged-out", authenticated: false };
}

function rowsOf(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    for (const key of ["rows", "items", "list", "data"]) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return [];
}

let lmChatTail = Promise.resolve();
let lmChatPending = 0;

function runSerializedLmChat(fn) {
  if (lmChatPending >= 2) {
    return Promise.resolve({ status: 200, payload: { ok: false, code: "MODEL_BUSY" } });
  }
  lmChatPending++;
  const run = lmChatTail.then(fn, fn);
  lmChatTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run.finally(() => {
    lmChatPending--;
  });
}

function loopbackRequest(urlObj, method, headers, bodyText, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: urlObj.hostname.replace(/^\[|\]$/g, ""),
        port: urlObj.port || 80,
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          if (data.length < 512 * 1024) data += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: data }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("MODEL_TIMEOUT")));
    req.on("error", reject);
    if (bodyText) req.write(bodyText);
    req.end();
  });
}

async function bindLoopbackServer(server, opts) {
  const candidates =
    opts.port === 0
      ? [0]
      : opts.strictPort
        ? [opts.port]
        : [...Array.from({ length: PORT_SCAN_COUNT }, (_, i) => opts.port + i).filter((p) => p <= 65535), 0];

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      await new Promise((resolve, reject) => {
        const onErr = (e) => {
          server.off("listening", onOk);
          reject(e);
        };
        const onOk = () => {
          server.off("error", onErr);
          resolve();
        };
        server.once("error", onErr);
        server.once("listening", onOk);
        server.listen(candidate, "127.0.0.1");
      });
      const addr = server.address();
      if (addr && typeof addr === "object") return addr.port;
    } catch (e) {
      lastErr = e;
      if (e?.code !== "EADDRINUSE" && e?.code !== "EACCES") throw e;
    }
  }
  throw lastErr ?? new Error("FAILED_TO_BIND_LOOPBACK");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.dataDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(opts.dataDir, 0o700).catch(() => undefined);
  }

  let staticRoot = "";
  if (opts.staticDir) {
    try {
      const st = await stat(opts.staticDir);
      if (st.isDirectory()) staticRoot = await realpath(opts.staticDir);
    } catch {
      staticRoot = "";
    }
  }

  const credVault = createCredVault(opts.dataDir);
  const runtime = await createPilotRuntime({ dataDir: opts.dataDir });
  const learningSync = createLearningSync(runtime, (method, args) => callValue(method, args));
  const pendingRainLogin = new Map();
  const volunteerCache = new Map();
  let reviewIndex = { at: 0, rows: [] };
  let reviewIndexPending;
  const reviewName = value => typeof value === "string" ? value.slice(0, 160).normalize("NFKC").replace(/\s+/g, "").toLowerCase() : "";
  const reviewTeachers = value => typeof value === "string"
    ? [...new Set(value.normalize("NFKC").split(/[\s,，、;；/]+/).filter(Boolean))].sort() : [];

  function selectionReviewIndex() {
    if (Date.now() - reviewIndex.at < 3_600_000) return Promise.resolve(reviewIndex.rows);
    if (reviewIndexPending) return reviewIndexPending;
    reviewIndexPending = (async () => {
      const response = await fetch("https://thubook.help/data/with_comment_index.json", {
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error("XK_REVIEW_INDEX_FAILED");
      const body = await response.json();
      if (!body?.courses || typeof body.courses !== "object") throw new Error("XK_REVIEW_INDEX_FAILED");
      const rows = Object.values(body.courses).flatMap(row => {
        const count = Number(row?.count), avg = Number(row?.avg);
        const id = String(row?.sqid ?? "");
        return typeof row?.kcm === "string" && /^[\w-]{1,100}$/.test(id) && Number.isInteger(count) &&
          count > 0 && Number.isFinite(avg) && avg >= 0 && avg <= 5
          ? [{ id, name: row.kcm.slice(0, 160), teacher: String(row.jsm ?? "").slice(0, 160), count, avg,
            tid: String(row.tid ?? "").slice(0, 20), dept: String(row.kkdw ?? "").slice(0, 100) }] : [];
      });
      reviewIndex = { at: Date.now(), rows };
      return rows;
    })().finally(() => { reviewIndexPending = undefined; });
    return reviewIndexPending;
  }

  function matchingReviews(index, name, teacher) {
    const norm = reviewName(name);
    const rows = index.filter(row => reviewName(row.name) === norm);
    const teachers = reviewTeachers(teacher);
    if (!teachers.length) return rows;
    const exact = rows.filter(row => reviewTeachers(row.teacher).join("\u0001") === teachers.join("\u0001"));
    return exact.length ? exact : rows.filter(row => reviewTeachers(row.teacher).some(t => teachers.includes(t)));
  }

  async function selectionReviewDetails(row) {
    const root = new URL("https://thubook.help/data/");
    let target = new URL(`courses/${row.id}.json`, root);
    const seen = new Set();
    const reviews = [];
    for (let page = 0; target && page < 6; page++) {
      if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname) || seen.has(target.href)) break;
      seen.add(target.href);
      const response = await fetch(target, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error("XK_REVIEW_DETAILS_FAILED");
      const data = await response.json();
      if (!Array.isArray(data?.results)) throw new Error("XK_REVIEW_DETAILS_FAILED");
      reviews.push(...data.results.slice(0, 100).map(item => ({
        rating: typeof item?.rating === "number" || typeof item?.rating === "string" ? item.rating : undefined,
        score: typeof item?.score === "string" ? item.score.slice(0, 30) : undefined,
        comment: typeof item?.comment === "string" ? item.comment.slice(0, 10_000) : "",
        author: String(item?.author?.name ?? item?.user_name ?? item?.username ?? (typeof item?.author === "string" ? item.author : "")).slice(0, 100),
        created_at: typeof item?.created_at === "string" ? item.created_at.slice(0, 45) : undefined,
        semester: typeof item?.semester === "string" ? item.semester.slice(0, 35) : undefined,
      })));
      target = typeof data.next === "string" && data.next ? new URL(data.next, target) : null;
    }
    const params = new URLSearchParams({ sqid: row.id, tid: row.tid, name: row.name, teacher: row.teacher, dept: row.dept });
    const form = new URLSearchParams({ courseId: row.id, courseName: row.name });
    return { course: row.name, teacher: row.teacher, count: row.count, avg: row.avg, reviews,
      source: `https://thubook.help/thucourse/course.html?${params}`, writeUrl: `https://thubook.help/thucourse/new-review?${form}` };
  }

  const sectionKey = row => `${row.code}-${String(row.seq).replace(/^0+(?=\d)/, "")}`;
  const withEnglishCourse = (row, english) => english ? {
    ...row,
    englishName: english.name,
    englishDepartment: english.department,
    englishTime: english.time,
    englishRoom: english.room,
    englishFeature: english.feature,
    englishNote: english.note,
  } : row;

  // The registrar searches titles in the language of the site. Fill gaps in
  // either result page by course code and only merge matching sections.
  async function selectionRowsByCode(search, rows, semester, known, signal) {
    const missing = [...new Set(rows.filter(row => !known.has(sectionKey(row))).map(row => row.code))]
      .filter(code => typeof code === "string" && /^[A-Za-z0-9]{1,20}$/.test(code));
    for (let start = 0; start < missing.length; start += 4) {
      signal?.throwIfAborted();
      const replies = await Promise.allSettled(missing.slice(start, start + 4).map(kch => search({ semester, kch, signal })));
      for (const result of replies) if (result.status === "fulfilled") {
        for (const row of result.value.rows) known.set(sectionKey(row), row);
      }
      if (replies.every(result => result.status === "rejected")) break;
    }
    return known;
  }

  async function searchSelection(params, english) {
    const original = await runtime.xk.search(params);
    if (!english || original.pageKind === "unknown") return original;
    try {
      const localized = await runtime.xk.searchEnglish(params);
      const translated = new Map(localized.rows.map(row => [sectionKey(row), row]));
      const keyword = typeof params.kcm === "string" ? params.kcm.trim() : "";
      const englishKeyword = /[a-z]/i.test(keyword) && !/\p{Script=Han}/u.test(keyword);
      if (localized.rows.length && keyword && (englishKeyword || !original.rows.length)) {
        const canonical = await selectionRowsByCode(runtime.xk.search, localized.rows, params.semester, new Map(), params.signal);
        return { ...localized, rows: localized.rows.map(row => withEnglishCourse(canonical.get(sectionKey(row)) ?? row, row)) };
      }
      if (original.rows.length && localized.pageKind !== "unknown") {
        await selectionRowsByCode(runtime.xk.searchEnglish, original.rows, params.semester, translated, params.signal);
      }
      return { ...original, rows: original.rows.map(row => withEnglishCourse(row, translated.get(sectionKey(row)))) };
    } catch {
      params.signal?.throwIfAborted();
      return original;
    }
  }

  const localStores = createLocalStoreService(opts.dataDir);
  const bootNonce = crypto.randomBytes(24).toString("hex");
  const sessionToken = crypto.randomBytes(32).toString("hex");
  let bootNonceUsed = false;
  let pendingLoginCred = null;

  let snapshotCache = null;
  let snapshotInflight = null;
  let snapshotRevision = 0;
  let lastGoodLearn = null;
  let washerGroupsCache = { at: 0, groups: [] };

  const invalidateSnapshot = () => {
    snapshotCache = null;
    snapshotRevision++;
  };
  const recovery = createSessionRecovery(runtime, credVault, () => {
    invalidateSnapshot();
    void runtime.autoRoamAll().catch(() => undefined);
  });
  const startup = recovery.exclusive(async () => {
    const owner = runtime.username();
    if (owner && !runtime.runtime.desktopStatus().explicitLogout) {
      const password = await credVault.load(owner).catch(() => null);
      if (password) runtime.injectCredentials(owner, password);
    }
    await runtime.start().catch(error => {
      process.stderr.write(`[pilot-server] startup restore warning: ${sanitizeError(error).code}\n`);
    });
    if (runtime.auth.status().authenticated && runtime.hasCredentials()) {
      void runtime.autoRoamAll().catch(() => undefined);
    }
  });

  function getOperations() {
    const listed = runtime.list("local");
    const sdkOps = Array.isArray(listed?.operations) ? listed.operations : [];
    const seen = new Set(sdkOps.map((o) => o?.name).filter(Boolean));
    const libraryWindow = {
      name: "library.window", description: "查询图书馆预约区域在指定日期的开放时段", mutation: false,
      parameters: { type: "array", items: [{ type: "number", title: "sectionId" }, { type: "string", title: "date" }], minItems: 2, maxItems: 2 },
    };
    const extras = [...localStores.metadata, libraryWindow].filter((m) => !seen.has(m.name));
    const list = [...sdkOps, ...extras];
    const map = new Map(list.map((o) => [o.name, o]));
    return { list, map };
  }

  async function finalizeAuthenticatedLogin() {
    const activeUser = runtime.username() || pendingLoginCred?.username || "";
    if (pendingLoginCred && activeUser) {
      const { password, remember } = pendingLoginCred;
      runtime.injectCredentials(activeUser, password);
      if (remember) {
        await credVault.save(activeUser, password).catch(() => undefined);
      } else {
        await credVault.remove(activeUser).catch(() => undefined);
      }
    }
    pendingLoginCred = null;
    recovery.clearRetry();
    // Wait briefly for Learn first so courses/homework land immediately; warm the rest right behind it.
    await Promise.race([
      runtime.ensureLearn(true).catch(() => false),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    void runtime.autoRoamAll().catch(() => undefined);
    invalidateSnapshot();
  }

  async function invokeOp(method, args = [], timeoutMs = CALL_TIMEOUT_MS, confirm = false, includeSelf = false) {
    if (!method || typeof method !== "string") {
      return { httpStatus: 400, payload: { ok: false, code: "BRIDGE_BAD_METHOD", message: "缺少操作名" } };
    }
    if (method === "auth.status") {
      return { httpStatus: 200, payload: { ok: true, value: normalizeSession(runtime.auth.status()) } };
    }
    if (method === "auth.restore") {
      try {
        const value = normalizeSession(await recovery.restore());
        return { httpStatus: 200, payload: { ok: true, value } };
      } catch (e) {
        return { httpStatus: 200, payload: sanitizeError(e, "AUTH_RESTORE_FAILED", runtime.hasCredentials()) };
      }
    }

    const argList = Array.isArray(args) ? args : [];
    if (method === "library.window") {
      const [area, day] = argList;
      if (!Number.isSafeInteger(area) || area < 1 || area > 9999999999 || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        return { httpStatus: 400, payload: { ok: false, code: "LIBRARY_WINDOW_INVALID" } };
      }
      if (!normalizeSession(runtime.auth.status()).authenticated) {
        return { httpStatus: 200, payload: { ok: false, code: "SCHOOL_SESSION_REQUIRED" } };
      }
      try {
        const response = await runtime.runtime.http.request(`https://seat.lib.tsinghua.edu.cn/api.php/areadays/${area}`,
          { signal: AbortSignal.timeout(8000) });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("LIBRARY_WINDOW_UNAVAILABLE");
        }
        const payload = await response.json();
        if (!Array.isArray(payload?.data?.list)) throw new Error("LIBRARY_WINDOW_INVALID_RESPONSE");
        const match = payload.data.list.find(row => row?.day === day);
        const hm = value => {
          const clock = /(?:^|[ T])([01]\d|2[0-3]):([0-5]\d)/.exec(String(value?.date ?? value ?? ""));
          return clock ? `${clock[1]}:${clock[2]}` : undefined;
        };
        const start = hm(match?.startTime);
        const end = hm(match?.endTime);
        if (match && (!start || !end || start >= end)) throw new Error("LIBRARY_WINDOW_INVALID_RESPONSE");
        return { httpStatus: 200, payload: { ok: true, value: match ? { date: day, start, end } : null } };
      } catch (error) {
        return { httpStatus: 200, payload: sanitizeError(error, "LIBRARY_WINDOW_UNAVAILABLE", runtime.hasCredentials()) };
      }
    }
    const localMeta = localStores.get(method);
    if (localMeta) {
      if (localMeta.mutation && confirm !== true) {
        return {
          httpStatus: 400,
          payload: { ok: false, code: "CONFIRMATION_REQUIRED", message: "该写入操作需要用户确认" },
        };
      }
      const st = normalizeSession(runtime.auth.status());
      const owner = st.authenticated ? runtime.username() || st.account || "default" : null;
      if (!owner) {
        return { httpStatus: 200, payload: { ok: false, code: "AUTH_REQUIRED", message: "请先登录账号" } };
      }
      try {
        const value = await localStores.call(owner, method, argList);
        return { httpStatus: 200, payload: { ok: true, value } };
      } catch (e) {
        return { httpStatus: 200, payload: sanitizeError(e, "LOCAL_STORE_FAILED", runtime.hasCredentials()) };
      }
    }

    const { map } = getOperations();
    const meta = map.get(method);
    if (!meta) {
      return { httpStatus: 404, payload: { ok: false, code: "UNKNOWN_OPERATION", message: `未注册操作 ${method}` } };
    }
    if (meta.mutation && confirm !== true) {
      return {
        httpStatus: 400,
        payload: { ok: false, code: "CONFIRMATION_REQUIRED", message: "该写入操作需要用户确认" },
      };
    }

    // Transparent silent roaming right before hitting sub-service operations.
    const authed = normalizeSession(runtime.auth.status()).authenticated;
    if (authed) {
      if (method.startsWith("learn.")) await runtime.ensureLearn().catch(() => false);
      else if (method.startsWith("gitlab.")) await runtime.ensureGitlab().catch(() => false);
      else if (/^visit\.(reports|form|catalog)$/.test(method)) await runtime.ensureVisit().catch(() => undefined);
      else if (method.startsWith("cloud.") && !["cloud.configure", "cloud.disconnect", "cloud.status"].includes(method)) {
        await runtime.autoConnectCloud().catch(() => undefined);
      }
    }

    if (includeSelf && method === "libroom.book" && authed) {
      const self = runtime.runtime.info.getLibRoomAccNo();
      if (!Number.isSafeInteger(self) || self <= 0) {
        return { httpStatus: 200, payload: { ok: false, code: "LIBROOM_MEMBER_REQUIRED" } };
      }
      const members = Array.isArray(argList[3]) ? argList[3] : [];
      argList[3] = [...new Set([self, ...members])];
    }

    const boundedMs = Math.max(1500, Math.min(90_000, timeoutMs));
    const execOnce = async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), boundedMs);
      try {
        const req = { operation: method, args: argList, deadlineUnixMs: Date.now() + boundedMs };
        if (meta.mutation && confirm === true) req.confirm = true;
        return await runtime.call(req, { source: "local", signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let value;
      try {
        value = await execOnce();
      } catch (firstErr) {
        const rawMsg = String(firstErr?.message ?? "");
        if (!meta.mutation && authed && method.startsWith("gitlab.") && /Please login|401/i.test(rawMsg)) {
          if (await runtime.ensureGitlab(true).catch(() => false)) {
            value = await execOnce();
          } else {
            throw firstErr;
          }
        } else if (!meta.mutation && authed && /^visit\.(reports|form|catalog)$/.test(method) &&
          /VISIT_LOGIN_REQUIRED|登录状态已失效|401/.test(rawMsg)) {
          if (!(await runtime.ensureVisit(true).catch(() => null))?.ok) throw firstErr;
          value = await execOnce();
        } else if (!meta.mutation && authed && method.startsWith("learn.") && /LEARN_|SESSION/i.test(rawMsg)) {
          if (await runtime.ensureLearn(true).catch(() => false)) {
            value = await execOnce();
          } else {
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }
      if (meta.mutation && /^(cloud|mail|caldav|exthw|visit|learn|cal)\./.test(method)) {
        invalidateSnapshot();
      }
      return { httpStatus: 200, payload: { ok: true, value } };
    } catch (e) {
      return { httpStatus: 200, payload: sanitizeError(e, "OPERATION_FAILED", runtime.hasCredentials()) };
    }
  }

  async function callValue(method, args = [], timeoutMs = CALL_TIMEOUT_MS) {
    const r = await invokeOp(method, args, timeoutMs, false);
    return r.payload;
  }

  async function submitHomework(body) {
    const homeworkId = typeof body?.homeworkId === "string" ? body.homeworkId.trim() : "";
    if (!homeworkId) return { ok: false, code: "HOMEWORK_ID_REQUIRED" };
    const remove = body.remove === true;
    const content = typeof body.content === "string" ? body.content : "";
    if (remove && (body.file || content.trim())) return { ok: false, code: "HOMEWORK_REMOVE_CONFLICT" };
    const file = body.file?.base64 ? {
      name: String(body.file.name || "attachment"),
      mime: typeof body.file.mime === "string" ? body.file.mime : undefined,
      bytes: decodeBase64File(body.file.base64),
    } : null;
    const result = await runtime.submitHomework(homeworkId, { content, file, remove });
    if (!result?.ok) return { ok: false,
      code: /请上传附件/.test(result?.msg ?? "") ? "HOMEWORK_ATTACHMENT_REQUIRED" : "SUBMIT_FAILED" };
    invalidateSnapshot();
    return { ok: true };
  }

  async function buildSnapshot() {
    const session = normalizeSession(runtime.auth.status());
    if (!session.authenticated) {
      return { ok: false, stage: "session", code: "SESSION_NOT_READY", session };
    }

    const errors = {};
    const take = async (key, method, args, fallback, timeoutMs = CALL_TIMEOUT_MS) => {
      const r = await callValue(method, args, timeoutMs);
      if (!r.ok) {
        errors[key] = r.code;
        return fallback;
      }
      return r.value;
    };

    const today = new Date();
    const shift = (days) => {
      const d = new Date(today);
      d.setDate(d.getDate() + days);
      return ymd(d);
    };

    const overview = Promise.all([
      take("user", "user.info", [], null, 15_000),
      take("schedule", "info.schedule", [shift(-7), shift(14)], [], 20_000),
      (async () => {
        const card = await take("card", "card.info", [], null, 8_000);
        const transactions = card ? await take("transactions", "card.transactions", [shift(-30), shift(0)], [], 8_000) : [];
        return { card, transactions };
      })(),
      (async () => {
        const [status, repos] = await Promise.all([
          take("cloud", "cloud.status", [], { configured: false }, 8_000),
          take("repos", "cloud.repos", [], [], 8_000),
        ]);
        const repoList = rowsOf(repos);
        const listed = repoList.find(r => r?.id && !/^(?:oh|onethu|pilotthu)(?:$|[-_\s])/i.test(String(r.name ?? "").trim())) ?? repoList[0];
        const entries = status?.configured && listed?.id
          ? rowsOf(await take("cloudList", "cloud.list", [String(listed.id), "/"], [], 5_000)) : [];
        return {
          status: { configured: status?.configured === true },
          repos: repoList.map(r => ({ id: r?.id, name: r?.name, size: r?.size, mtime: r?.mtime, isVirtual: r?.isVirtual === true })),
          listedRepoId: listed?.id ? String(listed.id) : null,
          entries,
        };
      })(),
    ]);

    await runtime.ensureLearn().catch(() => false);
    const semester = await take("semester", "learn.currentSemester", [], null, 15_000);
    const courseArgs = semester?.id ? [semester.id] : [];
    const courses = rowsOf(await take("courses", "learn.courses", courseArgs, [], 15_000));
    if (courses.length > 0 && errors.semester) delete errors.semester;

    const homework = {};
    const files = {};
    for (let i = 0; i < courses.length; i += 4) {
      await Promise.all(
        courses.slice(i, i + 4).map(async (c) => {
          const [hw, fl] = await Promise.all([
            take(`homework:${c.id}`, "learn.homework", [c.id], []),
            take(`files:${c.id}`, "learn.files", [c.id], []),
          ]);
          homework[c.id] = rowsOf(hw);
          files[c.id] = rowsOf(fl);
        }),
      );
    }

    const details = {};
    const pending = Object.entries(homework).flatMap(([courseId, rows]) =>
      rows.filter((r) => r && !r.submitted).map((row) => ({ courseId, row, at: timeOf(row.deadline) })),
    );
    const now = Date.now();
    const urgent = [
      ...pending.filter((p) => p.at >= now).sort((a, b) => a.at - b.at),
      ...pending.filter((p) => p.at < now).sort((a, b) => b.at - a.at),
    ].slice(0, 3);
    await Promise.all(
      urgent.map(async ({ courseId, row }) => {
        const args = [courseId, row.id];
        if (typeof row.baseId === "string" && row.baseId) args.push(row.baseId);
        const r = await callValue("learn.homeworkDetail", args, 4_000);
        if (r.ok) details[`${courseId}:${row.id}`] = r.value;
        else errors[`detail:${courseId}:${row.id}`] = r.code;
      }),
    );

    const [user, schedule, { card, transactions }, cloud] = await overview;

    return {
      ok: true,
      fetchedAt: Date.now(),
      session,
      hasCredentials: runtime.hasCredentials(),
      warmup: runtime.warmupStatus(),
      errors,
      user,
      semester,
      courses,
      homework,
      files,
      details,
      card:
        card && typeof card === "object"
          ? { balance: card.balance, cardStatus: card.cardStatus, lastTransactionTimestamp: card.lastTransactionTimestamp }
          : null,
      transactions: rowsOf(transactions),
      schedule: rowsOf(schedule),
      cloud,
    };
  }

  function getSnapshot(fresh) {
    if (!fresh && snapshotCache && Date.now() - snapshotCache.at < snapshotCache.ttl) {
      return Promise.resolve(snapshotCache.payload);
    }
    const revision = snapshotRevision;
    const ownerEpoch = runtime.runtime.epoch();
    if (snapshotInflight?.revision === revision && snapshotInflight.ownerEpoch === ownerEpoch) return snapshotInflight.promise;
    const promise = buildSnapshot()
      .then((payload) => {
        if (runtime.runtime.epoch() !== ownerEpoch) {
          return { ok: false, stage: "session", code: "AUTH_SESSION_CHANGED", session: normalizeSession(runtime.auth.status()) };
        }
        if (payload?.ok && snapshotRevision === revision) {
          const hasCourses = !payload.errors?.courses && (payload.courses?.length ?? 0) > 0;
          if (hasCourses) {
            lastGoodLearn = {
              semester: payload.semester,
              courses: payload.courses,
              homework: payload.homework,
              files: payload.files,
              details: payload.details,
            };
          } else if (payload.errors?.courses && lastGoodLearn) {
            payload = { ...payload, ...lastGoodLearn, staleLearn: true };
          }
          snapshotCache = { at: Date.now(), ttl: hasCourses ? SNAPSHOT_TTL_MS : PARTIAL_TTL_MS, payload };
        }
        return payload;
      })
      .finally(() => {
        if (snapshotInflight?.promise === promise) snapshotInflight = null;
      });
    snapshotInflight = { revision, ownerEpoch, promise };
    return promise;
  }

  async function getIntegrationsSummary() {
    const session = normalizeSession(runtime.auth.status());
    const hasCredentials = runtime.hasCredentials();
    if (!session.authenticated) {
      return {
        ok: true,
        authenticated: false,
        hasCredentials: false,
        cloud: { configured: false, account: null },
        mail: { configured: false, email: null },
        exthw: { configured: false, sources: [], itemCount: 0 },
        services: {},
      };
    }

    const [cloudR, mailR, exthwR, sources] = await Promise.all([
      callValue("cloud.status", [], 8000),
      callValue("mail.status", [], 8000),
      callValue("exthw.snapshot", [], 8000),
      runtime.configuredExternalSources(),
    ]);

    const exthwVal = exthwR.ok && exthwR.value && typeof exthwR.value === "object" ? exthwR.value : {};
    const itemList = Array.isArray(exthwVal.items) ? exthwVal.items : [];

    return {
      ok: true,
      authenticated: true,
      hasCredentials,
      cloud: {
        configured: cloudR.ok && cloudR.value?.configured === true,
        account: cloudR.ok && typeof cloudR.value?.account === "string" ? cloudR.value.account : null,
      },
      mail: {
        configured: mailR.ok && mailR.value?.configured === true,
        email: mailR.ok && typeof mailR.value?.email === "string" ? mailR.value.email : null,
      },
      exthw: {
        configured: sources.length > 0,
        sources,
        itemCount: itemList.length,
      },
      services: runtime.warmupStatus().services,
    };
  }

  async function integrationLogin(body) {
    const owner = runtime.username();
    const epoch = runtime.runtime.epoch();
    const fail = (code) => ({ ok: false, code });
    if (!owner || !normalizeSession(runtime.auth.status()).authenticated) return fail("AUTH_REQUIRED");
    if (body?.confirm !== true) return fail("CONFIRMATION_REQUIRED");
    const current = () => runtime.username() === owner && runtime.runtime.epoch() === epoch &&
      normalizeSession(runtime.auth.status()).authenticated;
    const source = typeof body.source === "string" ? body.source : "";
    const action = typeof body.action === "string" ? body.action : "";
    const persist = async (op, args) => {
      if (!current()) return fail("AUTH_SESSION_CHANGED");
      const result = await invokeOp(op, args, 20_000, true);
      return result.payload.ok ? { ok: true } : fail(result.payload.code ?? "INTEGRATION_SAVE_FAILED");
    };
    try {
      if (source === "cloud" && action === "web") {
        if (typeof body.cookie !== "string" || !body.cookie || body.cookie.length > 16384 || /[\x00-\x1f\x7f]/.test(body.cookie)) {
          return fail("CLOUD_WEB_SESSION_REQUIRED");
        }
        return await persist("cloud.configure", [await runtime.cloudTokenFromWebSession(body.cookie)]);
      }
      if (source === "yuketang" && action === "web") {
        if (typeof body.cookie !== "string" || !body.cookie || body.cookie.length > 16384 || /[\x00-\x1f\x7f]/.test(body.cookie)) {
          return fail("YUKETANG_WEB_SESSION_REQUIRED");
        }
        return await persist("exthw.configure", [source, { cookie: runtime.normalizeRainCookie(body.cookie) }]);
      }
      if (source === "yuketang" && action === "qr-start") {
        const now = Date.now();
        for (const [id, item] of pendingRainLogin) {
          if (item.expires <= now || item.owner === owner) pendingRainLogin.delete(id);
        }
        if (pendingRainLogin.size >= 8) return fail("YUKETANG_QR_LIMIT");
        const qr = await yuketangQrStart(fetch, { signal: AbortSignal.timeout(12_000) });
        if (!current()) return fail("AUTH_SESSION_CHANGED");
        const id = crypto.randomUUID();
        pendingRainLogin.set(id, { owner, epoch, token: qr.token, expires: qr.expireAt, busy: false });
        return { ok: true, id, qrContent: qr.qrContent, expires: qr.expireAt };
      }
      if (source === "yuketang" && ["qr-poll", "qr-cancel"].includes(action)) {
        const pending = pendingRainLogin.get(body.id);
        if (!pending || pending.owner !== owner || pending.epoch !== epoch) return { ok: true, state: "expired" };
        if (action === "qr-cancel" || pending.expires <= Date.now()) {
          pendingRainLogin.delete(body.id);
          return { ok: true, state: "expired" };
        }
        if (pending.busy) return { ok: true, state: "waiting" };
        pending.busy = true;
        let result;
        try { result = await yuketangQrPoll(fetch, pending.token, { timeoutMs: 12_000 }); }
        finally { pending.busy = false; }
        if (pendingRainLogin.get(body.id) !== pending) return { ok: true, state: "expired" };
        if (!result.done) return { ok: true, state: "waiting" };
        pendingRainLogin.delete(body.id);
        if (!result.cookie) return fail("YUKETANG_QR_SESSION_MISSING");
        const saved = await persist("exthw.configure", [source, { cookie: result.cookie }]);
        return saved.ok ? { ok: true, state: "ready" } : saved;
      }
      const allowCampus = source === "tuoj" || source === "tuojClassic";
      const passwordSources = ["tuoj", "tuojClassic", "dsa", "tyche"];
      if (action === "campus" && allowCampus) {
        const login = await runtime.loginJudge(source, action);
        return await persist("exthw.configure", [source, { cookie: login.cookie }]);
      }
      if (action === "password" && passwordSources.includes(source)) {
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!username || username.length > 254 || !password || password.length > 1024) return fail("OJ_LOGIN_INPUT_REQUIRED");
        const login = await runtime.loginJudge(source, action, username, password);
        return await persist("exthw.configure", [source, { cookie: login.cookie, username }]);
      }
      return fail("INTEGRATION_LOGIN_METHOD_INVALID");
    } catch (error) {
      const known = /^(?:CLOUD_WEB_[A-Z_]+|YUKETANG_WEB_[A-Z_]+)$/.test(error?.message ?? "") ? error.message : null;
      return fail(known ?? (source === "cloud" ? "CLOUD_WEB_LOGIN_FAILED" : source === "yuketang" ? "YUKETANG_LOGIN_FAILED" : "OJ_LOGIN_FAILED"));
    }
  }

  async function handleAuthControl(body) {
    const action = typeof body?.action === "string" ? body.action.trim() : "";
    try {
      if (action === "status") {
        return {
          status: 200,
          payload: {
            ok: true,
            hasCredentials: runtime.hasCredentials(),
            warmup: runtime.warmupStatus(),
            session: normalizeSession(runtime.auth.status()),
          },
        };
      }
      if (action === "restore") {
        const value = await recovery.restore(body?.verify === true);
        return {
          status: 200,
          payload: { ok: true, value, hasCredentials: runtime.hasCredentials(), session: normalizeSession(runtime.auth.status()) },
        };
      }
      if (action === "login") {
        const username = typeof body?.username === "string" ? body.username.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        const trustDevice = body?.trustDevice !== false;
        const remember = body?.rememberCredentials !== false;
        if (!username || !password) {
          return { status: 400, payload: { ok: false, code: "AUTH_INVALID_CREDENTIALS", message: "请输入学号和密码" } };
        }
        invalidateSnapshot();
        lastGoodLearn = null;
        pendingLoginCred = { username, password, remember };
        const value = await runtime.auth.login({ username, password, trustDevice });
        const normVal = normalizeSession(value);
        if (normVal.authenticated) {
          await finalizeAuthenticatedLogin();
        }
        return {
          status: 200,
          payload: {
            ok: true,
            value: normVal,
            hasCredentials: runtime.hasCredentials(),
            warmup: runtime.warmupStatus(),
            session: normalizeSession(runtime.auth.status()),
          },
        };
      }
      if (action === "choose") {
        const type = String(body?.type ?? "").trim();
        const value = await runtime.auth.twoFactor.chooseMethod(type);
        const normVal = normalizeSession(value);
        if (normVal.authenticated) await finalizeAuthenticatedLogin();
        return { status: 200, payload: { ok: true, value: normVal, session: normalizeSession(runtime.auth.status()) } };
      }
      if (action === "send") {
        const type = String(body?.type ?? "").trim();
        const value = await runtime.auth.twoFactor.sendCode(type);
        return { status: 200, payload: { ok: true, value, session: normalizeSession(runtime.auth.status()) } };
      }
      if (action === "verify") {
        const type = String(body?.type ?? "").trim();
        const code = String(body?.code ?? "").trim();
        const trustDevice = body?.trustDevice !== false;
        const remember = body?.rememberCredentials;
        if (!code) {
          return { status: 400, payload: { ok: false, code: "AUTH_CODE_REQUIRED", message: "请输入验证码" } };
        }
        const value = await runtime.auth.twoFactor.verify(type, code, trustDevice);
        const normVal = normalizeSession(value);
        if (normVal.authenticated) {
          if (typeof remember === "boolean") {
            if (pendingLoginCred) pendingLoginCred.remember = remember;
            else if (!remember) await credVault.remove(runtime.username()).catch(() => undefined);
          }
          await finalizeAuthenticatedLogin();
        }
        return {
          status: 200,
          payload: {
            ok: true,
            value: normVal,
            hasCredentials: runtime.hasCredentials(),
            warmup: runtime.warmupStatus(),
            session: normalizeSession(runtime.auth.status()),
          },
        };
      }
      if (action === "cancel") {
        pendingLoginCred = null;
        const value = await runtime.auth.twoFactor.cancel();
        return { status: 200, payload: { ok: true, value: normalizeSession(value), session: normalizeSession(runtime.auth.status()) } };
      }
      if (action === "logout") {
        if (body?.confirm !== true) {
          return { status: 400, payload: { ok: false, code: "CONFIRMATION_REQUIRED", message: "退出登录需要确认" } };
        }
        pendingLoginCred = null;
        const prevUser = runtime.username();
        if (prevUser) await credVault.remove(prevUser).catch(() => undefined);
        recovery.clearRetry();
        runtime.clearCredentials();
        invalidateSnapshot();
        lastGoodLearn = null;
        const value = await runtime.auth.logout();
        return { status: 200, payload: { ok: true, value: normalizeSession(value), session: normalizeSession(runtime.auth.status()) } };
      }
      return { status: 400, payload: { ok: false, code: "AUTH_BAD_ACTION", message: "不支持的登录动作" } };
    } catch (e) {
      if (action === "login") pendingLoginCred = null;
      return {
        status: 200,
        payload: { ...sanitizeError(e, "AUTH_FAILED", runtime.hasCredentials()), session: normalizeSession(runtime.auth.status()) },
      };
    }
  }

  async function handleGatewayControl(body) {
    const action = typeof body?.action === "string" ? body.action.trim() : "status";
    if (!ALLOWED_GATEWAY_ACTIONS.has(action)) {
      return { status: 403, payload: { ok: false, code: "GATEWAY_ACTION_NOT_ALLOWED", message: "该网关操作被安全策略禁止" } };
    }
    const readOnly = action === "status" || action === "sites";
    if (!readOnly && body?.confirm !== true) {
      return { status: 400, payload: { ok: false, code: "CONFIRMATION_REQUIRED", message: "网关变更操作需要用户确认" } };
    }
    try {
      const safeInput = { ...body, action };
      delete safeInput.expectedAccount;
      delete safeInput.expectedEpoch;
      const value = await runtime.campusGateway.control(safeInput);
      return { status: 200, payload: { ok: true, value } };
    } catch (e) {
      return { status: 200, payload: sanitizeError(e, "GATEWAY_FAILED", runtime.hasCredentials()) };
    }
  }

  async function callMadModelChat(rawBody, timeoutMs = 15_000) {
    const b = rawBody && typeof rawBody === "object" ? rawBody : {};
    const messages = Array.isArray(b.messages) ? b.messages : [];
    const model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : "qwen3.8-27b";
    const req = {
      model,
      messages,
      temperature: typeof b.temperature === "number" ? b.temperature : 0.1,
      max_tokens: typeof b.max_tokens === "number" ? b.max_tokens : 180,
      enable_thinking: b.enable_thinking === true,
    };
    return callValue("madmodel.chat", [req], Math.max(4000, Math.min(30_000, timeoutMs)));
  }

  async function discoverLocalModels() {
    const probes = [
      {
        name: "LM Studio",
        endpoint: "http://127.0.0.1:1234/v1",
        url: "http://127.0.0.1:1234/api/v0/models",
        fallbackUrl: "http://127.0.0.1:1234/v1/models",
        kind: "lmstudio",
      },
      { name: "Ollama", endpoint: "http://127.0.0.1:11434/v1", url: "http://127.0.0.1:11434/api/tags", kind: "ollama" },
      { name: "llama.cpp", endpoint: "http://127.0.0.1:8080/v1", url: "http://127.0.0.1:8080/v1/models", kind: "openai" },
    ];
    const stateRank = (s) => (s === "loaded" ? 0 : s === "loading" ? 1 : 2);
    const results = await Promise.all(
      probes.map(async (p) => {
        try {
          let res = await loopbackRequest(new URL(p.url), "GET", { Accept: "application/json" }, null, 900);
          let kind = p.kind;
          if ((res.status < 200 || res.status >= 300) && p.fallbackUrl) {
            res = await loopbackRequest(new URL(p.fallbackUrl), "GET", { Accept: "application/json" }, null, 900);
            kind = "openai";
          }
          if (res.status < 200 || res.status >= 300) return null;
          const json = JSON.parse(res.text);
          let models;
          if (kind === "lmstudio" && Array.isArray(json?.data)) {
            models = [...json.data]
              .filter((m) => m && typeof m.id === "string" && m.id.trim())
              .sort((a, b) => stateRank(a.state) - stateRank(b.state))
              .map((m) => ({
                id: m.id.trim(),
                role: m.type === "embeddings" || /embed|bge-|e5-|rerank/i.test(m.id) ? "embedding" : "chat",
                loaded: m.state === "loaded",
              }));
          } else {
            const ids =
              kind === "ollama"
                ? Array.isArray(json?.models)
                  ? json.models.map((m) => String(m?.name ?? "").trim())
                  : []
                : Array.isArray(json?.data)
                  ? json.data.map((m) => String(m?.id ?? "").trim())
                  : [];
            models = ids.filter(Boolean).map((id) => ({
              id,
              role: /embed|bge-|e5-|rerank/i.test(id) ? "embedding" : "chat",
            }));
          }
          return { name: p.name, endpoint: p.endpoint, models };
        } catch {
          return null;
        }
      }),
    );

    const madServer = await (async () => {
      try {
        const st = normalizeSession(runtime.auth.status());
        if (!st.authenticated) return null;
        const mr = await callValue("madmodel.models", [false], 2500);
        const rows =
          mr.ok && Array.isArray(mr.value) && mr.value.length > 0
            ? mr.value.map((m) => String(m?.id ?? "").trim()).filter(Boolean)
            : ["qwen3.8-27b", "DeepSeek-V4.1-Flash", "DeepSeek-R1-W8A8"];
        const ordered = rows.includes("qwen3.8-27b") ? ["qwen3.8-27b", ...rows.filter((x) => x !== "qwen3.8-27b")] : rows;
        return {
          name: "清华 MadModel",
          endpoint: "pilotthu://madmodel",
          models: ordered.map((id, idx) => ({ id, role: "chat", loaded: idx === 0 })),
        };
      } catch {
        return null;
      }
    })();

    return { ok: true, servers: [...(madServer ? [madServer] : []), ...results.filter(Boolean)] };
  }

  async function dispatchModelCall(urlObj, isLoopback, isLmChat, format, headers, rawPayload, timeoutMs) {
    if (isLmChat) {
      try {
        const stRes = await loopbackRequest(new URL("http://127.0.0.1:1234/api/v0/models"), "GET", { Accept: "application/json" }, null, 500);
        if (stRes.status >= 200 && stRes.status < 300) {
          const list = JSON.parse(stRes.text)?.data ?? [];
          const chats = list.filter((m) => m && m.type !== "embeddings" && typeof m.id === "string");
          const loaded = chats.find((m) => m.state === "loaded");
          const loading = chats.find((m) => m.state === "loading");
          if (!loaded) return { status: 200, payload: { ok: false, code: loading ? "MODEL_LOADING" : "MODEL_NOT_LOADED" } };
          const reqId = typeof rawPayload.model === "string" ? rawPayload.model.trim() : "";
          if (!reqId || !chats.some((m) => m.id === reqId && m.state === "loaded")) rawPayload.model = loaded.id;
        }
      } catch {
        /* ignore */
      }
    }
    const injectedNoThink =
      isLoopback &&
      format === "openai-completions" &&
      urlObj.pathname.endsWith("/chat/completions") &&
      !("reasoning_effort" in rawPayload);
    if (injectedNoThink) rawPayload.reasoning_effort = "none";
    const bodyText = JSON.stringify(rawPayload);
    const socketTimeout = isLmChat ? Math.max(timeoutMs, 15_000) : timeoutMs;
    try {
      let status = 0;
      let text = "";
      if (isLoopback) {
        headers["Content-Length"] = String(Buffer.byteLength(bodyText, "utf8"));
        let r = await loopbackRequest(urlObj, "POST", headers, bodyText, socketTimeout);
        if (r.status === 400 && injectedNoThink) {
          delete rawPayload.reasoning_effort;
          const fallbackText = JSON.stringify(rawPayload);
          headers["Content-Length"] = String(Buffer.byteLength(fallbackText, "utf8"));
          r = await loopbackRequest(urlObj, "POST", headers, fallbackText, socketTimeout);
        }
        status = r.status;
        text = r.text;
      } else {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetch(urlObj.toString(), { method: "POST", headers, body: bodyText, signal: ctrl.signal });
          status = res.status;
          text = await res.text();
        } finally {
          clearTimeout(timer);
        }
      }
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* ignore */
      }
      if (status >= 200 && status < 300 && parsed !== null) return { status: 200, payload: { ok: true, value: parsed } };
      return { status: 200, payload: { ok: false, code: `UPSTREAM_${status || "ERR"}` } };
    } catch {
      return { status: 200, payload: { ok: false, code: "MODEL_UNREACHABLE" } };
    }
  }

  async function proxyModelCall(body) {
    const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
    const format = typeof body?.format === "string" ? body.format : "openai-completions";
    const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
    const timeoutMs = Math.min(30_000, Math.max(1500, Number(body?.timeoutMs) || 8000));
    if (rawUrl.startsWith("pilotthu://madmodel") || rawUrl.startsWith("pilot://madmodel") || rawUrl.startsWith("onethu://madmodel")) {
      const r = await callMadModelChat(body?.body, timeoutMs);
      return { status: 200, payload: r.ok ? { ok: true, value: r.value } : { ok: false, code: r.code, message: r.message } };
    }
    let urlObj;
    try {
      urlObj = new URL(rawUrl);
    } catch {
      return { status: 400, payload: { ok: false, code: "MODEL_BAD_URL" } };
    }
    if (urlObj.protocol !== "http:" && urlObj.protocol !== "https:") {
      return { status: 400, payload: { ok: false, code: "MODEL_BAD_SCHEME" } };
    }
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if (format === "anthropic-messages") {
      headers["anthropic-version"] = "2023-06-01";
      if (apiKey) headers["x-api-key"] = apiKey;
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const rawPayload = body?.body && typeof body.body === "object" && !Array.isArray(body.body) ? { ...body.body } : {};
    const isLoopback = urlObj.protocol === "http:" && LOOPBACK_HOSTS.has(urlObj.hostname.toLowerCase());
    const isLmChat = isLoopback && urlObj.port === "1234" && format === "openai-completions" && urlObj.pathname.endsWith("/chat/completions");
    if (isLmChat) {
      return runSerializedLmChat(() => dispatchModelCall(urlObj, isLoopback, true, format, headers, rawPayload, timeoutMs));
    }
    return dispatchModelCall(urlObj, isLoopback, false, format, headers, rawPayload, timeoutMs);
  }

  async function serveStatic(req, res, pathname) {
    if (!staticRoot || (req.method !== "GET" && req.method !== "HEAD")) {
      sendJson(res, 404, { ok: false, code: "NOT_FOUND" });
      return;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      sendJson(res, 400, { ok: false, code: "BAD_PATH" });
      return;
    }
    if (decoded.includes("\0")) {
      sendJson(res, 400, { ok: false, code: "BAD_PATH" });
      return;
    }
    const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
    const candidate = path.resolve(staticRoot, rel);
    if (candidate !== staticRoot && !candidate.startsWith(staticRoot + path.sep)) {
      sendJson(res, 403, { ok: false, code: "FORBIDDEN_PATH" });
      return;
    }
    let target = candidate;
    try {
      const real = await realpath(candidate);
      if (real !== staticRoot && !real.startsWith(staticRoot + path.sep)) {
        sendJson(res, 403, { ok: false, code: "FORBIDDEN_PATH" });
        return;
      }
      const st = await stat(real);
      target = st.isDirectory() ? path.join(real, "index.html") : real;
    } catch {
      if (!path.extname(rel)) target = path.join(staticRoot, "index.html");
      else {
        sendJson(res, 404, { ok: false, code: "NOT_FOUND" });
        return;
      }
    }
    try {
      const buf = await readFile(target);
      const ext = path.extname(target).toLowerCase();
      setSecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
      res.setHeader("Content-Length", String(buf.length));
      if (req.method === "HEAD") res.end();
      else res.end(buf);
    } catch {
      sendJson(res, 404, { ok: false, code: "NOT_FOUND" });
    }
  }

  async function serveFrontend(req, res, url) {
    if (!opts.vitePort || (req.method !== "GET" && req.method !== "HEAD")) {
      return serveStatic(req, res, url.pathname);
    }
    if (!isAuthorized(req)) {
      sendJson(res, 401, { ok: false, code: "UNAUTHORIZED" });
      return;
    }
    const target = new URL(`http://127.0.0.1:${opts.vitePort}`);
    target.pathname = url.pathname;
    target.search = url.search;
    try {
      const frontend = await fetch(target, {
        method: req.method,
        headers: { Accept: req.headers.accept ?? "*/*" },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      const body = req.method === "HEAD" ? undefined : Buffer.from(await frontend.arrayBuffer());
      setSecurityHeaders(res);
      res.statusCode = frontend.status;
      res.setHeader("Content-Type", frontend.headers.get("content-type") ?? "application/octet-stream");
      res.end(body);
    } catch {
      await serveStatic(req, res, url.pathname);
    }
  }

  let boundPort = 0;

  function validHost(req) {
    const host = String(req.headers.host ?? "").trim().toLowerCase();
    return host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}`;
  }

  function validOrigin(req) {
    const fetchSite = String(req.headers["sec-fetch-site"] ?? "").trim().toLowerCase();
    if (fetchSite === "cross-site") return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    const norm = String(origin).trim().toLowerCase();
    if (norm === `http://127.0.0.1:${boundPort}` || norm === `http://localhost:${boundPort}`) return true;
    if (opts.dev && (norm === "http://127.0.0.1:17420" || norm === "http://localhost:17420")) return true;
    return false;
  }

  function isAuthorized(req) {
    const headerToken = typeof req.headers["x-pilot-token"] === "string" ? req.headers["x-pilot-token"].trim() : "";
    if (headerToken && safeEqual(headerToken, sessionToken)) return true;
    const cookies = parseCookies(req.headers.cookie);
    return typeof cookies.pilot_sid === "string" && safeEqual(cookies.pilot_sid, sessionToken);
  }

  async function readJsonBody(req, res, limit = 512 * 1024) {
    try {
      const text = await readBody(req, limit);
      if (!text.trim()) return {};
      return JSON.parse(text);
    } catch (e) {
      const code = e?.code === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "BRIDGE_BAD_JSON";
      sendJson(res, code === "BODY_TOO_LARGE" ? 413 : 400, { ok: false, code });
      return null;
    }
  }

  const commandBridge = await createCommandBridge({
    dataDir: opts.dataDir, runtime, version: VERSION,
    operations: () => getOperations().list, invoke: invokeOp, auth: handleAuthControl, gateway: handleGatewayControl,
    learnSubmit: submitHomework, decodeFile: decodeBase64File, invalidateSnapshot, readBody, sendJson,
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      if (!validHost(req)) {
        sendJson(res, 403, { ok: false, code: "FORBIDDEN_HOST" });
        return;
      }

      const url = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);
      const { pathname } = url;

      if (req.method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "pilotthu", version: VERSION, sdk: PILOT_SDK_ATTRIBUTION, standalone: true });
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/boot") {
        const nonce = url.searchParams.get("nonce") ?? "";
        if (bootNonceUsed || !nonce || !safeEqual(nonce, bootNonce)) {
          sendJson(res, 403, { ok: false, code: "INVALID_BOOT_NONCE" });
          return;
        }
        bootNonceUsed = true;
        setSecurityHeaders(res);
        res.statusCode = 302;
        res.setHeader("Set-Cookie", `pilot_sid=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`);
        res.setHeader("Location", "/");
        res.end();
        return;
      }

      if (!pathname.startsWith("/__pilot/")) {
        await serveFrontend(req, res, url);
        return;
      }

      if (!validOrigin(req)) {
        sendJson(res, 403, { ok: false, code: "FORBIDDEN_ORIGIN" });
        return;
      }

      if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, code: "UNAUTHORIZED" });
        return;
      }

      /* ── Core session & status ── */
      if (req.method === "GET" && pathname === "/__pilot/real/status") {
        sendJson(res, 200, {
          ok: true,
          standalone: true,
          version: VERSION,
          sdk: PILOT_SDK_ATTRIBUTION,
          session: normalizeSession(runtime.auth.status()),
          hasCredentials: runtime.hasCredentials(),
          warmup: runtime.warmupStatus(),
          dataDir: opts.dataDir,
          dataDirName: path.basename(opts.dataDir),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/real/auth") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const action = typeof body?.action === "string" ? body.action.trim() : "";
        const r = ["status", "restore"].includes(action)
          ? await handleAuthControl(body)
          : await recovery.exclusive(() => handleAuthControl(body));
        sendJson(res, r.status, r.payload);
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/real/warmup") {
        const warmup = await runtime.autoRoamAll();
        invalidateSnapshot();
        sendJson(res, 200, { ok: true, warmup });
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/real/snapshot") {
        sendJson(res, 200, await getSnapshot(url.searchParams.has("fresh")));
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/real/academic-calendar") {
        if (!normalizeSession(runtime.auth.status()).authenticated) {
          sendJson(res, 401, { ok: false, code: "SCHOOL_SESSION_REQUIRED" });
          return;
        }
        try {
          sendJson(res, 200, { ok: true, value: await runtime.getAcademicCalendar() });
        } catch (error) {
          sendJson(res, 502, sanitizeError(error, "CALENDAR_UNAVAILABLE", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/real/commands") {
        sendJson(res, 200, { ok: true, sdk: PILOT_SDK_ATTRIBUTION, operations: [...commandBridge.catalog().values()] });
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/library/map") {
        const area = url.searchParams.get("area") ?? "";
        const kind = url.searchParams.get("kind") ?? "";
        if (!/^[1-9][0-9]{0,9}$/.test(area) || !["floor", "seat-free"].includes(kind)) {
          sendJson(res, 400, { ok: false, code: "LIBRARY_MAP_INVALID" });
          return;
        }
        if (!normalizeSession(runtime.auth.status()).authenticated) {
          sendJson(res, 401, { ok: false, code: "SCHOOL_SESSION_REQUIRED" });
          return;
        }
        try {
          const image = await runtime.runtime.http.request(
            `https://seat.lib.tsinghua.edu.cn/Public/home/images/web/area/${area}/${kind}.jpg`,
            { signal: AbortSignal.timeout(12_000) },
          );
          const mime = image.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
          if (!image.ok || !["image/jpeg", "image/png"].includes(mime)) {
            await image.body?.cancel();
            sendJson(res, 404, { ok: false, code: "LIBRARY_MAP_UNAVAILABLE" });
            return;
          }
          sendBinary(res, Buffer.from(await image.arrayBuffer()), `${kind}.${mime === "image/png" ? "png" : "jpg"}`, mime, false);
        } catch (error) {
          sendJson(res, 502, sanitizeError(error, "LIBRARY_MAP_UNAVAILABLE", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/real/call") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const method = typeof body?.method === "string" ? body.method : "";
        const args = Array.isArray(body?.args) ? body.args : [];
        const confirm = body?.confirm === true;
        if (commandBridge.hasExtra(method)) {
          sendJson(res, 200, await commandBridge.callExtra(method, args, confirm));
        } else {
          const r = await invokeOp(method, args, CALL_TIMEOUT_MS, confirm, body?.includeSelf === true);
          sendJson(res, r.httpStatus, r.payload);
        }
        return;
      }

      if (pathname === "/__pilot/command/settings" && (req.method === "GET" || req.method === "POST")) {
        const body = req.method === "POST" ? await readJsonBody(req, res) : undefined;
        if (body !== null) sendJson(res, 200, await commandBridge.settings(body));
        return;
      }
      if (pathname === "/__pilot/command/trace" && (req.method === "GET" || req.method === "PUT")) {
        const body = req.method === "PUT" ? await readJsonBody(req, res) : undefined;
        if (body !== null) sendJson(res, 200, await commandBridge.updateTrace(body));
        return;
      }

      if (pathname === "/__pilot/brain/sync" && req.method === "GET") {
        sendJson(res, 200, await learningSync.status());
        return;
      }
      if (pathname === "/__pilot/brain/sync" && req.method === "POST") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        sendJson(res, 200, await learningSync.run(body));
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/real/integrations") {
        sendJson(res, 200, await getIntegrationsSummary());
        return;
      }
      if (req.method === "POST" && pathname === "/__pilot/real/integrations/login") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        sendJson(res, 200, await integrationLogin(body));
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/real/gateway") {
        const r = await handleGatewayControl({ action: "status" });
        sendJson(res, r.status, r.payload);
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/real/gateway") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const r = await handleGatewayControl(body);
        sendJson(res, r.status, r.payload);
        return;
      }

      /* ── Authenticated binary file preview & download streams ── */
      if (req.method === "GET" && pathname === "/__pilot/file/learn") {
        try {
          const courseId = (url.searchParams.get("courseId") ?? "").trim();
          const fileId = (url.searchParams.get("fileId") ?? "").trim();
          const homeworkId = (url.searchParams.get("homeworkId") ?? "").trim();
          const baseId = (url.searchParams.get("baseId") ?? "").trim() || undefined;
          const noticeId = (url.searchParams.get("noticeId") ?? "").trim();
          const resourceId = (url.searchParams.get("resourceId") ?? "").trim();
          let name = (url.searchParams.get("name") ?? "").trim();
          const download = url.searchParams.get("download") === "1";

          let resolveFile;
          if (courseId && fileId) resolveFile = () => runtime.getCourseFileDownloadUrl(courseId, fileId);
          else if (courseId && homeworkId && resourceId) resolveFile = () => runtime.getHomeworkDownloadUrl(courseId, homeworkId, resourceId, baseId);
          else if (courseId && noticeId && resourceId) resolveFile = () => runtime.getNotificationDownloadUrl(courseId, noticeId, resourceId);
          if (!resolveFile) {
            sendJson(res, 400, { ok: false, code: "FILE_PARAMS_MISSING", message: "缺少文件标识参数" });
            return;
          }
          let resolved = await resolveFile();
          if (!resolved?.url) {
            sendJson(res, 404, { ok: false, code: "FILE_NOT_FOUND", message: "未找到该附件的下载地址" });
            return;
          }
          let bin = await runtime.fetchLearnBinary(resolved.url);
          if (bin.status >= 400 || looksLikeLoginWallHtml(bin.bytes, bin.contentType, name || resolved.name)) {
            if (await runtime.ensureLearn(true).catch(() => false)) {
              const refreshed = await resolveFile();
              if (refreshed?.url) {
                resolved = refreshed;
                bin = await runtime.fetchLearnBinary(refreshed.url);
              }
            }
          }
          if (bin.status >= 400 || looksLikeLoginWallHtml(bin.bytes, bin.contentType, name || resolved.name)) {
            sendJson(res, 401, {
              ok: false,
              code: "LEARN_SESSION_UNAVAILABLE",
              message: friendlyMessage("LEARN_SESSION_UNAVAILABLE", "", runtime.hasCredentials()),
            });
            return;
          }
          const finalName = extractFilenameFromDisposition(bin.contentDisposition) || name || resolved.name || "课件文件";
          sendBinary(res, bin.bytes, finalName, bin.contentType, download);
        } catch (e) {
          sendJson(res, 502, sanitizeError(e, "LEARN_FILE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/file/cloud") {
        try {
          const repoId = (url.searchParams.get("repoId") ?? "").trim();
          const filePath = (url.searchParams.get("path") ?? "").trim();
          const download = url.searchParams.get("download") === "1";
          const name = path.posix.basename(filePath || "file");
          const bin = await runtime.fetchCloudBinary(repoId, filePath);
          if (bin.status >= 400) {
            sendJson(res, bin.status, { ok: false, code: "CLOUD_FILE_FAILED", message: "无法读取该云盘文件" });
            return;
          }
          sendBinary(res, bin.bytes, name, bin.contentType, download);
        } catch (e) {
          sendJson(res, 502, sanitizeError(e, "CLOUD_FILE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/file/gitlab") {
        try {
          const projectId = Number(url.searchParams.get("projectId"));
          const sha = (url.searchParams.get("sha") ?? "").trim();
          const name = path.posix.basename((url.searchParams.get("name") ?? "blob").trim());
          const download = url.searchParams.get("download") === "1";
          const bin = await runtime.fetchGitlabBinary(projectId, sha);
          if (bin.status >= 400) {
            sendJson(res, bin.status, { ok: false, code: "GITLAB_FILE_FAILED", message: "无法读取该仓库文件" });
            return;
          }
          sendBinary(res, bin.bytes, name, bin.contentType, download);
        } catch (e) {
          sendJson(res, 502, sanitizeError(e, "GITLAB_FILE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      /* ── Learn homework submit (text + optional file upload) ── */
      if (req.method === "POST" && pathname === "/__pilot/learn/submit") {
        const body = await readJsonBody(req, res, MAX_UPLOAD_JSON_BYTES);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "提交作业前需要确认" });
          return;
        }
        try {
          const result = await submitHomework(body);
          sendJson(res, result.code === "HOMEWORK_ID_REQUIRED" || result.code === "HOMEWORK_REMOVE_CONFLICT" ? 400 : 200, result);
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "SUBMIT_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      /* ── Cloud auto-connect & full file writes ── */
      if (req.method === "POST" && pathname === "/__pilot/cloud/auto-connect") {
        const r = await runtime.autoConnectCloud(true);
        if (r.ok) invalidateSnapshot();
        sendJson(res, 200, r);
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/cloud/mkdir") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "新建文件夹需要确认" });
          return;
        }
        try {
          await runtime.cloudMkdir(String(body.repoId ?? ""), String(body.path ?? ""));
          invalidateSnapshot();
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "CLOUD_MKDIR_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/cloud/delete") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "删除云盘项目需要确认" });
          return;
        }
        try {
          const kind = body.kind === "dir" ? "dir" : "file";
          await runtime.cloudDelete(String(body.repoId ?? ""), String(body.path ?? ""), kind);
          invalidateSnapshot();
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "CLOUD_DELETE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/cloud/upload") {
        const body = await readJsonBody(req, res, MAX_UPLOAD_JSON_BYTES);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "上传文件需要确认" });
          return;
        }
        try {
          const bytes = decodeBase64File(body.base64);
          await runtime.cloudUpload(String(body.repoId ?? ""), String(body.dir ?? "/"), String(body.name ?? "file"), bytes);
          invalidateSnapshot();
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "CLOUD_UPLOAD_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      /* ── Campus card & dorm electricity recharge (always confirm-gated) ── */
      if (req.method === "POST" && pathname === "/__pilot/card/recharge") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "充值前需要用户明确确认" });
          return;
        }
        const amount = Number(body?.amount);
        const channel = String(body?.channel ?? "alipay").trim();
        if (!Number.isFinite(amount) || amount < 10 || amount > 5000) {
          sendJson(res, 400, { ok: false, code: "INVALID_AMOUNT", message: "充值金额需在 10 至 5000 元之间" });
          return;
        }
        try {
          if (channel === "bank") {
            const value = await runtime.card.rechargeBank(amount);
            invalidateSnapshot();
            sendJson(res, 200, { ok: true, channel: "bank", value });
          } else {
            const ch = channel === "wechat" ? "wechat" : "alipay";
            const value = await runtime.card.rechargeQrcode(amount, ch);
            sendJson(res, 200, { ok: true, channel: ch, url: value.url });
          }
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "CARD_RECHARGE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/dorm/recharge") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "电费充值前需要用户明确确认" });
          return;
        }
        const amount = Number(body?.amount);
        if (!Number.isFinite(amount) || amount < 10 || amount > 5000) {
          sendJson(res, 400, { ok: false, code: "INVALID_AMOUNT", message: "电费充值金额需在 10 至 5000 元之间" });
          return;
        }
        try {
          const value = await runtime.dorm.eleRechargePayCode(amount);
          sendJson(res, 200, { ok: true, ...value });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "DORM_RECHARGE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      /* ── Undergraduate course selection (zhjwxk) full read + queue + confirmed write ── */
      if (req.method === "GET" && pathname === "/__pilot/xk/bootstrap") {
        try {
          const requestedSem = (url.searchParams.get("semester") ?? "").trim();
          if (requestedSem && !/^\d{4}-\d{4}-[123]$/.test(requestedSem)) {
            sendJson(res, 400, { ok: false, code: "XK_SEMESTER_INVALID", message: "请选择有效学期" });
            return;
          }
          const selectedOnly = url.searchParams.get("scope") === "selected";
          const [semester, semListR] = await Promise.all([
            requestedSem || runtime.xk.currentSemester(), selectedOnly ? null : callValue("learn.semesters", [], 8000),
          ]);
          const semList = [
            ...new Set([
              semester,
              ...rowsOf(semListR?.ok ? semListR.value : []).map((s) => String(typeof s === "string" ? s : s?.id ?? ""))
                .filter(s => /^\d{4}-\d{4}-[123]$/.test(s)),
            ]),
          ].sort((a, b) => b.localeCompare(a));
          const [selected, candidates, levelTypes, trainingPlan] = await Promise.allSettled([
            runtime.xk.selected(semester, selectedOnly), runtime.xk.candidates(semester),
            selectedOnly ? {} : runtime.xk.levelTypes(semester), selectedOnly ? [] : runtime.xk.trainingPlan(semester),
          ]);
          if (selected.status === "rejected") throw selected.reason;
          if (selectedOnly && candidates.status === "rejected") throw candidates.reason;
          const english = url.searchParams.get("locale") === "en-US"
            ? await runtime.xk.selectedEnglish(semester).catch(() => []) : [];
          const titles = new Map(english.map(row => [sectionKey(row), row]));
          const titlesByCode = new Map(english.map(row => [row.code, row.name]));
          sendJson(res, 200, {
            ok: true,
            semester,
            semesters: semList,
            selected: selected.value.map(row => withEnglishCourse(row, titles.get(sectionKey(row)))),
            candidates: candidates.status === "fulfilled" ? candidates.value : [],
            levelTypes: levelTypes.status === "fulfilled" ? levelTypes.value : {},
            trainingPlan: trainingPlan.status === "fulfilled"
              ? trainingPlan.value.map(row => ({ ...row, englishName: titlesByCode.get(row.code) })) : [],
            missing: [[candidates, "候补队列"], [levelTypes, "课程类别"], [trainingPlan, "培养方案"]]
              .flatMap(([result, label]) => result.status === "rejected" ? [label] : []),
          });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_BOOTSTRAP_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/search") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once("close", disconnect);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        try {
          const { displayLocale, ...params } = body;
          const value = await searchSelection({ ...params, signal }, displayLocale === "en-US");
          if (!controller.signal.aborted) sendJson(res, 200, { ok: true, value });
        } catch (e) {
          if (!controller.signal.aborted) sendJson(res, 200, sanitizeError(e, "XK_SEARCH_FAILED", runtime.hasCredentials()));
        } finally {
          res.off("close", disconnect);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/queue") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        try {
          const value = await runtime.xk.queue({
            semester: typeof body.semester === "string" ? body.semester : undefined,
            codes: Array.isArray(body.codes) ? body.codes.map(String) : [],
          });
          sendJson(res, 200, { ok: true, value });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_QUEUE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/volunteer") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const term = typeof body?.semester === "string" && /^\d{4}-\d{4}-[123]$/.test(body.semester) ? body.semester : "";
        const courses = (Array.isArray(body?.courses) ? body.courses : []).slice(0, 40).filter(course =>
          typeof course?.code === "string" && /^[\w-]{1,24}$/.test(course.code)
          && typeof course.seq === "string" && /^[\w-]{0,16}$/.test(course.seq));
        if (!term || !courses.length || !normalizeSession(runtime.auth.status()).authenticated) {
          sendJson(res, 400, { ok: false, code: "XK_VOLUNTEER_NOT_AVAILABLE" });
          return;
        }
        const epoch = runtime.runtime.epoch();
        const key = `${epoch}:${term}`;
        if (volunteerCache.size >= 4 && !volunteerCache.has(key)) volunteerCache.delete(volunteerCache.keys().next().value);
        const cache = volunteerCache.get(key) ?? { doneMap: Object.create(null), rows: {}, sportsRows: {}, byCode: new Map(), pending: Promise.resolve() };
        volunteerCache.set(key, cache);
        const depts = [...new Set(courses.flatMap(course => {
          if (course.sports === true || typeof course.dept !== "string" || course.dept.length > 100) return [];
          const department = runtime.xk.volunteerDepartment(course.dept);
          return department ? [department] : [];
        }))].slice(0, 12);
        const hasSports = courses.some(course => course.sports === true);
        const request = cache.pending.then(async () => {
          if (runtime.runtime.epoch() !== epoch) throw new Error("XK_SESSION_CHANGED");
          const expires = Date.now() - 30 * 60_000;
          for (const [dept, time] of Object.entries(cache.doneMap)) if (time < expires) delete cache.doneMap[dept];
          if (hasSports && (body.force === true || !cache.doneMap.ty)) {
            const rows = await runtime.xk.volByDept({ semester: term, depts: [], hasSports: true, doneMap: cache.doneMap, force: body.force === true });
            if (runtime.runtime.epoch() !== epoch) throw new Error("XK_SESSION_CHANGED");
            if (cache.doneMap.ty && Object.keys(rows).length) cache.sportsRows = rows;
            else Object.assign(cache.sportsRows, rows);
          }
          if (depts.length) {
            const rows = await runtime.xk.volByDept({ semester: term, depts, hasSports: false, doneMap: cache.doneMap, force: body.force === true });
            if (runtime.runtime.epoch() !== epoch) throw new Error("XK_SESSION_CHANGED");
            Object.assign(cache.rows, rows);
          }
          const missing = [...new Set(courses.filter(course => !course.sports && /^\d{5,12}$/.test(course.code) &&
            !runtime.xk.matchVolunteer(cache.rows, course.code, course.seq) &&
            (body.force === true || (cache.byCode.get(course.code) ?? 0) < expires)).map(course => course.code))].slice(0, 8);
          if (missing.length) {
            try {
              const rows = await runtime.xk.volByCodes(term, missing);
              if (runtime.runtime.epoch() !== epoch) throw new Error("XK_SESSION_CHANGED");
              Object.assign(cache.rows, rows);
              for (const code of missing) cache.byCode.set(code, Date.now());
            } catch (error) {
              if (runtime.runtime.epoch() !== epoch) throw error;
              // Department data remains useful when the exact-course form is unavailable.
            }
          }
          return Object.fromEntries(courses.flatMap(course => {
            const row = runtime.xk.matchVolunteer(course.sports === true ? cache.sportsRows : cache.rows, course.code, course.seq);
            return row ? [[`${course.code}-${course.seq}`, row]] : [];
          }));
        });
        cache.pending = request.catch(() => undefined);
        try {
          sendJson(res, 200, { ok: true, value: await request });
        } catch (error) {
          sendJson(res, 200, sanitizeError(error, "XK_VOLUNTEER_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/xk/detail") {
        try {
          const teacherId = (url.searchParams.get("teacherId") ?? "").trim();
          const code = (url.searchParams.get("code") ?? "").trim();
          const value = await runtime.xk.detail(teacherId, code);
          sendJson(res, 200, { ok: true, value });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_DETAIL_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/xk/reviews") {
        const course = (url.searchParams.get("course") ?? "").trim();
        const teacher = (url.searchParams.get("teacher") ?? "").trim();
        const id = url.searchParams.get("id");
        try {
          const index = await selectionReviewIndex();
          const matches = id ? index.filter(row => row.id === id) : matchingReviews(index, course, teacher);
          if (matches.length > 1) {
            sendJson(res, 200, { ok: true, value: { candidates: matches.slice(0, 50).map(row =>
              ({ id: row.id, course: row.name, teacher: row.teacher, count: row.count, avg: row.avg })) } });
          } else {
            sendJson(res, 200, { ok: true, value: matches[0] ? await selectionReviewDetails(matches[0]) : { reviews: [] } });
          }
        } catch (error) { sendJson(res, 200, sanitizeError(error, "XK_REVIEW_DETAILS_FAILED")); }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/review-summaries") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        const keywords = reviewName(body?.query);
        const courses = (Array.isArray(body?.courses) ? body.courses : []).slice(0, 60);
        try {
          const index = await selectionReviewIndex();
          const matches = Object.fromEntries(courses.flatMap(row => {
            if (typeof row?.id !== "string" || !/^[\w-]{1,60}$/.test(row.id)) return [];
            if (!reviewName(row.name) || !row.teacher && row.courseOnly !== true) return [];
            const options = matchingReviews(index, row.name, row.teacher);
            if (options.length === 1) return [[row.id, options[0]]];
            if (options.length > 1 && row.courseOnly === true) {
              const count = options.reduce((n, entry) => n + entry.count, 0);
              const avg = options.reduce((n, entry) => n + entry.avg * entry.count, 0) / count;
              return [[row.id, { name: String(row.name).slice(0, 160), teacher: "", count, avg, courseOnly: true }]];
            }
            return [];
          }));
          const suggestions = keywords.length > 1 ? index.filter(entry =>
            reviewName(entry.name).includes(keywords) || reviewName(entry.teacher).includes(keywords))
            .sort((a, b) => b.count - a.count).slice(0, 5) : [];
          sendJson(res, 200, { ok: true, value: { matches, suggestions } });
        } catch (error) {
          sendJson(res, 200, sanitizeError(error, "XK_REVIEW_INDEX_FAILED"));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/submit") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "提交选课前需要确认" });
          return;
        }
        try {
          const value = await runtime.xk.submit({
            semester: typeof body.semester === "string" ? body.semester : undefined,
            code: String(body.code ?? "").trim(),
            seq: String(body.seq ?? "").trim(),
            zy: Number(body.zy ?? 1),
            flag: String(body.flag ?? "bx"),
          });
          sendJson(res, 200, { ok: Boolean(value?.ok), value, message: value?.msg });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_SUBMIT_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/drop") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "退选课程前需要确认" });
          return;
        }
        try {
          const value = await runtime.xk.drop({
            semester: typeof body.semester === "string" ? body.semester : undefined,
            code: String(body.code ?? "").trim(),
            seq: String(body.seq ?? "").trim(),
            isQueue: body.isQueue === true,
          });
          sendJson(res, 200, { ok: Boolean(value?.ok), value, message: value?.msg });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_DROP_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/xk/change") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        if (body?.confirm !== true) {
          sendJson(res, 400, { ok: false, code: "CONFIRMATION_REQUIRED", message: "调整志愿前需要确认" });
          return;
        }
        try {
          const value = await runtime.xk.changeVolunteer({
            semester: typeof body.semester === "string" ? body.semester : undefined,
            code: String(body.code ?? "").trim(),
            seq: String(body.seq ?? "").trim(),
            zy: Number(body.zy ?? 1),
          });
          sendJson(res, 200, { ok: Boolean(value?.ok), value, message: value?.msg });
        } catch (e) {
          sendJson(res, 200, sanitizeError(e, "XK_CHANGE_FAILED", runtime.hasCredentials()));
        }
        return;
      }

      /* ── Washer, models, and .pilotdna persistence ── */
      if (req.method === "GET" && pathname === "/__pilot/washer") {
        try {
          const id = (url.searchParams.get("id") ?? "").trim();
          const name = (url.searchParams.get("name") ?? "").trim();
          const provider = (url.searchParams.get("provider") ?? "jieli").trim();
          const fetchLike = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8500) });
          let groups = washerGroupsCache.groups;
          if (groups.length === 0 || Date.now() - washerGroupsCache.at > WASHER_TTL_MS) {
            groups = await getWasherBuildingGroups(fetchLike).catch(() => groups);
            if (groups.length > 0) washerGroupsCache = { at: Date.now(), groups };
          }
          if (url.searchParams.get("catalog") === "1") {
            sendJson(res, 200, groups.length ? { ok: true, groups } : { ok: false, code: "WASHER_UNAVAILABLE" });
            return;
          }
          const first = groups.flatMap((g) => g.buildings ?? [])[0] ?? null;
          const target = id ? { id, name: name || id, provider } : first;
          const rooms = target ? await getWasherDevices(fetchLike, target) : [];
          sendJson(res, 200, { ok: true, groups, building: target, rooms });
        } catch {
          sendJson(res, 200, { ok: false, code: "WASHER_UNAVAILABLE" });
        }
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/madmodel/status") {
        sendJson(res, 200, await callValue("madmodel.status", [url.searchParams.has("verify")], 20_000));
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/madmodel/chat") {
        const body = await readJsonBody(req, res);
        if (body === null) return;
        sendJson(res, 200, await callMadModelChat(body, Number(body?.timeoutMs) || 15_000));
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/model/discover") {
        sendJson(res, 200, await discoverLocalModels());
        return;
      }

      if (req.method === "POST" && pathname === "/__pilot/model/proxy") {
        const body = await readJsonBody(req, res, 1024 * 1024);
        if (body === null) return;
        const r = await proxyModelCall(body);
        sendJson(res, r.status, r.payload);
        return;
      }

      if (req.method === "GET" && pathname === "/__pilot/brain/state") {
        const state = await readBrainState(opts.dataDir);
        sendJson(res, 200, { ok: true, state });
        return;
      }

      if (req.method === "PUT" && pathname === "/__pilot/brain/state") {
        const body = await readJsonBody(req, res, 4 * 1024 * 1024);
        if (body === null) return;
        try {
          await writeBrainState(opts.dataDir, body);
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 400, sanitizeError(e, "BRAIN_SAVE_FAILED"));
        }
        return;
      }

      sendJson(res, 404, { ok: false, code: "NOT_FOUND" });
    })().catch((e) => {
      if (!res.headersSent) sendJson(res, 500, sanitizeError(e, "INTERNAL_ERROR"));
      else res.end();
    });
  });

  boundPort = await bindLoopbackServer(server, opts);
  process.stdout.write(JSON.stringify({ ready: true, port: boundPort, nonce: bootNonce, version: VERSION }) + "\n");
  if (opts.dev) {
    process.stderr.write(`[pilot-server] listening on http://127.0.0.1:${boundPort} (dataDir: ${opts.dataDir})\n`);
    process.stderr.write(`[pilot-server] bootstrap: http://127.0.0.1:${boundPort}/__pilot/boot?nonce=${bootNonce}\n`);
  }
  void startup.then(() => recovery.restore()).catch(error => {
    process.stderr.write(`[pilot-server] saved session recovery: ${sanitizeError(error).code}\n`);
  });

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    pendingLoginCred = null;
    const force = setTimeout(() => process.exit(code), 4000);
    force.unref();
    server.close(() => {
      void Promise.allSettled([runtime.close(), commandBridge.close()]).finally(() => process.exit(code));
    });
  };

  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGINT", () => shutdown(0));
  if (opts.watchParentStdin) {
    process.stdin.resume();
    process.stdin.on("end", () => shutdown(0));
    process.stdin.on("close", () => shutdown(0));
  }
}

main().catch((e) => {
  process.stderr.write(`[pilot-server] fatal: ${sanitizeError(e, "BOOT_FAILED").message}\n`);
  process.exit(1);
});
