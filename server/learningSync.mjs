import crypto from "node:crypto";
import { sanitizeLearningContribution } from "./sdk/index.mjs";

const MAX_BYTES = 400 * 1024;
const MAX_DEVICES = 16;
const FILE = /^device-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;

export function createLearningSync(runtime, cloudCall) {
  const busy = new Map();
  const pendingWrites = new Map();
  const store = runtime.store;
  const keyFor = owner => `pilot-learning-${crypto.createHash("sha256").update(owner).digest("hex").slice(0, 24)}`;
  const initial = { enabled: false, deviceId: null, lastSynced: 0, deviceCount: 0 };
  const fail = code => ({ ok: false, code });

  function update(key, change) {
    const previous = pendingWrites.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      const current = await store.read(key, initial);
      await store.write(key, change(current));
    });
    pendingWrites.set(key, pending);
    void pending.finally(() => {
      if (pendingWrites.get(key) === pending) pendingWrites.delete(key);
    }).catch(() => undefined);
    return pending;
  }

  async function status() {
    const owner = runtime.username();
    const epoch = runtime.runtime.epoch();
    if (!owner || runtime.auth.status()?.state !== "ready") return { ok: true, enabled: false, lastSynced: 0, deviceCount: 0 };
    const state = await store.read(keyFor(owner), initial);
    if (runtime.username() !== owner || runtime.runtime.epoch() !== epoch) return fail("LEARNING_SYNC_ACCOUNT_CHANGED");
    return { ok: true, enabled: state.enabled === true, lastSynced: state.lastSynced || 0, deviceCount: state.deviceCount || 0,
      scope: state.enabled === true ? state.deviceId : null };
  }

  async function run(body) {
    const owner = runtime.username();
    const epoch = runtime.runtime.epoch();
    if (!owner || runtime.auth.status()?.state !== "ready") return fail("AUTH_REQUIRED");
    if (body?.epoch !== undefined && body.epoch !== epoch) return fail("LEARNING_SYNC_ACCOUNT_CHANGED");
    const key = keyFor(owner);
    let consent;
    const ensureAccount = () => {
      if (runtime.username() !== owner || runtime.runtime.epoch() !== epoch) throw new Error("LEARNING_SYNC_ACCOUNT_CHANGED");
    };
    const ensureEnabled = current => {
      ensureAccount();
      if (!current.enabled) throw new Error("LEARNING_SYNC_NOT_ENABLED");
      if (body?.action === "exchange" && current.deviceId !== body.scope) throw new Error("LEARNING_SYNC_ACCOUNT_CHANGED");
      if (consent !== undefined && (current.consent ?? "") !== consent) throw new Error("LEARNING_SYNC_NOT_ENABLED");
      return current;
    };
    const guard = async () => ensureEnabled(await store.read(key, initial));
    if (body?.action === "configure") {
      if (body.confirm !== true || typeof body.enabled !== "boolean") return fail("CONFIRMATION_REQUIRED");
      await update(key, current => {
        ensureAccount();
        return { ...current, enabled: body.enabled, deviceId: current.deviceId || crypto.randomUUID(),
          consent: body.enabled === current.enabled ? current.consent : crypto.randomUUID() };
      });
      return status();
    }
    const contribution = body?.action === "exchange" ? sanitizeLearningContribution(body.contribution) : null;
    if (!contribution) return fail("LEARNING_SYNC_INVALID");
    const pending = busy.get(key);
    if (pending) return pending.scope === body.scope && pending.epoch === epoch
      ? pending.promise : fail("LEARNING_SYNC_ACCOUNT_CHANGED");
    const serialized = JSON.stringify(contribution);
    if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) return fail("LEARNING_SYNC_SIZE_LIMIT");
    const promise = (async () => {
      const current = await guard();
      consent = current.consent ?? "";
      if (!current.deviceId) return fail("LEARNING_SYNC_NOT_ENABLED");
      const { libraries, owner: cloudOwner } = await runtime.cloudLearningLibraries(async () => {
        await update(key, latest => {
          ensureEnabled(latest);
          if (Date.now() - (latest.pendingCreate || 0) < 120_000) throw new Error("LEARNING_SYNC_LIBRARY_UNCONFIRMED");
          return { ...latest, pendingCreate: Date.now() };
        });
      });
      const confirmCloudOwner = async () => {
        await guard();
        if (await runtime.learningCloudOwner() !== cloudOwner) throw new Error("LEARNING_SYNC_CLOUD_ACCOUNT_CHANGED");
      };
      await confirmCloudOwner();

      const snapshots = new Map();
      const localName = `device-${current.deviceId}.json`;
      let ownExists = false;
      for (const id of libraries) {
        await confirmCloudOwner();
        const listing = await cloudCall("cloud.list", [id, "/"]);
        if (!listing.ok || !Array.isArray(listing.value)) throw new Error("LEARNING_SYNC_DIRECTORY_UNAVAILABLE");
        if (id === libraries[0]) ownExists = listing.value.some(file => file.kind === "file" && file.name === localName);
        const files = listing.value.filter(file => file.kind === "file" && FILE.test(file.name) && file.name !== localName)
          .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0)).slice(0, MAX_DEVICES);
        for (const file of files) {
          if ((file.size ?? 0) > MAX_BYTES + 1024) continue;
          await confirmCloudOwner();
          const remote = await runtime.fetchCloudBinary(id, "/" + file.name);
          if (remote.status !== 200 || remote.bytes.byteLength > MAX_BYTES + 1024) continue;
          let doc;
          try { doc = JSON.parse(new TextDecoder().decode(remote.bytes)); } catch { continue; }
          const safe = doc?.kind === "pilotthu-learning-v1" ? sanitizeLearningContribution(doc.contribution) : null;
          if (!safe || !Number.isFinite(doc.at)) continue;
          if ((snapshots.get(file.name)?.at ?? 0) < doc.at) snapshots.set(file.name, { at: doc.at, contribution: safe });
        }
      }

      await confirmCloudOwner();
      const digest = crypto.createHash("sha256").update(serialized).digest("hex");
      if (!ownExists || digest !== current.lastHash || current.repo !== libraries[0]) {
        const document = JSON.stringify({ kind: "pilotthu-learning-v1", at: Date.now(), contribution });
        await runtime.cloudUpload(libraries[0], "/", localName, Buffer.from(document));
      }
      const contributions = [...snapshots.values()].sort((a, b) => b.at - a.at).slice(0, MAX_DEVICES).map(doc => doc.contribution);
      const lastSynced = Date.now();
      const deviceCount = contributions.length + 1;
      await update(key, latest => ({
        ...ensureEnabled(latest), lastSynced, deviceCount, lastHash: digest, repo: libraries[0], pendingCreate: false,
      }));
      return { ok: true, lastSynced, deviceCount, contributions };
    })().catch(error => {
      const code = typeof error?.message === "string" && /^LEARNING_SYNC_[A-Z_]+$/.test(error.message)
        ? error.message : "LEARNING_SYNC_FAILED";
      return fail(code);
    }).finally(() => busy.delete(key));
    busy.set(key, { scope: body.scope, epoch, promise });
    return promise;
  }

  return { status, run };
}
