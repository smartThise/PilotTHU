import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeLearningContribution } from "./sdk/index.mjs";

const endpointFile = "command-socket";
const getShellEntrypoint = () => fileURLToPath(new URL("./commandClient.mjs", import.meta.url));
const removed = new Set(["agent", "assistant", "bookmark", "bookmarks", "contact", "contacts",
  "harness", "im", "memory", "oh", "org", "organization", "organizations", "plugins", "whiteboard", "whiteboards"]);
const success = (value) => ({ ok: true, value });
const failure = (code) => ({ ok: false, code });
const tuple = (prefixItems = [], minItems = prefixItems.length) => ({ type: "array", prefixItems, minItems, maxItems: prefixItems.length });
const objectArg = { type: "object" };
const stringArg = { type: "string" };

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function writePrivate(file, value) {
  const next = file + "." + randomUUID();
  try {
    await writeFile(next, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(next, file);
  } finally { await unlink(next).catch(() => undefined); }
}
const encodeShell = (value) => "'" + value.replaceAll("'", () => "'\\''") + "'";

export async function installLaunchers(entry = getShellEntrypoint(), home = os.homedir(), searchPath = process.env.PATH ?? "") {
  const bin = path.join(home, ".local", "bin");
  await mkdir(bin, { recursive: true });
  const content = "#!/bin/sh\n# PilotTHU desktop command entry\nexec " + encodeShell(process.execPath) +
    " " + encodeShell(entry) + ' "$@"\n';
  const directories = [bin, path.join(home, "bin"), path.join(home, ".local/share/pnpm"), path.join(home, ".npm-global/bin"),
    ...searchPath.split(path.delimiter).filter(path.isAbsolute)];
  async function install(name) {
    const destination = path.join(bin, name);
    try {
      if (await readFile(destination, "utf8") === content) return "installed";
      return "existing";
    } catch (error) {
      if (error.code !== "ENOENT") return "existing";
    }
    for (const dir of new Set(directories)) {
      if (await access(path.join(dir, name)).then(() => true, () => false)) return "existing";
    }
    try { await writeFile(destination, content, { mode: 0o755, flag: "wx" }); }
    catch (error) { if (error.code === "EEXIST") return "existing"; throw error; }
    return "installed";
  }
  const pilotthu = await install("pilotthu");
  const onethu = await install("onethu");
  return { pilotthu, onethu, bin, onPath: searchPath.split(path.delimiter).includes(bin) };
}

export async function createCommandBridge({ dataDir, runtime, version, operations, invoke, auth, gateway,
  learnSubmit, decodeFile, invalidateSnapshot, readBody, sendJson, mobileEndpoint }) {
  const policyFile = path.join(dataDir, "command-access.json");
  let policy = await readJson(policyFile).catch(() => null) ?? {};
  let writes = Promise.resolve();
  const serialized = (fn) => {
    const next = writes.then(fn);
    writes = next.catch(() => undefined);
    return next;
  };
  let directory;
  let socket;
  let server;
  const ownerKey = () => {
    const username = runtime.username();
    return username && runtime.auth.status()?.state === "ready"
      ? createHash("sha256").update(username).digest("hex") : null;
  };
  const instance = randomUUID();
  const traceScope = () => {
    const owner = ownerKey();
    return owner && policy.owners?.[owner] ? { owner, id: instance + ":" + policy.owners[owner] + ":" + (runtime.auth.status()?.epoch ?? "") } : null;
  };
  const traceFile = ({ owner }) => path.join(dataDir, "command-learning-" + owner + ".json");
  const readTrace = async (scope) => sanitizeLearningContribution(await readJson(traceFile(scope)).catch(() => null));

  async function applyEndpointPolicy() {
    if (mobileEndpoint) await mobileEndpoint.setToken(policy.enabled === true ? policy.token : null);
  }
  if (mobileEndpoint && policy.enabled === true && !/^[a-f0-9]{64}$/.test(policy.token ?? "")) {
    policy = { ...policy, token: createHash("sha256").update(randomUUID() + randomUUID()).digest("hex") };
    await writePrivate(policyFile, policy);
  }
  await applyEndpointPolicy();

  async function settings(body) {
    if (!socket && !mobileEndpoint) return success({ supported: false });
    if (!body) return success({ supported: true, enabled: policy.enabled === true, traceEnabled: Boolean(traceScope()),
      ...(mobileEndpoint ? { endpoint: mobileEndpoint.url, token: policy.enabled === true ? policy.token : null } : {}) });
    if (body.confirm !== true) return failure("CONFIRMATION_REQUIRED");
    if (body.action === "install") {
      if (mobileEndpoint) return failure("COMMAND_INSTALL_USE_ENDPOINT");
      if (!getShellEntrypoint().includes(path.sep + "Contents" + path.sep + "Resources" + path.sep) && process.platform === "darwin") {
        return failure("COMMAND_INSTALL_REQUIRES_PACKAGED_APP");
      }
      return success(await installLaunchers());
    }
    if (body.action !== "configure" || typeof body.enabled !== "boolean" && typeof body.traceEnabled !== "boolean") {
      return failure("INVALID_ARGUMENT");
    }
    return serialized(async () => {
      const next = { ...policy, owners: { ...policy.owners } };
      if (typeof body.enabled === "boolean") {
        next.enabled = body.enabled;
        if (mobileEndpoint && body.enabled && !next.token) {
          next.token = createHash("sha256").update(randomUUID() + randomUUID()).digest("hex");
        } else if (mobileEndpoint && !body.enabled) {
          await mobileEndpoint.setToken(null);
          delete next.token;
        }
      }
      if (typeof body.traceEnabled === "boolean") {
        const owner = ownerKey();
        if (!owner) return failure("AUTH_REQUIRED");
        if (body.traceEnabled) next.owners[owner] ??= randomUUID();
        else delete next.owners[owner];
        if (body.traceEnabled && !policy.owners?.[owner]) await rm(traceFile({ owner }), { force: true });
        if (!body.traceEnabled) {
          await writePrivate(policyFile, next);
          policy = next;
          await applyEndpointPolicy();
          await rm(traceFile({ owner }), { force: true });
          return settings();
        }
      }
      await writePrivate(policyFile, next);
      policy = next;
      await applyEndpointPolicy();
      return settings();
    });
  }

  async function updateTrace(body) {
    const scope = traceScope();
    if (!scope) return success({ enabled: false });
    if (!body) {
      const contribution = await readTrace(scope);
      return traceScope()?.id === scope.id ? success({ enabled: true, scope: scope.id, contribution }) : success({ enabled: false });
    }
    if (scope.id !== body.scope) return failure("LEARNING_SCOPE_CHANGED");
    const contribution = sanitizeLearningContribution(body.contribution);
    if (!contribution) return failure("INVALID_ARGUMENT");
    return serialized(async () => {
      if (traceScope()?.id !== scope.id) return failure("LEARNING_SCOPE_CHANGED");
      await writePrivate(traceFile(scope), contribution);
      return success({ enabled: true });
    });
  }

  const extra = new Map();
  function add(name, description, parameters, run, mutation = false) {
    extra.set(name, { metadata: { name, description, parameters, mutation, localOnly: true }, run });
  }
  add("pilotthu.learn_trace", "Inspect local opted-in learning activity and preference weights, optionally for one entity.",
    tuple([stringArg], 0), async ([entity]) => {
      const scope = traceScope();
      if (!scope) return failure("LEARNING_TRACE_DISABLED");
      if (entity !== undefined && !/^(?:hub|course|homework|schedule|card):[\w-]{1,128}$/.test(entity)) return failure("INVALID_ARGUMENT");
      const contribution = await readTrace(scope);
      if (traceScope()?.id !== scope.id) return failure("LEARNING_SCOPE_CHANGED");
      if (!entity || !contribution) return success({ version: 1, entity: entity ?? null, contribution });
      const { behavior, transitions } = contribution;
      return success({ version: 1, entity, visits: behavior.entityDwell[entity] ?? null,
        next: behavior.steps1[entity] ?? {},
        contextualNext: Object.fromEntries(Object.entries(behavior.steps2).filter(([key]) => key.endsWith("=>" + entity))),
        choices: Object.fromEntries(Object.entries(transitions).filter(([key]) => key.split("\u0001").includes(entity))) });
    });
  add("auth.logout", "Sign out of the current PilotTHU account.", tuple(), async () => (await auth({ action: "logout", confirm: true })).payload, true);
  add("learn.submitHomework", "Submit homework text and attachment, or withdraw an attachment.", tuple([objectArg]),
    async ([input]) => {
      const result = await learnSubmit(input);
      return result.ok ? success({ submitted: input.remove !== true, attachmentRemoved: input.remove === true }) : result;
    }, true);
  add("cloud.mkdir", "Create a Tsinghua Cloud Drive directory.", tuple([stringArg, stringArg]), async ([repo, target]) => {
    const result = await runtime.cloudMkdir(repo, target);
    invalidateSnapshot();
    return success(result);
  }, true);
  add("cloud.delete", "Delete a Cloud Drive file or directory.", tuple([stringArg, stringArg, stringArg], 2),
    async ([repo, target, kind = "file"]) => {
      if (!["file", "dir"].includes(kind)) return failure("INVALID_ARGUMENT");
      const result = await runtime.cloudDelete(repo, target, kind);
      invalidateSnapshot();
      return success(result);
    }, true);
  add("cloud.upload", "Upload base64 file contents to Cloud Drive.", tuple([stringArg, stringArg, stringArg, stringArg]),
    async ([repo, parent, name, bytes]) => {
      const result = await runtime.cloudUpload(repo, parent, name, decodeFile(bytes));
      invalidateSnapshot();
      return success(result);
    }, true);
  for (const action of ["status", "start", "stop", "setup", "trust", "untrust", "system-enable", "system-disable", "open-browser"]) {
    const readOnly = action === "status";
    add("gateway." + action, "PilotTHU Gateway " + action, tuple(),
      async () => (await gateway({ action, confirm: !readOnly })).payload, !readOnly);
  }
  for (const name of ["currentSemester", "candidates", "levelTypes", "trainingPlan"]) {
    const noArg = name === "currentSemester";
    add("xk." + name, "Course selection " + name, noArg ? tuple() : tuple([stringArg], 0), async ([semester]) => {
      if (noArg) return success(await runtime.xk.currentSemester());
      return success(await runtime.xk[name](semester ?? await runtime.xk.currentSemester()));
    });
  }
  add("xk.volByDept", "Read course selection preferences by department.", tuple([objectArg]),
    async ([query]) => success(await runtime.xk.volByDept(query)));
  for (const name of ["queue", "submit", "drop", "changeVolunteer"]) {
    const mutation = name !== "queue";
    add("xk." + name, "Course selection " + name, tuple([objectArg]), async ([args]) => {
      const value = await runtime.xk[name](args);
      return mutation && !value?.ok ? failure("XK_OPERATION_REJECTED") : success(value);
    }, mutation);
  }

  function catalog() {
    const ops = new Map();
    for (const operation of operations()) {
      if (removed.has(operation.name.split(".")[0].toLowerCase()) || operation.supported === false) continue;
      ops.set(operation.name, operation);
    }
    for (const { metadata } of extra.values()) ops.set(metadata.name, metadata);
    return ops;
  }
  async function call(method, args, confirm) {
    if (typeof method !== "string" || !Array.isArray(args) || args.length > 16) return failure("INVALID_ARGUMENT");
    const op = catalog().get(method);
    if (!op) return failure("UNKNOWN_OPERATION");
    if (op.mutation && confirm !== true) return failure("CONFIRMATION_REQUIRED");
    try {
      const additional = extra.get(method);
      if (!additional) return (await invoke(method, args, 90_000, confirm)).payload;
      const parameters = op.parameters;
      if (args.length < parameters.minItems || args.length > parameters.maxItems ||
        args.some((value, index) => parameters.prefixItems[index]?.type === "object"
          ? !value || Array.isArray(value) || typeof value !== "object"
          : typeof value !== parameters.prefixItems[index]?.type)) return failure("INVALID_ARGUMENT");
      return await additional.run(args);
    } catch (error) {
      return failure(typeof error.code === "string" && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code) ? error.code : "OPERATION_FAILED");
    }
  }

  async function dispatch(body) {
    if (policy.enabled !== true) return { status: 403, payload: failure("COMMAND_ACCESS_DISABLED") };
    if (body?.method === "service/list") {
      const state = runtime.auth.status()?.state ?? "unknown";
      return { status: 200, payload: success({ name: "PilotTHU", version, platform: process.platform,
        session: { status: state }, operations: [...catalog().values()] }) };
    }
    if (body?.method === "service/call") {
      const { operation, args, confirm } = body.params ?? {};
      return { status: 200, payload: await call(operation, args ?? [], confirm) };
    }
    return { status: 404, payload: failure("UNKNOWN_COMMAND") };
  }

  if (!mobileEndpoint && process.platform !== "win32") {
    try {
      directory = await mkdtemp(path.join("/tmp", "pilotthu-command-"));
      socket = path.join(directory, "socket");
      server = http.createServer({ requestTimeout: 100_000 }, async (req, res) => {
        try {
          if (req.method !== "POST" || req.url !== "/cli/v1" || req.headers.origin || req.headers["sec-fetch-site"]) {
            return sendJson(res, 403, failure("COMMAND_REQUEST_REJECTED"));
          }
          const text = await readBody(req, 42 * 1024 * 1024);
          let body;
          try { body = JSON.parse(text); } catch { return sendJson(res, 400, failure("INVALID_JSON")); }
          const result = await dispatch(body);
          return sendJson(res, result.status, result.payload);
        } catch {
          if (!res.headersSent) sendJson(res, 400, failure("COMMAND_REQUEST_FAILED"));
          else res.end();
        }
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(socket, resolve);
      });
      await chmod(socket, 0o600);
      await writePrivate(path.join(dataDir, endpointFile), socket);
    } catch {
      server?.close();
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      socket = null;
    }
  }
  return {
    settings, updateTrace, catalog, dispatch, callExtra: call, hasExtra: (method) => extra.has(method),
    close() {
      server?.close();
      server?.closeAllConnections();
      return directory ? rm(directory, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve();
    },
  };
}
