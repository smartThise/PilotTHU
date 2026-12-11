import { copyFile, cp, mkdir, rm } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const staged = new URL("src-tauri/gen/android/app/src/main/assets/pilot_runtime/", root);
await rm(staged, { recursive: true, force: true });
await mkdir(new URL("server/", staged), { recursive: true });
for (const file of [
  "index.mjs", "commandBridge.mjs", "commandClient.mjs", "learningSync.mjs",
  "localStores.mjs", "credVault.mjs", "sessionRecovery.mjs",
]) {
  await copyFile(new URL(`server/${file}`, root), new URL(`server/${file}`, staged));
}
await cp(new URL("server/sdk/", root), new URL("server/sdk/", staged), { recursive: true });
await cp(new URL("dist/", root), new URL("dist/", staged), { recursive: true });
