import { Buffer } from "buffer";
import path from "path-browserify";

let host;
export function configurePlatform(ports) {
  host = ports;
}
function platform() {
  if (!host) throw new Error("PORTABLE_RUNTIME_NOT_READY");
  return host;
}

function relativePath(filename) {
  const root = platform().dataDir;
  const target = path.resolve(root, String(filename));
  if (target !== root && !target.startsWith(root + "/")) {
    throw Object.assign(new Error("ANDROID_STORAGE_PATH_REJECTED"), { code: "ANDROID_STORAGE_PATH_REJECTED" });
  }
  return path.relative(root, target);
}

export async function disk(action, filename, options = {}) {
  const { file } = platform();
  try {
    return await file(action, relativePath(filename), {
      ...options, destination: options.destination === undefined ? undefined : relativePath(options.destination),
    });
  } catch (error) {
    const code = typeof error === "string" ? error : error?.code;
    if (code) throw Object.assign(new Error(code), { code });
    throw error;
  }
}

function bodyBytes(input, init) {
  const request = new Request("https://placeholder.invalid/", { method: "POST", body: input });
  const type = request.headers.get("content-type");
  if (type && !init.headers.has("content-type")) init.headers.set("content-type", type);
  return request.arrayBuffer().then(bytes => Buffer.from(bytes).toString("base64"));
}

export async function nativeFetch(input, init = {}) {
  const request = input instanceof Request ? input : null;
  const opts = { ...init, headers: new Headers(init.headers ?? request?.headers) };
  const signal = opts.signal ?? request?.signal;
  signal?.throwIfAborted();
  let url = new URL(request?.url ?? input);
  let method = String(opts.method ?? request?.method ?? "GET").toUpperCase();
  const source = opts.body ?? (request?.body ? await request.arrayBuffer() : null);
  let body = source === null ? null : await bodyBytes(source, opts);
  const requestId = crypto.randomUUID();
  const until = Date.now() + (opts.timeoutMs ?? 30_000);
  const abort = () => { void platform().abort?.(requestId); };
  signal?.addEventListener("abort", abort, { once: true });

  try {
    for (let hop = 0; hop < 15; hop++) {
      signal?.throwIfAborted();
      if (Date.now() >= until) throw new DOMException("Native request timed out", "TimeoutError");
      const reply = await platform().fetch({
        requestId, url: url.href, method, headers: [...opts.headers], body, timeoutMs: until - Date.now(),
      });
      signal?.throwIfAborted();
      const headers = new Headers(reply.headers);
      const location = headers.get("location");
      if (location && [301, 302, 303, 307, 308].includes(reply.status) && opts.redirect !== "manual") {
        if (opts.redirect === "error") throw new TypeError("Native redirect rejected");
        const next = new URL(location, url);
        if (next.origin !== url.origin) {
          ["authorization", "cookie", "proxy-authorization", "x-api-key"].forEach(key => opts.headers.delete(key));
        }
        if (reply.status === 303 && method !== "HEAD" || [301, 302].includes(reply.status) && method === "POST") {
          method = "GET";
          body = null;
          opts.headers.delete("content-type");
        }
        url = next;
        continue;
      }
      const noBody = method === "HEAD" || [204, 205, 304].includes(reply.status);
      const response = new Response(noBody ? null : Buffer.from(reply.body, "base64"), { status: reply.status, headers });
      Object.defineProperties(response, {
        url: { value: reply.url },
        redirected: { value: hop > 0 },
      });
      // Set-Cookie received by the native network layer, including distinct values
      // for a single hop. SDK transports must attribute each cookie to its scope.
      const cookies = reply.headers.filter(([key]) => key.toLowerCase() === "set-cookie").map(([, value]) => value);
      Object.defineProperty(response.headers, "getSetCookie", { value: () => [...cookies] });
      return response;
    }
    throw new TypeError("Native redirect limit exceeded");
  } catch (error) {
    signal?.throwIfAborted();
    if (typeof error === "string") throw Object.assign(new Error(error), { code: error });
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export function runNativeMail(action, data) {
  return platform().mail(action, data);
}

export const runtimeProcess = {
  platform: "android", pid: 1, env: {},
  cwd: () => platform().dataDir,
};
