import { Buffer } from "buffer";
import { sha256 } from "@noble/hashes/sha256";

export const webcrypto = globalThis.crypto;
export function randomUUID() {
  return webcrypto.randomUUID();
}
export function randomBytes(length) {
  return Buffer.from(webcrypto.getRandomValues(new Uint8Array(length)));
}
export function createHash(algorithm) {
  if (algorithm !== "sha256") throw new Error("UNSUPPORTED_DIGEST");
  const hash = sha256.create();
  const result = {
    update(value, encoding) {
      hash.update(typeof value === "string" ? Buffer.from(value, encoding) : value);
      return result;
    },
    digest(encoding) {
      const value = Buffer.from(hash.digest());
      return encoding ? value.toString(encoding) : value;
    },
  };
  return result;
}
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export default { webcrypto, randomBytes, randomUUID, createHash, timingSafeEqual };
