import crypto from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_STORE_BYTES = 8 * 1024 * 1024;
const MAX_BRAIN_BYTES = 4 * 1024 * 1024;

function err(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function accountHash(owner) {
  return crypto.createHash("sha256").update(String(owner)).digest("hex");
}

function emptyDb() {
  return { version: 1, vaults: [] };
}

function trimStr(value, maxLen, required = false, code = "INVALID_ARGUMENT") {
  if (value === undefined || value === null) {
    if (required) throw err(code, "缺少必填字段");
    return "";
  }
  if (typeof value !== "string") throw err(code, "字段类型必须是文本");
  const clean = value.trim();
  if (required && !clean) throw err(code, "字段不能为空");
  if (clean.length > maxLen) throw err(code, `文本超出上限 (${maxLen})`);
  return clean;
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

async function ensurePrivateDir(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(dirPath, 0o700).catch(() => undefined);
  }
}

async function atomicWriteJson(filePath, data, maxBytes) {
  const dir = path.dirname(filePath);
  await ensurePrivateDir(dir);
  const text = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw err("LOCAL_STORE_TOO_LARGE", "本地数据超出大小上限");
  }
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`);
  await writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
  try {
    await rename(tmp, filePath);
    if (process.platform !== "win32") {
      await chmod(filePath, 0o600).catch(() => undefined);
    }
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

export function createLocalStoreService(dataDir) {
  let queue = Promise.resolve();
  const serialize = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const fileFor = (owner) => path.join(dataDir, "accounts", accountHash(owner), "pilot-local.json");

  async function readDb(owner) {
    if (!owner) throw err("AUTH_REQUIRED", "请先登录账号");
    const target = fileFor(owner);
    try {
      const raw = await readFile(target, "utf8");
      if (Buffer.byteLength(raw, "utf8") > MAX_STORE_BYTES) return emptyDb();
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        vaults: Array.isArray(parsed?.vaults) ? parsed.vaults : [],
      };
    } catch (e) {
      if (e?.code === "ENOENT") return emptyDb();
      throw err("LOCAL_STORE_READ_FAILED", "读取本地数据失败");
    }
  }

  async function mutateDb(owner, mutator) {
    return serialize(async () => {
      const db = await readDb(owner);
      const result = await mutator(db);
      await atomicWriteJson(fileFor(owner), db, MAX_STORE_BYTES);
      return result;
    });
  }

  const tuple = (items, minItems = items.length) => ({
    type: "array",
    prefixItems: items,
    minItems,
    maxItems: items.length,
  });
  const strSchema = (maxLength, description) => ({ type: "string", maxLength, ...(description ? { description } : {}) });

  const defs = [
    {
      name: "vault.list",
      mutation: false,
      localOnly: true,
      description: "列出 PilotTHU 本地暂存箱列表（按当前账号隔离持久化）",
      parameters: tuple([], 0),
      run: async (owner) => {
        const db = await readDb(owner);
        const rows = db.vaults
          .slice()
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
          .map((b) => ({
            id: b.id,
            name: b.name,
            count: Array.isArray(b.items) ? b.items.length : 0,
            createdAt: b.createdAt,
            updatedAt: b.updatedAt,
          }));
        return { rows };
      },
    },
    {
      name: "vault.items",
      mutation: false,
      localOnly: true,
      description: "读取指定暂存箱内的全部条目",
      parameters: tuple([strSchema(128, "boxId")], 1),
      run: async (owner, args) => {
        const boxId = trimStr(args[0], 128, true, "VAULT_ID_INVALID");
        const db = await readDb(owner);
        const box = db.vaults.find((b) => b.id === boxId);
        if (!box) throw err("VAULT_NOT_FOUND", "未找到该暂存箱");
        return {
          id: box.id,
          name: box.name,
          updatedAt: box.updatedAt,
          rows: Array.isArray(box.items) ? box.items : [],
        };
      },
    },
    {
      name: "vault.create",
      mutation: true,
      localOnly: true,
      description: "创建一个新的本地暂存箱",
      parameters: tuple([strSchema(120, "name")], 1),
      run: async (owner, args) => {
        const name = trimStr(args[0], 120, true, "VAULT_NAME_INVALID");
        const now = Date.now();
        return mutateDb(owner, (db) => {
          const box = { id: newId("box"), name, createdAt: now, updatedAt: now, items: [] };
          db.vaults.push(box);
          return { id: box.id, name: box.name, count: 0, createdAt: now, updatedAt: now };
        });
      },
    },
    {
      name: "vault.rename",
      mutation: true,
      localOnly: true,
      description: "重命名本地暂存箱",
      parameters: tuple([strSchema(128, "boxId"), strSchema(120, "name")], 2),
      run: async (owner, args) => {
        const boxId = trimStr(args[0], 128, true, "VAULT_ID_INVALID");
        const name = trimStr(args[1], 120, true, "VAULT_NAME_INVALID");
        return mutateDb(owner, (db) => {
          const box = db.vaults.find((b) => b.id === boxId);
          if (!box) throw err("VAULT_NOT_FOUND", "未找到该暂存箱");
          box.name = name;
          box.updatedAt = Date.now();
          return { id: box.id, name: box.name, updatedAt: box.updatedAt };
        });
      },
    },
    {
      name: "vault.addText",
      mutation: true,
      localOnly: true,
      description: "向本地暂存箱追加一条文本记录",
      parameters: tuple([strSchema(128, "boxId"), strSchema(240, "title"), strSchema(16000, "body"), strSchema(120, "source")], 2),
      run: async (owner, args) => {
        const boxId = trimStr(args[0], 128, true, "VAULT_ID_INVALID");
        const title = trimStr(args[1], 240, true, "VAULT_TITLE_INVALID");
        const body = trimStr(args[2], 16000, false, "VAULT_BODY_INVALID");
        const source = trimStr(args[3], 120, false, "VAULT_SOURCE_INVALID") || "手动记录";
        const now = Date.now();
        return mutateDb(owner, (db) => {
          const box = db.vaults.find((b) => b.id === boxId);
          if (!box) throw err("VAULT_NOT_FOUND", "未找到该暂存箱");
          const item = { id: newId("vi"), title, body, type: "text", source, createdAt: now };
          box.items = Array.isArray(box.items) ? [item, ...box.items] : [item];
          box.updatedAt = now;
          return item;
        });
      },
    },
    {
      name: "vault.removeItem",
      mutation: true,
      localOnly: true,
      description: "从本地暂存箱移除指定条目",
      parameters: tuple([strSchema(128, "boxId"), strSchema(128, "itemId")], 2),
      run: async (owner, args) => {
        const boxId = trimStr(args[0], 128, true, "VAULT_ID_INVALID");
        const itemId = trimStr(args[1], 128, true, "VAULT_ITEM_ID_INVALID");
        return mutateDb(owner, (db) => {
          const box = db.vaults.find((b) => b.id === boxId);
          if (!box) throw err("VAULT_NOT_FOUND", "未找到该暂存箱");
          const before = Array.isArray(box.items) ? box.items.length : 0;
          box.items = (box.items ?? []).filter((it) => it.id !== itemId);
          if (box.items.length === before) throw err("VAULT_ITEM_NOT_FOUND", "未找到该条目");
          box.updatedAt = Date.now();
          return { removed: true, id: itemId };
        });
      },
    },
  ];

  const map = new Map(defs.map((d) => [d.name, d]));
  const metadata = defs.map(({ run: _run, ...meta }) => meta);

  return {
    metadata,
    get(name) {
      return map.get(name) ?? null;
    },
    async call(owner, name, args) {
      const def = map.get(name);
      if (!def) throw err("UNKNOWN_OPERATION", `未注册操作 ${name}`);
      return def.run(owner, Array.isArray(args) ? args : []);
    },
  };
}

export async function readBrainState(dataDir) {
  const target = path.join(dataDir, "pilotdna.json");
  try {
    const raw = await readFile(target, "utf8");
    if (Buffer.byteLength(raw, "utf8") > MAX_BRAIN_BYTES) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    return null;
  }
}

export async function writeBrainState(dataDir, state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw err("BRAIN_STATE_INVALID", "决策状态格式无效");
  }
  const target = path.join(dataDir, "pilotdna.json");
  await atomicWriteJson(target, state, MAX_BRAIN_BYTES);
}
