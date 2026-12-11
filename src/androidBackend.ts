import type { MobileRuntime, MobileRuntimePorts } from "../packages/pilot-sdk/portable.mjs";

type Invoke = typeof import("@tauri-apps/api/core")["invoke"];
type Command = { id: number; body: unknown };
let instance: Promise<MobileRuntime> | undefined;

async function consumeCommands(invoke: Invoke, runtime: MobileRuntime) {
  for (;;) {
    let message: Command | null;
    try {
      message = await invoke<Command | null>("pilot_android_command_next");
    } catch {
      // A destroyed WebView cannot complete an outstanding command.
      return;
    }
    if (message) {
      const { id, body } = message;
      void runtime.command(body).catch(() => ({ status: 400, payload: { ok: false, code: "COMMAND_REQUEST_FAILED" } }))
        .then(reply => invoke("pilot_android_command_reply", { id, reply })).catch(() => undefined);
    }
  }
}

async function file(invoke: Invoke, action: string, relative: string, options: Record<string, unknown> = {}) {
  return invoke("pilot_android_file", { action, relative, ...options });
}

export function startAndroidBackend(): Promise<MobileRuntime> {
  instance ??= (async () => {
    const [{ invoke }, { startBackend }] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("../packages/pilot-sdk/portable.mjs"),
    ]);
    const native = await invoke<{ port: number; data_dir: string }>("pilot_android_runtime");
    const ports: MobileRuntimePorts = {
      dataDir: native.data_dir,
      port: native.port,
      fetch: request => invoke("pilot_android_http", { request }),
      abort: id => invoke<void>("pilot_android_http_abort", { id }).catch(() => undefined),
      file: (action, relative, options) => file(invoke, action, relative, options),
      mail: (action, data) => invoke("pilot_android_mail", { action, data }),
      setToken: token => invoke<void>("pilot_android_command_token", { token }),
    };
    const runtime = await startBackend(ports);
    void consumeCommands(invoke, runtime);
    return runtime;
  })().catch(error => {
    instance = undefined;
    throw error;
  });
  return instance;
}

export async function androidBackendFetch(path: string, init?: RequestInit): Promise<Response> {
  return (await startAndroidBackend()).fetch(path, init);
}

export async function saveAndroidFile(source: string, name: string): Promise<boolean> {
  if (!source.startsWith("/__pilot/file/")) throw new Error("ANDROID_FILE_PATH_REJECTED");
  const response = await androidBackendFetch(source);
  if (!response.ok) throw new Error("ANDROID_FILE_UNAVAILABLE");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const encoded = (bytes as Uint8Array & { toBase64?: () => string }).toBase64?.() ??
    btoa(Array.from({ length: Math.ceil(bytes.length / 16384) }, (_, chunk) =>
      String.fromCharCode(...bytes.subarray(chunk * 16384, (chunk + 1) * 16384))).join(""));
  const { invoke } = await import("@tauri-apps/api/core");
  const path = ".download-" + crypto.randomUUID();
  await file(invoke, "write", path, { value: encoded, exclusive: true });
  try {
    return await invoke<boolean>("pilot_save_android_file", { path, name });
  } finally {
    await file(invoke, "unlink", path).catch(() => undefined);
  }
}
