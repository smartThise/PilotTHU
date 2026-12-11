import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkg = fileURLToPath(new URL("../", import.meta.url));
const upstream = path.resolve(process.env.ONETHU_UPSTREAM ?? path.join(pkg, "../../../OneTHU"));
const { build } = await import(pathToFileURL(path.join(upstream, "packages/sdk/node_modules/esbuild/lib/main.js")).href);
const source = (file) => path.join(upstream, "packages", file);

await build({
  absWorkingDir: source("sdk"),
  entryPoints: [path.join(pkg, "src/mobile.ts")],
  outfile: path.join(pkg, "mobile.mjs"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2020",
  minify: true,
  legalComments: "inline",
  banner: { js: "/* PilotTHU mobile campus runtime, based on OneTHU. See server/sdk/THIRD_PARTY_NOTICES.txt. */" },
  alias: {
    "@onethu/core": source("core/src/index.ts"),
    "@onethu/info-lib": source("info-lib/src/index.ts"),
    "@onethu/info-lib/network": source("info-lib/src/utils/network.ts"),
    "@onethu/mobile-auth-flow": source("sdk/src/auth/flow.ts"),
    "@onethu/mobile-identity-probe": source("sdk/src/node/identityProbe.ts"),
    buffer: path.join(upstream, "apps/desktop/node_modules/buffer/index.js"),
  },
  plugins: [{
    name: "portable-auth-error",
    setup(builder) {
      builder.onLoad({ filter: /(?:auth\/flow|node\/identityProbe)\.ts$/ }, async (args) => {
        const input = await readFile(args.path, "utf8");
        const storageImport = /import \{ authError \} from ['"](?:\.\.\/node\/|\.\/)storage\.js['"];?/;
        if (!storageImport.test(input)) throw new Error("Mobile auth error import changed in OneTHU");
        return {
          contents: input.replace(storageImport, "const authError = (code: string) => Object.assign(new Error(code), { code });"),
          loader: "ts",
          resolveDir: path.dirname(args.path),
        };
      });
    },
  }],
});
