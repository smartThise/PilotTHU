import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SERVICE = "app.pilotthu.client";

function runSecurityInteractive(commands) {
  return new Promise((resolve) => {
    if (process.platform !== "darwin" || process.env.PILOT_NO_KEYCHAIN === "1") {
      resolve({ ok: false, stdout: "" });
      return;
    }
    const child = execFile(
      "/usr/bin/security",
      ["-i"],
      { timeout: 2500, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        resolve({ ok: !err, stdout: String(stdout ?? "") });
      },
    );
    child.stdin?.end(`${commands.join("\n")}\n`);
  });
}

function safeAccount(account) {
  const s = String(account ?? "").trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(s) ? s : "";
}

function isDefaultMacDataDir(dataDir) {
  const def = path.resolve(path.join(os.homedir(), "Library", "Application Support", "PilotTHU"));
  return process.platform === "darwin" && path.resolve(dataDir) === def && process.env.PILOT_NO_KEYCHAIN !== "1";
}

async function ensureKey(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dataDir, ".cred.key");
  try {
    const existing = await readFile(keyPath);
    if (existing.length === 32) return existing;
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  const key = crypto.randomBytes(32);
  const tmp = path.join(dataDir, `.cred.key.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`);
  await writeFile(tmp, key, { mode: 0o600 });
  await rename(tmp, keyPath);
  if (process.platform !== "win32") await chmod(keyPath, 0o600).catch(() => undefined);
  return key;
}

async function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`);
  await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    await rename(tmp, filePath);
    if (process.platform !== "win32") await chmod(filePath, 0o600).catch(() => undefined);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

async function readEncryptedMap(dataDir) {
  const vaultPath = path.join(dataDir, ".cred.vault");
  try {
    const raw = JSON.parse(await readFile(vaultPath, "utf8"));
    const key = await readFile(path.join(dataDir, ".cred.key"));
    if (key.length !== 32 || !raw?.iv || !raw?.tag || !raw?.data) return {};
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(raw.iv, "base64"));
    decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(raw.data, "base64")), decipher.final()]).toString("utf8");
    const obj = JSON.parse(plain);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

async function writeEncryptedMap(dataDir, map) {
  const vaultPath = path.join(dataDir, ".cred.vault");
  if (Object.keys(map).length === 0) {
    await unlink(vaultPath).catch(() => undefined);
    return;
  }
  const key = await ensureKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(map), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  await atomicWriteFile(
    vaultPath,
    JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: tag.toString("base64"), data: encrypted.toString("base64") }),
  );
}

/**
 * Local protected credential vault used solely to silently roam Tsinghua campus sub-systems
 * (Learn, Card, GitLab, Cloud, Visit, Venue, Xiaoda) after launch when the user opts in.
 * On macOS default profile uses Login Keychain via stdin interactive mode (never argv),
 * falling back to AES-256-GCM 0600 files inside PilotTHU's isolated data directory.
 */
export function createCredVault(dataDir) {
  const useKeychain = isDefaultMacDataDir(dataDir);

  async function readKeychain(account) {
    const r = await runSecurityInteractive([`find-generic-password -w -s "${SERVICE}" -a "${account}"`]);
    if (!r.ok) return null;
    const line = r.stdout.split(/\r?\n/).map(value => value.trim()).filter(value => value && value !== "security>").at(-1);
    if (!line) return null;
    if (/^[0-9a-f]+$/i.test(line) && line.length % 2 === 0) {
      const decoded = Buffer.from(line, "hex").toString("utf8");
      if (decoded && !decoded.includes("\uFFFD")) return decoded;
    }
    return line;
  }

  return {
    async save(account, password) {
      const acct = safeAccount(account);
      if (!acct || typeof password !== "string" || !password) return;
      if (useKeychain) {
        const hex = Buffer.from(password, "utf8").toString("hex");
        const r = await runSecurityInteractive([
          `add-generic-password -U -s "${SERVICE}" -a "${acct}" -X ${hex} -T "/usr/bin/security"`,
        ]);
        if (r.ok && await readKeychain(acct) === password) {
          const map = await readEncryptedMap(dataDir);
          if (acct in map) {
            delete map[acct];
            await writeEncryptedMap(dataDir, map);
          }
          return;
        }
      }
      const map = await readEncryptedMap(dataDir);
      map[acct] = password;
      await writeEncryptedMap(dataDir, map);
    },

    async load(account) {
      const acct = safeAccount(account);
      if (!acct) return null;
      const map = await readEncryptedMap(dataDir);
      if (typeof map[acct] === "string" && map[acct]) return map[acct];
      return useKeychain ? readKeychain(acct) : null;
    },

    async remove(account) {
      const acct = safeAccount(account);
      if (useKeychain && acct) {
        await runSecurityInteractive([`delete-generic-password -s "${SERVICE}" -a "${acct}"`]);
      }
      const map = await readEncryptedMap(dataDir);
      if (acct && acct in map) {
        delete map[acct];
        await writeEncryptedMap(dataDir, map);
      } else if (!acct) {
        await writeEncryptedMap(dataDir, {});
      }
    },
  };
}
