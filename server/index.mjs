#!/usr/bin/env node
/** Run the shared PilotTHU routes on the desktop's private loopback server. */
import { chmod, mkdir, readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createCredVault } from "./credVault.mjs";
import { createLocalStoreService, readBrainState, writeBrainState } from "./localStores.mjs";
import { createPilotRuntime, yuketangQrStart, yuketangQrPoll } from "./sdk/index.mjs";
import { getWasherBuildingGroups, getWasherDevices } from "./sdk/washer.mjs";
import { createCommandBridge } from "./commandBridge.mjs";
import { VERSION, MIME_TYPES, createPilotRouter, sendJson, setSecurityHeaders, sanitizeError } from "./router.mjs";

const DEFAULT_PORT = 17421;
const PORT_SCAN_COUNT = 19;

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
    if (!router.isAuthorized(req)) {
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

  const router = await createPilotRouter(opts, {
    createPilotRuntime, createCredVault, createLocalStoreService, readBrainState, writeBrainState,
    createCommandBridge, yuketangQrStart, yuketangQrPoll, getWasherBuildingGroups, getWasherDevices,
    serveFrontend, loopbackRequest,
    log: text => process.stderr.write(text),
  });
  const { bootNonce } = router;
  const server = http.createServer(router.handle);
  const boundPort = await bindLoopbackServer(server, opts);
  router.bind(boundPort);
  process.stdout.write(JSON.stringify({ ready: true, port: boundPort, nonce: bootNonce, version: VERSION }) + "\n");
  if (opts.dev) {
    process.stderr.write(`[pilot-server] listening on http://127.0.0.1:${boundPort} (dataDir: ${opts.dataDir})\n`);
    process.stderr.write(`[pilot-server] bootstrap: http://127.0.0.1:${boundPort}/__pilot/boot?nonce=${bootNonce}\n`);
  }
  void router.restore().catch(error => {
    process.stderr.write(`[pilot-server] saved session recovery: ${sanitizeError(error).code}\n`);
  });

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const force = setTimeout(() => process.exit(code), 4000);
    force.unref();
    server.close(() => {
      void router.close().finally(() => process.exit(code));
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
