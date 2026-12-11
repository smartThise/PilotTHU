import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createCommandBridge, installLaunchers } from "./commandBridge.mjs";
import { createCredVault } from "./credVault.mjs";
import { createSessionRecovery } from "./sessionRecovery.mjs";
import { createLearningSync } from "./learningSync.mjs";
import { createPilotRuntime } from "./sdk/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverScript = path.join(here, "index.mjs");
const cli = (...args) => promisify(execFile)(process.execPath, [path.join(here, "commandClient.mjs"), ...args]);

test("Cloud Drive requires a connection action the first time and then reuses the saved authorization", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pilot-cloud-choice-"));
  const pilot = await createPilotRuntime({ dataDir: dir });
  try {
    pilot.injectCredentials("cloud-fixture", "fixture-only");
    const runtime = pilot.runtime;
    runtime.status = () => ({ state: "ready" });
    runtime.persist = async () => undefined;
    const profile = "https://cloud.tsinghua.edu.cn/profile/";
    let firstConnections = 0;
    let verifies = 0;
    runtime.http.request = async (url) => {
      assert.equal(url, profile);
      firstConnections++;
      return new Response(`apiToken="${"a".repeat(40)}"`, { headers: { "x-onethu-final-url": profile } });
    };
    runtime.fetch = async () => {
      verifies++;
      return Response.json({ email: "fixture@example.invalid" });
    };

    assert.deepEqual(await pilot.autoConnectCloud(), { ok: false, code: "CLOUD_NOT_CONFIGURED" });
    assert.equal(firstConnections, 0);
    assert.equal((await pilot.autoConnectCloud(true)).ok, true);
    assert.equal(firstConnections, 1);
    assert.equal((await pilot.autoConnectCloud()).ok, true);
    assert.equal(firstConnections, 1);
    assert.equal(verifies, 2);
  } finally {
    await pilot.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("saved passwords restore expired sessions once, with SDK verification and sign-out safeguards", async () => {
  let state = { state: "idle", authenticated: false };
  let explicitlySignedOut = false;
  let verifications = 0;
  let restored = 0;
  let rechecks = 0;
  const logins = [];
  const fixtureSecret = "fixture-only-password";
  const owner = "fixture-account";
  const runtime = {
    username: () => owner,
    runtime: {
      desktopStatus: () => ({ explicitLogout: explicitlySignedOut }),
      revalidateUniversitySession: async () => {
        rechecks++;
        state = { state: "idle", authenticated: false };
        return false;
      },
    },
    auth: {
      status: () => state,
      restore: async () => { verifications++; return state; },
      login: async input => { logins.push(input); state = { state: "ready", authenticated: true }; },
    },
  };
  const recovery = createSessionRecovery(runtime, { load: async () => fixtureSecret }, () => { restored++; });
  const first = recovery.restore();
  assert.equal(first, recovery.restore());
  assert.equal((await first).authenticated, true);
  assert.deepEqual(logins, [{ username: owner, password: fixtureSecret, trustDevice: false }]);
  assert.equal(verifications, 1);
  assert.equal(restored, 1);
  assert.equal((await recovery.restore()).authenticated, true);
  assert.equal(rechecks, 0);
  assert.equal((await recovery.restore(true)).authenticated, true);
  assert.equal(rechecks, 1);
  assert.equal(logins.length, 2);
  state = { state: "need-2fa", authenticated: false, twoFactor: { pending: true } };
  assert.equal((await recovery.restore(true)).state, "need-2fa");
  await recovery.exclusive(() => {
    explicitlySignedOut = true;
    state = { state: "idle", authenticated: false };
  });
  assert.equal((await recovery.restore(true)).authenticated, false);
  assert.equal(logins.length, 2);
});

test("recovery does not resubmit a failing stored password during its retry interval", async () => {
  let now = 0;
  let attempts = 0;
  const idle = { state: "idle", authenticated: false };
  const runtime = {
    username: () => "fixture-account",
    runtime: { desktopStatus: () => ({ explicitLogout: false }) },
    auth: {
      status: () => idle,
      restore: async () => idle,
      login: async () => { attempts++; throw Object.assign(new Error("AUTH_INVALID_CREDENTIALS"), { code: "AUTH_INVALID_CREDENTIALS" }); },
    },
  };
  const recovery = createSessionRecovery(runtime, { load: async () => "fixture-only-password" }, () => {}, () => now);
  await assert.rejects(recovery.restore(), /AUTH_INVALID_CREDENTIALS/);
  await assert.rejects(recovery.restore(), /AUTH_INVALID_CREDENTIALS/);
  assert.equal(attempts, 1);
  now += 60_000;
  await assert.rejects(recovery.restore(), /AUTH_INVALID_CREDENTIALS/);
  assert.equal(attempts, 2);
});

test("local commands share the retained registry and trace consent is tied to one account", async (t) => {
  if (process.platform === "win32") return t.skip("Unix socket");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "pilot-command-test-"));
  let user = "test-a";
  let calls = 0;
  const bridge = await createCommandBridge({
    dataDir, version: "test", runtime: { username: () => user, auth: { status: () => ({ state: "ready", epoch: user }) } },
    operations: () => [
      { name: "learn.courses", description: "List courses", parameters: { type: "array" }, mutation: false },
      { name: "learn.post", description: "Post", parameters: { type: "array" }, mutation: true },
      { name: "organizations.list", description: "Removed", parameters: { type: "array" }, mutation: false },
    ],
    invoke: async (method, args) => {
      calls++;
      return { payload: { ok: true, value: { method, args } } };
    },
    readBody: async (req) => { let result = ""; for await (const chunk of req) result += chunk; return result; },
    sendJson: (res, status, payload) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    },
  });
  try {
    const run = (...args) => cli("--data-dir", dataDir, ...args).then(r => JSON.parse(r.stdout));
    const rejects = (code) => error => JSON.parse(error.stderr).error.code === code;
    await assert.rejects(run("status"), rejects("COMMAND_ACCESS_DISABLED"));
    assert.equal((await bridge.settings({ action: "configure", enabled: true })).code, "CONFIRMATION_REQUIRED");
    await bridge.settings({ action: "configure", enabled: true, confirm: true });
    const socket = JSON.parse(await readFile(path.join(dataDir, "command-socket"), "utf8"));
    assert.equal((await stat(path.dirname(socket))).mode & 0o777, 0o700);
    assert.equal((await stat(socket)).mode & 0o777, 0o600);
    assert.equal((await run("search", "List", "courses"))[0].name, "learn.courses");
    assert.equal((await run("schema", "learn.courses")).type, "array");
    assert.deepEqual(await run("learn", "courses", "--args", '["test-semester"]'), {
      method: "learn.courses", args: ["test-semester"],
    });
    assert.equal((await run("commands", "organizations")).length, 0);
    await assert.rejects(run("organizations", "list"), rejects("UNKNOWN_OPERATION"));
    await assert.rejects(run("learn", "post"), rejects("CONFIRMATION_REQUIRED"));
    assert.equal(calls, 1);
    await run("call", "learn.post", "--confirm");
    assert.equal(calls, 2);
    await assert.rejects(run("learn_trace"), rejects("LEARNING_TRACE_DISABLED"));
    await bridge.settings({ action: "configure", traceEnabled: true, confirm: true });
    const scope = (await bridge.updateTrace()).value.scope;
    await bridge.updateTrace({ scope, contribution: { version: 1, secret: "test-secret", behavior: {
      steps1: { "hub:courses": { "course:example": { w: 9, at: Date.now() } } },
    } } });
    const trace = await run("learn_trace", "hub:courses");
    assert.equal(trace.next["course:example"].w, 9);
    assert.equal(JSON.stringify(await run("learn_trace")).includes("test-secret"), false);
    user = "test-b";
    await assert.rejects(run("learn_trace"), rejects("LEARNING_TRACE_DISABLED"));
    user = "test-a";
    await bridge.settings({ action: "configure", traceEnabled: false, confirm: true });
    await bridge.settings({ action: "configure", traceEnabled: true, confirm: true });
    assert.equal((await bridge.updateTrace({ scope, contribution: { version: 1 } })).code, "LEARNING_SCOPE_CHANGED");
    assert.equal((await run("learn_trace")).contribution, null);
    const rpc = await new Promise((resolve, reject) => {
      const client = spawn(process.execPath, [path.join(here, "commandClient.mjs"), "--data-dir", dataDir, "mcp"]);
      let stdout = "";
      client.stdout.on("data", chunk => { stdout += chunk; });
      client.on("error", reject);
      client.on("exit", code => code === 0 ? resolve(stdout.trim().split("\n").map(line => JSON.parse(line))) : reject(new Error("MCP failed")));
      client.stdin.end([
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pilotthu__learn_trace" } },
      ].map(value => JSON.stringify(value)).join("\n") + "\n");
    });
    assert.equal(rpc[0].result.serverInfo.name, "PilotTHU");
    assert.ok(rpc[1].result.tools.some(tool => tool.name === "pilotthu__learn_trace"));
    assert.ok(!rpc[1].result.tools.some(tool => tool.name === "learn__post"));
    assert.ok(!rpc[2].result.isError);
  } finally {
    await bridge.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("command installation leaves an existing OneTHU command intact and provides an alias on fresh systems", async (t) => {
  if (process.platform === "win32") return t.skip("Unix launchers");
  const fixture = await mkdtemp(path.join(os.tmpdir(), "pilot-launcher-test-"));
  try {
    const entry = path.join(here, "commandClient.mjs");
    const fresh = await installLaunchers(entry, path.join(fixture, "fresh"), "");
    assert.equal(fresh.onethu, "installed");
    assert.match((await promisify(execFile)(path.join(fresh.bin, "onethu"), ["--help"])).stdout, /learn_trace/);
    const name = path.join(fresh.bin, "onethu");
    await writeFile(name, "existing-one-thu\n");
    assert.equal((await installLaunchers(entry, path.join(fixture, "fresh"), "")).onethu, "existing");
    assert.equal(await readFile(name, "utf8"), "existing-one-thu\n");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("learning sync is opt-in per device and exchanges only scoped learning records", async () => {
  const files = new Map();
  const cloudCall = async (_method, args) => ({
    ok: true,
    value: [...files.keys()].map(name => ({ name, kind: "file", size: files.get(name).length, repo: args[0] })),
  });
  const device = () => {
    const store = new Map();
    return createLearningSync({
      username: () => "fixture-account",
      auth: { status: () => ({ state: "ready" }) },
      runtime: { epoch: () => 1 },
      store: {
        read: async (key, fallback) => store.get(key) ?? fallback,
        write: async (key, value) => { store.set(key, value); },
      },
      cloudLearningLibraries: async () => ({ libraries: ["repo"], owner: "owner@example.invalid" }),
      learningCloudOwner: async () => "owner@example.invalid",
      fetchCloudBinary: async (_id, filename) => ({ status: 200, bytes: files.get(filename.slice(1)) }),
      cloudUpload: async (_id, _dir, filename, bytes) => { files.set(filename, bytes); },
    }, cloudCall);
  };
  const a = device();
  const b = device();
  const data = id => ({
    version: 1, password: "secret-test-value", queryMemory: ["private text"],
    behavior: { steps1: { "hub:courses": { [id]: { w: 4, at: Date.now() }, "unscoped:token": { w: 20 } } } },
    transitions: {},
  });
  const exchange = async (client, id) => client.run({
    action: "exchange", scope: (await client.status()).scope, epoch: 1, contribution: data(id),
  });
  assert.equal((await exchange(a, "course:A")).code, "LEARNING_SYNC_NOT_ENABLED");
  assert.equal(files.size, 0);
  assert.equal((await a.run({ action: "configure", enabled: true })).code, "CONFIRMATION_REQUIRED");
  assert.equal((await a.run({ action: "configure", enabled: true, confirm: true })).enabled, true);
  assert.equal((await a.run({ action: "exchange", scope: "other-accounts-device", contribution: data("course:X") })).code,
    "LEARNING_SYNC_ACCOUNT_CHANGED");
  assert.equal((await a.run({ action: "configure", enabled: false, confirm: true, epoch: 9 })).code,
    "LEARNING_SYNC_ACCOUNT_CHANGED");
  assert.equal((await exchange(a, "course:A")).deviceCount, 1);
  await b.run({ action: "configure", enabled: true, confirm: true });
  const received = await exchange(b, "course:B");
  assert.deepEqual(Object.keys(received.contributions[0].behavior.steps1["hub:courses"]), ["course:A"]);
  assert.equal((await exchange(a, "course:A")).deviceCount, 2);
  assert.equal(files.size, 2);
  assert.ok([...files.values()].every(bytes => !/secret-test-value|private text|unscoped:token/.test(bytes.toString())));
  await a.run({ action: "configure", enabled: false, confirm: true });
  assert.equal((await exchange(a, "course:C")).code, "LEARNING_SYNC_NOT_ENABLED");
});

test("isolated credential fallback survives a new runtime and stays private", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pilot-credential-test-"));
  const secret = "synthetic-inspection-only";
  try {
    await createCredVault(dir).save("fixture-account", secret);
    const reloaded = createCredVault(dir);
    assert.equal(await reloaded.load("fixture-account"), secret);
    assert.equal(await reloaded.load("other-account"), null);
    assert.equal((await readFile(path.join(dir, ".cred.vault"), "utf8")).includes(secret), false);
    if (process.platform !== "win32") assert.equal((await stat(path.join(dir, ".cred.vault"))).mode & 0o777, 0o600);
    await reloaded.remove("fixture-account");
    assert.equal(await createCredVault(dir).load("fixture-account"), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function rawRequest(port, method, reqPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function startTestServer(dataDir, staticDir, args = []) {
  const child = spawn(
    process.execPath,
    [serverScript, "--port", "0", "--data-dir", dataDir, "--static-dir", staticDir, "--watch-parent-stdin", ...args],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => {
    stderr += d;
  });

  const ready = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`server boot timeout; stderr=${stderr}`)), 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.ready === true && typeof msg.port === "number" && typeof msg.nonce === "string") {
            clearTimeout(timer);
            resolve(msg);
            return;
          }
        } catch {
          /* ignore non-json line */
        }
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}); stderr=${stderr}`));
    });
  });

  return { child, port: ready.port, nonce: ready.nonce, stderr: () => stderr };
}

test("desktop development forwards Vite assets while preserving the authenticated sidecar origin", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pilot-dev-assets-"));
  const requests = [];
  const vite = http.createServer((req, res) => {
    requests.push({ path: req.url, cookie: req.headers.cookie });
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end("export const hot = true;");
  });
  let child;
  try {
    await new Promise(resolve => vite.listen(0, "127.0.0.1", resolve));
    const started = await startTestServer(dir, dir, ["--vite-port", String(vite.address().port)]);
    child = started.child;
    const host = `127.0.0.1:${started.port}`;
    const get = (pathname, cookie) => rawRequest(started.port, "GET", pathname, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    assert.equal((await get("/src/feature.ts?t=1")).status, 401);
    const boot = await get(`/__pilot/boot?nonce=${started.nonce}`);
    const cookie = boot.headers["set-cookie"][0].split(";")[0];
    const frontend = await get("/src/feature.ts?t=1", cookie);
    assert.equal(frontend.status, 200);
    assert.equal(frontend.text, "export const hot = true;");
    assert.equal((await get("/__pilot/real/status", cookie)).status, 200);
    assert.deepEqual(requests, [{ path: "/src/feature.ts?t=1", cookie: undefined }]);
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.stdin.end();
      await exited;
    }
    await new Promise(resolve => vite.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("standalone pilot-server security, ops catalog, isolation, brain state, and stdin teardown", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "pilotthu-server-test-"));
  const dataDir = path.join(tmpRoot, "data");
  const staticDir = path.join(tmpRoot, "static");
  await import("node:fs/promises").then((fs) => fs.mkdir(staticDir, { recursive: true }));
  await writeFile(path.join(staticDir, "index.html"), "<!doctype html><title>PilotTHU</title>", "utf8");

  const { child, port, nonce } = await startTestServer(dataDir, staticDir);
  try {
    const host = `127.0.0.1:${port}`;

    // 1. /health succeeds without cookie
    const health = await rawRequest(port, "GET", "/health", { Host: host });
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.text).standalone, true);

    // 2. Unauthenticated API & file proxy calls return 401
    const unauth = await rawRequest(port, "GET", "/__pilot/real/status", { Host: host });
    assert.equal(unauth.status, 401);
    const unauthFile = await rawRequest(port, "GET", "/__pilot/file/learn?courseId=c1&fileId=f1", { Host: host });
    assert.equal(unauthFile.status, 401);

    // 3. Invalid Host returns 403
    const badHost = await rawRequest(port, "GET", "/health", { Host: "evil.example.com" });
    assert.equal(badHost.status, 403);

    // 4. Static index serves without cookie, path traversal rejected
    const indexRes = await rawRequest(port, "GET", "/", { Host: host });
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.text, /PilotTHU/);
    const travRes = await rawRequest(port, "GET", "/%2e%2e/data/pilotdna.json", { Host: host });
    assert.ok(travRes.status === 403 || travRes.status === 404);

    // 5. One-time bootNonce exchange issues HttpOnly SameSite=Strict cookie
    const boot = await rawRequest(port, "GET", `/__pilot/boot?nonce=${encodeURIComponent(nonce)}`, { Host: host });
    assert.equal(boot.status, 302);
    assert.equal(boot.headers.location, "/");
    const setCookie = Array.isArray(boot.headers["set-cookie"]) ? boot.headers["set-cookie"][0] : String(boot.headers["set-cookie"] ?? "");
    assert.match(setCookie, /pilot_sid=[a-f0-9]{64}/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookieHeader = setCookie.split(";")[0];

    // 6. Replay of bootNonce is rejected with 403
    const replay = await rawRequest(port, "GET", `/__pilot/boot?nonce=${encodeURIComponent(nonce)}`, { Host: host });
    assert.equal(replay.status, 403);

    // 7. Bad Origin is rejected with 403 even with valid session cookie
    const badOrigin = await rawRequest(port, "GET", "/__pilot/real/status", {
      Host: host,
      Origin: "https://evil.example.com",
      Cookie: cookieHeader,
    });
    assert.equal(badOrigin.status, 403);

    // 8. Fresh isolated dataDir starts completely logged out (zero leak from OneTHU CLI)
    const statusRes = await rawRequest(port, "GET", "/__pilot/real/status", { Host: host, Cookie: cookieHeader });
    assert.equal(statusRes.status, 200);
    const statusJson = JSON.parse(statusRes.text);
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.session.authenticated, false);
    assert.equal(statusJson.session.account, null);

    // 9. Operations catalog embeds SDK ops + PilotTHU local store ops (>= 205 total)
    const cmdRes = await rawRequest(port, "GET", "/__pilot/real/commands", { Host: host, Cookie: cookieHeader });
    assert.equal(cmdRes.status, 200);
    const ops = JSON.parse(cmdRes.text).operations;
    assert.ok(Array.isArray(ops) && ops.length >= 205, `expected >= 205 ops, got ${ops?.length}`);
    const names = new Set(ops.map((o) => o.name));
    for (const required of [
      "vault.list",
      "vault.create",
      "vault.addText",
      "learn.groups",
      "xiaoda.status",
      "venue.scenes",
      "visit.connect",
      "madmodel.chat",
      "cloud.configure",
      "mail.configure",
      "exthw.configure",
    ]) {
      assert.ok(names.has(required), `missing operation ${required}`);
    }

    for (const removed of [
      "organizations.list",
      "organizations.get",
      "organizations.create",
      "organizations.addMember",
      "organizations.remove",
      "contacts.list",
      "contacts.add",
      "contacts.remove",
    ]) {
      assert.ok(!names.has(removed), `unexpected removed operation ${removed}`);
    }
    for (const removedMethod of ["organizations.list", "contacts.list"]) {
      const removedCall = await rawRequest(
        port,
        "POST",
        "/__pilot/real/call",
        { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
        JSON.stringify({ method: removedMethod, args: [] }),
      );
      assert.equal(removedCall.status, 404);
      assert.equal(JSON.parse(removedCall.text).code, "UNKNOWN_OPERATION");
    }

    // 10. Unconfirmed mutations rejected with 400 CONFIRMATION_REQUIRED (SDK, local store, and dedicated write routes)
    for (const [method, args] of [
      ["cloud.configure", ["dummy"]],
      ["vault.create", ["notes"]],
    ]) {
      const mutRes = await rawRequest(
        port,
        "POST",
        "/__pilot/real/call",
        { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
        JSON.stringify({ method, args }),
      );
      assert.equal(mutRes.status, 400, `${method} should return 400 without confirm`);
      assert.equal(JSON.parse(mutRes.text).code, "CONFIRMATION_REQUIRED");
    }
    for (const [route, payload] of [
      ["/__pilot/card/recharge", { amount: 50, channel: "alipay" }],
      ["/__pilot/dorm/recharge", { amount: 50 }],
      ["/__pilot/learn/submit", { homeworkId: "hw1", content: "test" }],
      ["/__pilot/xk/submit", { semester: "2026-2027-1", courseId: "c1", seq: "0", priority: 1 }],
    ]) {
      const mutRes = await rawRequest(
        port,
        "POST",
        route,
        { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
        JSON.stringify(payload),
      );
      assert.equal(mutRes.status, 400, `${route} should return 400 without confirm`);
      assert.equal(JSON.parse(mutRes.text).code, "CONFIRMATION_REQUIRED");
    }

    // 11. Local store read while logged out returns AUTH_REQUIRED
    const vaultRes = await rawRequest(
      port,
      "POST",
      "/__pilot/real/call",
      { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
      JSON.stringify({ method: "vault.list", args: [] }),
    );
    assert.equal(vaultRes.status, 200);
    assert.equal(JSON.parse(vaultRes.text).code, "AUTH_REQUIRED");

    const integrationLogin = await rawRequest(
      port, "POST", "/__pilot/real/integrations/login",
      { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
      JSON.stringify({ source: "yuketang", action: "qr-start", confirm: true }),
    );
    assert.deepEqual(JSON.parse(integrationLogin.text), { ok: false, code: "AUTH_REQUIRED" });

    // 12. Gateway credentials action is blocked with 403
    const gwRes = await rawRequest(
      port,
      "POST",
      "/__pilot/real/gateway",
      { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
      JSON.stringify({ action: "credentials", confirm: true }),
    );
    assert.equal(gwRes.status, 403);
    assert.equal(JSON.parse(gwRes.text).code, "GATEWAY_ACTION_NOT_ALLOWED");

    // 13. Integrations summary works cleanly while logged out
    const intRes = await rawRequest(port, "GET", "/__pilot/real/integrations", { Host: host, Cookie: cookieHeader });
    assert.equal(intRes.status, 200);
    const intJson = JSON.parse(intRes.text);
    assert.equal(intJson.ok, true);
    assert.equal(intJson.authenticated, false);
    assert.equal(intJson.cloud.configured, false);

    // 14. .pilotdna state persistence round-trip
    const payload = { version: 1, mode: "balanced", marker: "standalone-ok" };
    const putBrain = await rawRequest(
      port,
      "PUT",
      "/__pilot/brain/state",
      { Host: host, Origin: `http://${host}`, Cookie: cookieHeader, "Content-Type": "application/json" },
      JSON.stringify(payload),
    );
    assert.equal(putBrain.status, 200);
    const getBrain = await rawRequest(port, "GET", "/__pilot/brain/state", { Host: host, Cookie: cookieHeader });
    assert.equal(getBrain.status, 200);
    assert.deepEqual(JSON.parse(getBrain.text).state, payload);
    const savedOnDisk = JSON.parse(await readFile(path.join(dataDir, "pilotdna.json"), "utf8"));
    assert.deepEqual(savedOnDisk, payload);

    // 15. Closing parent stdin triggers graceful shutdown
    const exited = new Promise((resolve) => child.once("exit", (code, sig) => resolve({ code, sig })));
    child.stdin.end();
    const res = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => reject(new Error("stdin teardown timed out")), 6000)),
    ]);
    assert.equal(res.code, 0);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
