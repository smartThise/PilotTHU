/** Compose the same campus and command operations around the app's native ports. */
import path from "path-browserify";
import { createHash } from "./crypto.mjs";
import { nativeFetch } from "./platform.mjs";
import { createNodeSession } from "@onethu/portable-sdk/node/session.js";
import { createMadModelBroker } from "@onethu/portable-sdk/node/madmodel.js";
import { createStore } from "@onethu/portable-sdk/store.js";
import { createSchoolServices } from "@onethu/portable-sdk/services/school.js";
import { createExtendedServices } from "@onethu/portable-sdk/services/extended.js";
import { createLocalServices } from "@onethu/portable-sdk/services/local.js";
import { createLearnService } from "@onethu/portable-sdk/learn.js";
import { createNodeDownloader } from "@onethu/portable-sdk/download.js";
import { tuple, string, object } from "@onethu/portable-sdk/services/types.js";
import { validate } from "@onethu/portable-sdk/validation.js";
import { publicError, publicResult } from "@onethu/portable-sdk/publicResult.js";
import { createTaskManager, taskOperations, invokeTaskOperation } from "@onethu/portable-sdk/tasks/index.js";
import { createNotificationService } from "@onethu/portable-sdk/notifications/index.mjs";
import { webvpnWrap } from "@onethu/core";

export { createNodeSession };
export const VERSION = "0.11.5-beta";
const digest = value => createHash("sha256").update(value).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { code }); };

export async function createOneThu({ dataDir, fetch = nativeFetch }) {
  const runtime = await createNodeSession({ dataDir, fetch });
  try {
    const store = createStore(runtime.dataDir);
    const operations = new Map();
    const runningWrites = new Set();
    const notificationHosts = new Map();
    const controllers = new Set();
    let taskApproval;
    let closed = false;
    let serial = Promise.resolve();
    let changes = Promise.resolve();
    const exclusive = work => {
      const next = serial.then(work);
      serial = next.catch(() => undefined);
      return next;
    };
    const dataExclusive = work => {
      const next = changes.then(work);
      changes = next.catch(() => undefined);
      return next;
    };
    for (const op of [...createSchoolServices(runtime), ...await createExtendedServices(runtime, store), ...createLocalServices(runtime, store)]) {
      operations.set(op.name, op);
    }

    const resources = new Map();
    let learnWrites = Promise.resolve();
    const sharedLearn = createLearnService({
      learn: runtime.learn, http: runtime.http, session: runtime.session, sessionUrl: webvpnWrap,
      authorize: () => { if (closed) fail("CLI_RUNTIME_CLOSED"); },
      epoch: async () => runtime.epoch(),
      assertEpoch: async expected => runtime.assertCurrent(expected),
      parseElements: html => new DOMParser().parseFromString(html, "text/html").querySelectorAll("a,img,video,audio,source,iframe"),
      download: createNodeDownloader(runtime, async () => { if (closed) fail("CLI_RUNTIME_CLOSED"); }),
      async loadResources(owner) {
        const key = "resources-" + digest(owner);
        if (!resources.has(key)) resources.set(key, new Map((await store.read(key, [])).map(row => [row.reference.resourceRef, row])));
        return [...resources.get(key).values()];
      },
      async saveResource(owner, row) {
        const key = "resources-" + digest(owner);
        const save = learnWrites.then(async () => {
          if (!resources.has(key)) await sharedLearnPortsLoad(owner);
          const rows = resources.get(key);
          if (JSON.stringify(rows.get(row.reference.resourceRef)) === JSON.stringify(row)) return;
          rows.set(row.reference.resourceRef, row);
          await store.write(key, [...rows.values()]);
        });
        learnWrites = save.catch(() => undefined);
        await save;
      },
    });
    async function sharedLearnPortsLoad(owner) {
      const key = "resources-" + digest(owner);
      if (!resources.has(key)) resources.set(key, new Map((await store.read(key, [])).map(row => [row.reference.resourceRef, row])));
    }
    for (const entry of sharedLearn.operations) {
      const name = "learn." + entry.name.replace(/^learn\./, "");
      operations.set(name, { ...entry, name, authenticated: true, permission: "learn:read", run(args, ctx) {
        if (name === "learn.download" || name === "learn.downloadMany") {
          return sharedLearn.runDownload(name, args, ctx.deadline, ctx.beforeWrite, ctx.signal);
        }
        return entry.run(...args);
      } });
    }

    function add(name, description, parameters, run, mutation = false, localOnly = false, authenticated = true) {
      operations.set(name, { name, description, parameters, run, mutation, localOnly, authenticated,
        permission: name.split(".")[0] + (mutation ? ":write" : ":read") });
    }

    async function call(input, { source = "local", signal, grant, beforeWrite: beforeDispatch } = {}) {
      validate(input, { type: "object", required: ["operation"], properties: {
        operation: string, args: { type: "array", maxItems: 16 }, confirm: { type: "boolean" },
        deadlineUnixMs: { type: "integer", minimum: 1 },
      }, additionalProperties: false });
      const op = operations.get(input.operation);
      if (!op) fail("UNKNOWN_OPERATION");
      const args = structuredClone(input.args ?? []);
      validate(args, op.parameters);
      if (JSON.stringify(args).length > 100000) fail("CLI_ARGUMENTS_TOO_LARGE");
      if (op.localOnly && source !== "local") fail("CLI_LOCAL_CONFIGURATION_REQUIRED");
      if (op.mutation && !grant && input.confirm !== true) fail("CONFIRMATION_REQUIRED");
      if (op.authenticated !== false && runtime.session.state !== "ready") await runtime.restore();
      if (op.authenticated !== false && runtime.session.state !== "ready") fail("SCHOOL_SESSION_REQUIRED");

      const epoch = runtime.epoch();
      const owner = runtime.session.username;
      const deadline = Math.min(input.deadlineUnixMs ?? Date.now() + 110000, Date.now() + 150000);
      const controller = new AbortController();
      controllers.add(controller);
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
      function assertCurrent() {
        if (closed) fail("CLI_RUNTIME_CLOSED");
        if (runtime.session.username !== owner) fail("CLI_SESSION_CHANGED");
        if (controller.signal.aborted || Date.now() >= deadline) fail("CLI_DEADLINE_OR_CANCELLED");
        runtime.assertCurrent(epoch);
      }
      async function beforeWrite() {
        assertCurrent();
        if (grant) await grant.assertAllowed(op.name, args);
        await beforeDispatch?.();
        assertCurrent();
      }
      const ctx = { beforeWrite, signal: controller.signal, deadline, confirmed: input.confirm === true && !grant };
      let acquired = false;
      try {
        await beforeWrite();
        if (op.mutation) {
          if (runningWrites.has(op.name)) fail("CLI_WRITE_BUSY");
          runningWrites.add(op.name);
          acquired = true;
        }
        if (op.name.startsWith("learn.")) {
          await runtime.ensureLearnReady();
          await beforeWrite();
        }
        const invoke = async () => { await beforeWrite(); return op.run(args, ctx); };
        const result = /^(cal|caldav|cloud)\./.test(op.name) ? await dataExclusive(invoke) : await invoke();
        await beforeWrite();
        return publicResult(result ?? null);
      } catch (error) {
        throw publicError(error);
      } finally {
        controllers.delete(controller);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (acquired) runningWrites.delete(op.name);
      }
    }

    function notifications() {
      const owner = runtime.session.username;
      if (!owner) fail("SCHOOL_SESSION_REQUIRED");
      if (!notificationHosts.has(owner)) notificationHosts.set(owner, createNotificationService({
        dataDir: path.join(dataDir, "accounts", digest(owner)), fetch,
      }));
      return notificationHosts.get(owner);
    }

    const tasks = await createTaskManager({
      storage: { load: () => store.read("tasks", null), save: value => store.write("tasks", value) },
      getOwner: () => runtime.session.state === "ready" ? { id: runtime.session.username, epoch: runtime.epoch() } : null,
      authorizeGrant: async ({ owner }) => {
        // Grants are created through a confirmed task operation. Keep the
        // confirmation attached to that request through its explicit callback.
        if (!taskApproval || owner !== runtime.session.username) return false;
        await taskApproval();
        return true;
      },
      resolveOperation: name => {
        const op = operations.get(name);
        return op && !op.localOnly && !/^(tasks|plugins|notifications|im|agent|auth|config)\./.test(name)
          ? { mutation: !!op.mutation, validate: args => validate(args, op.parameters) } : undefined;
      },
      dispatch: (operation, args, { confirmationGrant, signal }) =>
        call({ operation, args }, { source: "task", grant: confirmationGrant, signal }),
      notify: async (channel, text, idempotencyKey, { confirmationGrant, signal }) => {
        await confirmationGrant.assertActive();
        if (!confirmationGrant.channels.includes(channel)) fail("TASK_CHANNEL_OUTSIDE_GRANT");
        const result = await notifications().sendTask(channel, { text, idempotencyKey }, {
          confirm: true, signal, beforeWrite: () => confirmationGrant.assertActive(),
        });
        if (!["accepted", "stored"].includes(result.status)) fail("TASK_NOTIFICATION_" + result.status.toUpperCase());
      },
    });

    add("auth.status", "Local account and authentication status", tuple([]), () => runtime.status(), false, false, false);
    add("config.get", "Device-local CLI execution policy", tuple([]), () => ({
      enabled: true, automatic: false, configured: true, confirmationMode: "confirm",
    }), false, true, false);
    for (const op of taskOperations) {
      add(op.name, op.description, op.parameters, (args, ctx) => {
        if (!op.mutation) return invokeTaskOperation(tasks, op.name, args);
        if (!ctx.confirmed) fail("CONFIRMATION_REQUIRED");
        return exclusive(async () => {
          await ctx.beforeWrite();
          taskApproval = ctx.beforeWrite;
          try { return await invokeTaskOperation(tasks, op.name, args); }
          finally { taskApproval = undefined; }
        });
      }, !!op.mutation);
    }
    add("tasks.channels", "List available task notification destinations", tuple([]), () => notifications().taskChannels());
    add("notifications.list", "List configured notification channels", tuple([]), () => notifications().list());
    add("notifications.inbox", "Read the local notification inbox", tuple([object], 0), ([opts]) => notifications().inbox(opts));
    add("notifications.configure", "Configure a channel on this device", tuple([string, object]), async ([channel, config], ctx) => {
      await ctx.beforeWrite();
      return notifications().configure(channel, config, { confirm: true, beforeWrite: ctx.beforeWrite });
    }, true, true);
    add("notifications.remove", "Remove a notification channel", tuple([string]), async ([channel], ctx) => {
      await ctx.beforeWrite();
      return notifications().remove(channel, { confirm: true, beforeWrite: ctx.beforeWrite });
    }, true, true);
    add("notifications.send", "Send one idempotent notification", tuple([object]), ([message], ctx) =>
      notifications().send(message, { confirm: true, signal: ctx.signal, beforeWrite: ctx.beforeWrite }), true);

    const madmodel = createMadModelBroker(runtime);
    add("madmodel.models", "List live models exposed by Tsinghua MadModel", tuple([{ type: "boolean" }], 0),
      ([verify], ctx) => madmodel.listModels(verify === true, ctx.signal), false, true, false);
    add("madmodel.status", "Check Tsinghua MadModel connectivity", tuple([{ type: "boolean" }], 0),
      ([verify], ctx) => madmodel.status(verify === true, ctx.signal), false, true, false);
    add("madmodel.chat", "Send a Tsinghua MadModel completion request", tuple([object]),
      ([body], ctx) => madmodel.chat(body, ctx.signal), false, true, true);

    const resumeTasks = result => {
      if (result?.state === "ready") tasks.start();
      return result;
    };
    const stopTasks = async () => {
      for (const controller of controllers) controller.abort();
      await tasks.stop();
      madmodel.clear();
    };
    return {
      coreRuntime: runtime, coreStore: store, dataDir: runtime.dataDir, tasks, call,
      campusGateway: { async control({ action }) {
        if (action === "status" || action === "sites") return { enabled: false, supported: false, status: "stopped", sites: [] };
        fail("GATEWAY_PLATFORM_UNSUPPORTED");
      } },
      auth: {
        status: runtime.status, restore: async () => resumeTasks(await runtime.restore()),
        login: input => exclusive(async () => { await stopTasks(); return resumeTasks(await runtime.login(input)); }),
        twoFactor: { ...runtime.twoFactor,
          verify: (...args) => exclusive(async () => resumeTasks(await runtime.twoFactor.verify(...args))),
        },
        logout: () => exclusive(async () => { await stopTasks(); return runtime.logout(); }),
      },
      list(source = "local") {
        return { name: "PilotTHU", version: VERSION, platform: "android",
          operations: [...operations.values()].filter(op => source === "local" || !op.localOnly)
            .map(({ run, ...op }) => ({ ...op, mutation: !!op.mutation })),
        };
      },
      async start() { resumeTasks(await runtime.restore()); },
      async close() {
        if (closed) return;
        closed = true;
        await stopTasks();
        await Promise.allSettled([...notificationHosts.values()].map(notifications => notifications.close()));
        await tasks.close();
        await store.flush();
        await runtime.close();
      },
    };
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
}
