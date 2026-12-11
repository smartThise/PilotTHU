import { Buffer } from "buffer";
import { disk } from "./platform.mjs";

export const constants = { O_RDONLY: 0, O_WRONLY: 1, O_CREAT: 64, O_EXCL: 128, O_NOFOLLOW: 0 };
export const mkdir = (name, opts = {}) => disk("mkdir", name, { exclusive: !opts.recursive });
export async function mkdtemp(prefix) {
  const directory = prefix + crypto.randomUUID();
  await mkdir(directory);
  return directory;
}
export const rename = (name, destination) => disk("rename", name, { destination });
export const link = (name, destination) => disk("link", name, { destination });
export const unlink = name => disk("unlink", name);
export const rmdir = name => disk("rmdir", name);
export const chmod = () => Promise.resolve(); // Native writes already enforce private permissions.
export async function lstat(name) {
  const stat = await disk("stat", name);
  return {
    ...stat,
    isFile: () => stat.file,
    isDirectory: () => stat.directory,
    isSymbolicLink: () => false, // Refused by disk before lookup.
  };
}
export const stat = lstat;
export async function realpath(name) {
  await stat(name);
  return name;
}
export async function access(name) { await stat(name); }
export async function readFile(name, encoding) {
  const bytes = Buffer.from(await disk("read", name), "base64");
  return encoding ? bytes.toString(encoding) : bytes;
}
export function writeFile(name, content, opts = {}) {
  return disk("write", name, {
    value: Buffer.from(content, opts.encoding).toString("base64"),
    exclusive: typeof opts.flag === "string" && opts.flag.includes("x"),
  });
}
export async function readdir(name, opts = {}) {
  const names = await disk("list", name);
  if (!opts.withFileTypes) return names;
  return Promise.all(names.map(async entry => ({ name: entry, ...await lstat(name + "/" + entry) })));
}
export async function rm(name, opts = {}) {
  try {
    const info = await lstat(name);
    if (!info.isDirectory()) return await unlink(name);
    if (opts.recursive) {
      for (const entry of await readdir(name)) await rm(name + "/" + entry, opts);
    }
    await rmdir(name);
  } catch (error) {
    if (!opts.force || error?.code !== "ENOENT") throw error;
  }
}
export async function open(name, flags) {
  const writing = typeof flags === "number" && (flags & constants.O_WRONLY) !== 0;
  let written = false;
  let pending = [];
  if (writing) {
    await writeFile(name, "", { flag: flags & constants.O_EXCL ? "wx" : "w" });
  } else {
    await stat(name);
  }
  async function flush() {
    if (!pending.length) return;
    const addition = Buffer.concat(pending);
    const previous = written ? await readFile(name) : null;
    await writeFile(name, previous ? Buffer.concat([previous, addition]) : addition);
    pending = [];
    written = true;
  }
  return {
    stat: () => stat(name),
    readFile: encoding => readFile(name, encoding),
    async writeFile(bytes) { pending.push(Buffer.from(bytes)); },
    async write(bytes, offset = 0, length = bytes.length) {
      pending.push(Buffer.from(bytes.subarray(offset, offset + length)));
      return { bytesWritten: length };
    },
    sync: flush,
    close: flush,
  };
}
