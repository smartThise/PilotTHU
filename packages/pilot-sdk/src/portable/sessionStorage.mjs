import path from "path-browserify";
import { readFile, rename, stat, unlink, writeFile } from "./files.mjs";

/** Android has one WebView owner of the session and keeps the r5 file format. */
export function createPortableSessionStorage(dataDir, validate) {
  const file = path.join(dataDir, "session.json");
  let tail = Promise.resolve();
  let closed = false;
  return {
    directory: dataDir,
    async load() {
      if (closed) throw new Error("AUTH_SESSION_CLOSED");
      try {
        const metadata = await stat(file);
        if (!metadata.isFile() || metadata.nlink !== 1 || metadata.mode & 0o077 || metadata.size > 5_000_000) {
          throw new Error("AUTH_STORAGE_UNSAFE_PATH");
        }
        return validate(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    save(value) {
      if (closed) throw new Error("AUTH_SESSION_CLOSED");
      const snapshot = JSON.stringify(validate(value));
      const save = tail.then(async () => {
        const temp = file + "." + crypto.randomUUID();
        try {
          await writeFile(temp, snapshot, { flag: "wx" });
          await rename(temp, file);
        } finally {
          await unlink(temp).catch(error => { if (error?.code !== "ENOENT") throw error; });
        }
      });
      tail = save.catch(() => undefined);
      return save;
    },
    async close() { closed = true; await tail; },
  };
}
