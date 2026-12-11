import { Buffer } from "buffer";
import path from "path-browserify";
import { readFile, writeFile, rename, unlink } from "./files.mjs";

export function createCredVault(dataDir) {
  const filename = path.join(dataDir, ".cred.vault");
  const keyname = path.join(dataDir, ".cred.key");
  let pending = Promise.resolve();
  function serialize(work) {
    const next = pending.then(work);
    pending = next.catch(() => undefined);
    return next;
  }
  async function key(create) {
    let bytes;
    try { bytes = await readFile(keyname); }
    catch (error) {
      if (!create || error?.code !== "ENOENT") throw error;
      bytes = crypto.getRandomValues(new Uint8Array(32));
      await writeFile(keyname, bytes, { flag: "wx" });
    }
    return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  async function read() {
    try {
      const { iv, tag, data } = JSON.parse(await readFile(filename, "utf8"));
      const bytes = Buffer.concat([Buffer.from(data, "base64"), Buffer.from(tag, "base64")]);
      return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: Buffer.from(iv, "base64") }, await key(false), bytes,
      )));
    } catch (error) {
      if (error?.code === "ENOENT") return {};
      throw error;
    }
  }
  async function write(values) {
    if (!Object.keys(values).length) {
      await unlink(filename).catch(error => { if (error?.code !== "ENOENT") throw error; });
      return;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = Buffer.from(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, await key(true), Buffer.from(JSON.stringify(values)),
    ));
    const temp = filename + "." + crypto.randomUUID();
    try {
      await writeFile(temp, JSON.stringify({ v: 1, iv: Buffer.from(iv).toString("base64"),
        tag: data.subarray(-16).toString("base64"), data: data.subarray(0, -16).toString("base64") }), { flag: "wx" });
      await rename(temp, filename);
    } finally {
      await unlink(temp).catch(error => { if (error?.code !== "ENOENT") throw error; });
    }
  }
  const valid = value => typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value) &&
    !["constructor", "prototype", "__proto__"].includes(value);
  return {
    load: account => serialize(async () => valid(account) ? (await read())[account] ?? null : null),
    save: (account, password) => serialize(async () => {
      if (!valid(account) || typeof password !== "string" || !password) return;
      await write({ ...await read(), [account]: password });
    }),
    remove: account => serialize(async () => {
      const values = await read();
      if (valid(account) && Object.hasOwn(values, account)) {
        delete values[account];
        await write(values);
      }
    }),
  };
}
