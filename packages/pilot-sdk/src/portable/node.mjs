export function isIP(value) {
  if (typeof value !== "string") return 0;
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value) &&
      value.split(".").every(part => Number(part) <= 255)) return 4;
  if (!value.includes(":") || !/^[0-9a-f:.]+$/i.test(value)) return 0;
  try { new URL("http://[" + value + "]"); return 6; } catch { return 0; }
}
export function execFile(_file, _args, _opts, callback) {
  callback(new Error("DESKTOP_COMMAND_UNAVAILABLE"));
}
export function promisify(callback) {
  return (...args) => new Promise((resolve, reject) => callback(...args, (error, result) => error ? reject(error) : resolve(result)));
}
function unsupported() { throw new Error("DESKTOP_PROTOCOL_UNAVAILABLE"); }
export default { createServer: unsupported, homedir: unsupported, fileURLToPath: unsupported };
export const fileURLToPath = unsupported;
