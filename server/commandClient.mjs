#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { createInterface } from "node:readline";

const help = `PilotTHU · OneTHU command compatibility

  pilotthu status
  pilotthu commands [namespace]
  pilotthu search <terms>
  pilotthu schema <namespace.method>
  pilotthu call <namespace.method> [--args JSON | --args-file PATH] [--confirm]
  pilotthu <namespace> <method> [--args JSON | --args-file PATH] [--confirm]
  pilotthu learn export --output ABS_DIR [--semester ID] [--course ID] [--confirm | --dry-run]
  pilotthu learn_trace [kind:id]
  pilotthu gateway <action> [--confirm]
  pilotthu auth status | logout --confirm
  pilotthu mcp

Enable access in PilotTHU Settings → Command access. The same syntax works under
onethu when PilotTHU supplies that entry. Use --data-dir for a running profile.
`;

class CommandError extends Error {
  constructor(code, message = code, exitCode = 2) {
    super(message);
    Object.assign(this, { code, exitCode });
  }
}
const reject = (code, message, exitCode) => { throw new CommandError(code, message, exitCode); };
const safeCode = (code) => typeof code === "string" && /^[A-Z][A-Z0-9_]{1,80}$/.test(code);
const commandPath = fileURLToPath(import.meta.url);
const requestLimit = 42 * 1024 * 1024;
const packaged = commandPath.match(/^(.*\.app)\/Contents\/Resources\/[^]+$/)?.[1];

function defaultDataDir() {
  const home = os.homedir();
  return process.platform === "darwin" ? path.join(home, "Library", "Application Support", "PilotTHU")
    : path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "pilotthu");
}

function localRequest(socketPath, method, params, timeout) {
  return new Promise((resolve, rejectRequest) => {
    const body = JSON.stringify({ method, params });
    if (Buffer.byteLength(body) > requestLimit) return rejectRequest(new CommandError("REQUEST_TOO_LARGE"));
    const req = http.request({ socketPath, path: "/cli/v1", method: "POST", agent: false,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > 32 * 1024 * 1024) req.destroy(new CommandError("RESPONSE_TOO_LARGE"));
        else chunks.push(chunk);
      });
      res.on("error", rejectRequest);
      res.on("end", () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (data?.ok !== true) {
            const code = safeCode(data?.code) ? data.code : "INVALID_RESPONSE";
            return rejectRequest(new CommandError(code, code === "COMMAND_ACCESS_DISABLED"
              ? "Enable terminal and agent access in PilotTHU Settings." : code));
          }
          resolve(data.value);
        } catch { rejectRequest(new CommandError("INVALID_RESPONSE")); }
      });
    });
    const timer = setTimeout(() => req.destroy(new CommandError("TIMEOUT", "The command did not finish within its time budget.", 3)), timeout);
    req.on("close", () => clearTimeout(timer));
    req.on("error", rejectRequest);
    req.end(body);
  });
}

function createClient(dataDir, timeout) {
  let socket;
  async function findSocket() {
    const endpoint = await readFile(path.join(dataDir, "command-socket"), "utf8");
    const file = JSON.parse(endpoint);
    if (typeof file !== "string" || !/^\/tmp\/pilotthu-command-[A-Za-z0-9]+\/socket$/.test(file)) {
      throw new CommandError("INVALID_COMMAND_ENDPOINT");
    }
    const [directory, info] = await Promise.all([stat(path.dirname(file)), stat(file)]);
    const uid = process.getuid();
    if (!directory.isDirectory() || directory.uid !== uid || directory.mode & 0o077 ||
      !info.isSocket() || info.uid !== uid || info.mode & 0o077) throw new CommandError("INVALID_COMMAND_ENDPOINT");
    return file;
  }
  async function connect() {
    try { return await findSocket(); }
    catch (error) {
      if (error instanceof CommandError) throw error;
      if (!packaged || dataDir !== defaultDataDir()) throw new CommandError("PILOTTHU_NOT_RUNNING", "Open PilotTHU and try again.", 3);
    }
    await new Promise((resolve, fail) => execFile("/usr/bin/open", ["-g", "-a", packaged], error => {
      if (error) fail(new CommandError("PILOTTHU_NOT_RUNNING", "Open PilotTHU and try again.", 3));
      else resolve();
    }));
    const limit = Date.now() + Math.min(timeout, 12_000);
    while (Date.now() < limit) {
      try { return await findSocket(); }
      catch (error) { if (error instanceof CommandError) throw error; }
      await wait(180);
    }
    throw new CommandError("PILOTTHU_NOT_RUNNING", "Open PilotTHU and try again.", 3);
  }
  return {
    async call(method, params) {
      socket ??= await connect();
      try { return await localRequest(socket, method, params, timeout); }
      catch (error) {
        if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
          socket = undefined;
          throw new CommandError("PILOTTHU_NOT_RUNNING", "Open PilotTHU and try again.", 3);
        }
        throw error;
      }
    },
  };
}

async function readArguments(values) {
  if (values.args !== undefined && values["args-file"] !== undefined) reject("INVALID_ARGUMENT", "Use either --args or --args-file.");
  let text = values.args ?? "[]";
  if (values["args-file"] !== undefined) {
    const file = values["args-file"];
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > requestLimit) reject("INVALID_ARGS_FILE");
    text = await readFile(file, "utf8");
  }
  let args;
  try { args = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { reject("INVALID_ARGS"); }
  if (!Array.isArray(args)) reject("INVALID_ARGS", "Use a positional JSON array.");
  return args;
}

const callOperation = (client, operation, args, confirm) => client.call("service/call", { operation, args, confirm });
const getCatalog = (client) => client.call("service/list");
const validName = /^[a-z][\w]*(?:\.[a-z][\w-]*)+$/i;
const searchCatalog = (operations, query) => {
  const words = query.trim().toLowerCase().split(/\s+/);
  return operations.filter(op => words.every(word => (op.name + " " + op.description).toLowerCase().includes(word)));
};

async function serveMcp(client) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
  const toolMeta = (op) => ({
    name: op.name.replaceAll(".", "__"),
    description: op.description || op.name,
    inputSchema: { type: "object", properties: { args: op.parameters ?? { type: "array" } }, additionalProperties: false },
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); }
    catch { emit({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } }); continue; }
    if (!request || typeof request !== "object" || !Object.hasOwn(request, "id")) continue;
    const send = (key, value) => emit({ jsonrpc: "2.0", id: request.id, [key]: value });
    try {
      if (request.method === "initialize") {
        send("result", { protocolVersion: "2024-11-05", capabilities: { tools: {} },
          serverInfo: { name: "PilotTHU", version: "0.2.0" } });
      } else if (request.method === "ping") send("result", {});
      else if (request.method === "tools/list") {
        const { operations } = await getCatalog(client);
        send("result", { tools: operations.filter(op => !op.mutation).map(toolMeta) });
      } else if (request.method === "tools/call") {
        const { operations } = await getCatalog(client);
        const op = operations.find(item => !item.mutation && toolMeta(item).name === request.params?.name);
        if (!op) reject("UNKNOWN_OPERATION");
        const value = await callOperation(client, op.name, request.params?.arguments?.args ?? [], false);
        send("result", { content: [{ type: "text", text: JSON.stringify(value ?? null) }] });
      } else send("error", { code: -32601, message: "Unknown method." });
    } catch (error) {
      const code = safeCode(error.code) ? error.code : "COMMAND_FAILED";
      if (request.method === "tools/call") send("result", { isError: true, content: [{ type: "text", text: code }] });
      else send("error", { code: -32000, message: code });
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
    json: { type: "boolean" }, desktop: { type: "boolean" },
    timeout: { type: "string" }, "data-dir": { type: "string" },
    args: { type: "string" }, "args-file": { type: "string" }, confirm: { type: "boolean" },
    output: { type: "string" }, semester: { type: "string" }, course: { type: "string" }, "dry-run": { type: "boolean" },
  } });
  if (values.version) { console.log("0.2.0"); return; }
  if (values.help || positionals.length === 0) { process.stdout.write(help); return; }
  const timeout = Number(values.timeout ?? process.env.ONETHU_TIMEOUT_MS ?? 95_000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 600_000) reject("INVALID_TIMEOUT");
  const [command, ...rest] = positionals;
  const client = createClient(path.resolve(values["data-dir"] ?? process.env.PILOT_DATA_DIR ?? defaultDataDir()), timeout);
  const print = (value) => console.log(JSON.stringify(value ?? null, null, 2));
  const exporting = command === "learn" && rest[0] === "export" && rest.length === 1;
  const hasArgs = values.args !== undefined || values["args-file"] !== undefined;
  if (!exporting && ["output", "semester", "course", "dry-run"].some(key => values[key] !== undefined)) reject("INVALID_ARGUMENT");
  if (exporting) {
    if (hasArgs) reject("INVALID_ARGUMENT");
    const { exportLearn } = await import("./sdk/learn-export.mjs");
    const { report, exitCode } = await exportLearn(client, { ...values, dryRun: values["dry-run"] });
    print(report);
    process.exitCode = exitCode;
    return;
  }
  if (["status", "commands", "schema", "search", "mcp"].includes(command)) {
    if (hasArgs || values.confirm) reject("INVALID_ARGUMENT");
    if (command === "search" ? rest.length === 0 : command === "schema" ? rest.length !== 1
      : command === "commands" ? rest.length > 1 : rest.length !== 0) reject("INVALID_ARGUMENT");
    if (command === "mcp") return serveMcp(client);
    const { operations, ...info } = await getCatalog(client);
    if (command === "status") return print({ connected: true, ...info, operationCount: operations.length });
    if (command === "commands") return print(operations.filter(op => !rest[0] || op.name.startsWith(rest[0] + ".")));
    if (command === "search") return print(searchCatalog(operations, rest.join(" ")));
    const op = operations.find(op => op.name === rest[0] || rest[0] === "learn_trace" && op.name === "pilotthu.learn_trace");
    if (!op) reject("UNKNOWN_OPERATION");
    return print(op.parameters);
  }
  let operation;
  let args = await readArguments(values);
  if (command === "learn_trace") {
    if (rest.length > 1 || rest.length && hasArgs) reject("INVALID_ARGUMENT");
    operation = "pilotthu.learn_trace";
    if (rest.length) args = rest;
  } else if (command === "call" && rest.length === 1) operation = rest[0];
  else if (rest.length === 1) operation = command + "." + rest[0];
  else if (rest.length === 0 && validName.test(command)) operation = command;
  else reject("INVALID_ARGUMENT");
  if (!validName.test(operation)) reject("INVALID_OPERATION");
  if (operation === "auth.login") reject("PILOTTHU_INTERACTIVE_LOGIN", "Sign in through the PilotTHU window to share that session.");
  return print(await callOperation(client, operation, args, values.confirm === true));
}

void main().catch(error => {
  const code = safeCode(error.code) ? error.code : "COMMAND_FAILED";
  const message = error instanceof CommandError ? error.message : code;
  process.stderr.write(JSON.stringify({ error: { code, message } }) + "\n");
  process.exitCode = error.exitCode ?? 1;
});
