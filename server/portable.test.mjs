import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { once } from "node:events";
import { startBackend } from "../packages/pilot-sdk/portable.mjs";
import { createCredVault } from "./credVault.mjs";
import { createCredVault as createAndroidCredVault } from "../packages/pilot-sdk/src/portable/credVault.mjs";
import { configurePlatform, nativeFetch } from "../packages/pilot-sdk/src/portable/platform.mjs";

function fixture(dataDir, fetch) {
  let token = null;
  const resolve = relative => path.join(dataDir, relative);
  const file = {
    read: async filename => (await readFile(filename)).toString("base64"),
    write: (filename, data) => writeFile(filename, Buffer.from(data.value, "base64"), { mode: 0o600, flag: data.exclusive ? "wx" : "w" }),
    mkdir: (filename, data) => mkdir(filename, { mode: 0o700, recursive: !data.exclusive }),
    async stat(filename) {
      const value = await lstat(filename);
      return { file: value.isFile(), directory: value.isDirectory(), size: value.size, mode: value.mode,
        nlink: value.nlink, ino: value.ino, dev: value.dev };
    },
    rename: (filename, data) => rename(filename, resolve(data.destination)),
    link: (filename, data) => link(filename, resolve(data.destination)),
    unlink, rmdir, list: readdir,
  };
  return {
    dataDir, port: 17421,
    file: (action, relative, data) => file[action](resolve(relative), data),
    fetch, mail: async () => assert.fail("Unexpected mail"),
    async setToken(value) { token = value; },
    token: () => token,
  };
}

async function desktopCatalogue(dataDir, cleanup) {
  const child = spawn(process.execPath, ["server/index.mjs", "--port", "0", "--data-dir", dataDir, "--watch-parent-stdin"]);
  const exited = once(child, "exit");
  cleanup(async () => { child.stdin.end(); await exited; });
  const lines = readline.createInterface({ input: child.stdout });
  const [line] = await once(lines, "line");
  const { port, nonce } = JSON.parse(line);
  const url = "http://127.0.0.1:" + port;
  const boot = await fetch(url + "/__pilot/boot?nonce=" + nonce, { redirect: "manual" });
  const cookie = boot.headers.get("set-cookie").split(";")[0];
  const catalogue = await fetch(url + "/__pilot/real/commands", { headers: { cookie } }).then(response => response.json());
  return catalogue.operations;
}

test("Android shares the desktop campus operation catalogue and opt-in command dispatcher", { timeout: 12000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "pilot-portable-"));
  const close = [];
  t.after(async () => {
    for (const finish of close.reverse()) await finish();
    await rm(root, { recursive: true, force: true });
  });
  const desktop = await desktopCatalogue(path.join(root, "desktop"), fn => close.push(fn));
  const dataDir = path.join(root, "android");
  await mkdir(dataDir, { mode: 0o700 });
  const requests = [];
  const ports = fixture(dataDir, async wire => {
    requests.push(wire);
    assert.equal(wire.url, "https://models.example.invalid/v1/chat/completions");
    return { url: wire.url, status: 200, headers: [["content-type", "application/json"]],
      body: Buffer.from(JSON.stringify({ choices: [{ message: { content: "fixture" } }] })).toString("base64") };
  });
  const android = await startBackend(ports);
  close.push(android.close);

  const get = url => android.fetch(url).then(response => response.json());
  const post = (url, data) => android.fetch(url, { method: "POST", body: JSON.stringify(data) })
    .then(response => response.json());
  const catalogue = await get("/__pilot/real/commands");
  assert.ok(catalogue.ok);
  const keys = operations => operations.map(item => [item.name, !!item.mutation]).sort();
  assert.deepEqual(keys(catalogue.operations), keys(desktop));
  assert.equal((await get("/__pilot/real/status")).session.authenticated, false);

  const list = { method: "service/list" };
  assert.deepEqual(await android.command(list), { status: 403, payload: { ok: false, code: "COMMAND_ACCESS_DISABLED" } });
  const settings = await post("/__pilot/command/settings", { action: "configure", enabled: true, confirm: true });
  assert.match(settings.value.token, /^[a-f0-9]{64}$/);
  assert.equal(settings.value.endpoint, "http://127.0.0.1:17421/cli/v1");
  assert.equal(settings.value.token, ports.token());
  const listed = await android.command(list);
  assert.deepEqual(keys(listed.payload.value.operations), keys(desktop));
  for (const operation of ["library.book", "learn.submitHomework", "xk.changeVolunteer", "mail.send", "cal.add"]) {
    const result = await android.command({ method: "service/call", params: { operation } });
    assert.equal(result.payload.code, "CONFIRMATION_REQUIRED", operation);
  }
  const reply = await post("/__pilot/model/proxy", { url: "https://models.example.invalid/v1/chat/completions",
    apiKey: "fixture", body: { messages: [{ role: "user", content: "smoke" }] } });
  assert.equal(reply.value.choices[0].message.content, "fixture");
  assert.equal(requests.length, 1);
  assert.ok(requests[0].headers.some(([name, value]) => name === "authorization" && value === "Bearer fixture"));
  await post("/__pilot/command/settings", { action: "configure", enabled: false, confirm: true });
  assert.equal(ports.token(), null);
  assert.equal((await android.command(list)).status, 403);
});

test("the native request adapter retains distinct Set-Cookie fields and strips credentials on cross-origin redirects", async () => {
  const hops = [];
  configurePlatform({ async fetch(request) {
    hops.push(request);
    return hops.length === 1
      ? { url: request.url, status: 302, headers: [["location", "https://second.invalid/"],
        ["set-cookie", "first=x; Path=/"], ["set-cookie", "second=y; Path=/"]], body: "" }
      : { url: request.url, status: 200, headers: [], body: Buffer.from("ok").toString("base64") };
  } });
  const manual = await nativeFetch("https://first.invalid/", { redirect: "manual" });
  assert.equal(manual.status, 302);
  assert.deepEqual(manual.headers.getSetCookie(), ["first=x; Path=/", "second=y; Path=/"]);
  hops.length = 0;
  const followed = await nativeFetch("https://first.invalid/", { method: "POST", body: "content",
    headers: { Authorization: "Bearer fixture", Cookie: "first=x" } });
  assert.equal(await followed.text(), "ok");
  assert.equal(hops[1].method, "GET");
  assert.equal(hops[1].body, null);
  assert.ok(hops[1].headers.every(([name]) => name !== "authorization" && name !== "cookie"));
});

test("Android reads r5's encrypted credential format and can remove a remembered login", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "pilot-portable-vault-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const r5 = createCredVault(dataDir);
  await r5.save("2026000001", "fixture password");
  configurePlatform(fixture(dataDir, async () => assert.fail("Unexpected network")));
  const android = createAndroidCredVault(dataDir);
  assert.equal(await android.load("2026000001"), "fixture password");
  await android.remove("2026000001");
  assert.equal(await r5.load("2026000001"), null);
});

test("Android adopts the existing campus session and reuses the SDK for authenticated reads", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "pilot-portable-session-"));
  const fingerprint = "b".repeat(32);
  const username = "2026000001";
  await writeFile(path.join(dataDir, "session.json"), JSON.stringify({
    version: 1, epoch: 2,
    device: { account: username, fingerprint, finger3: "fixture-device-trust" },
    session: { username, fingerprint, finger3: "fixture-device-trust", savedAt: Date.now(),
      cookiesJson: JSON.stringify([{ name: "sid", value: "fixture-session", domain: "id.tsinghua.edu.cn", path: "/", secure: true, hostOnly: true }]) },
  }), { mode: 0o600 });
  const requests = [];
  const ports = fixture(dataDir, async wire => {
    requests.push(wire);
    const pathname = new URL(wire.url).pathname;
    let type = "text/plain";
    let body;
    if (pathname === "/wengine-vpn/cookie") body = "XSRF-TOKEN=fixture-csrf;";
    else if (pathname.endsWith("/grjbxx")) {
      type = "application/json";
      body = JSON.stringify({ result: "success", object: { ryh: username, xm: "测试账号" } });
    } else throw new Error("Unexpected fixture path " + pathname);
    return { url: wire.url, status: 200, headers: [["content-type", type]], body: Buffer.from(body).toString("base64") };
  });
  const android = await startBackend(ports);
  t.after(async () => { await android.close(); await rm(dataDir, { recursive: true, force: true }); });
  const restored = await android.fetch("/__pilot/real/auth", {
    method: "POST", body: JSON.stringify({ action: "restore", verify: true }),
  }).then(response => response.json());
  assert.equal(restored.session.authenticated, true);
  assert.equal(restored.session.account, "***0001");
  const reply = await android.fetch("/__pilot/real/call", {
    method: "POST", body: JSON.stringify({ method: "user.info", args: [] }),
  }).then(response => response.json());
  assert.deepEqual(reply.value, { name: "测试账号", studentId: username });
  assert.ok(requests.some(request => new URL(request.url).pathname.endsWith("/grjbxx")));
  assert.ok(requests.every(request => request.method === "GET"));
});
