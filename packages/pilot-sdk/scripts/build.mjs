#!/usr/bin/env node
/**
 * Builds @pilotthu/sdk (based on OneTHU SDK) from upstream source checkout into
 * packages/pilot-sdk/dist/ and mirrors the self-contained runtime files to server/sdk/.
 * Applies targeted, assertion-checked transforms at bundle time without modifying OneTHU.
 */
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { CAMPUS_OPERATIONS, VENUE_SSO } from "./campus-operations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const distDir = path.join(pkgRoot, "dist");
const serverSdkDir = path.join(repoRoot, "server/sdk");
const upstream = path.resolve(process.env.ONETHU_UPSTREAM || path.join(repoRoot, "..", "OneTHU"));
const portable = process.argv.includes("--portable");
const portableSource = path.join(pkgRoot, "src/portable");
const require = createRequire(import.meta.url);

const esbuildEntry = path.join(upstream, "packages/sdk/node_modules/esbuild/lib/main.js");
const { build } = await import(pathToFileURL(esbuildEntry).href);

const applied = new Set();

function replaceExact(source, target, replacement, label) {
  if (!source.includes(target)) {
    throw new Error(`[@pilotthu/sdk build] patch anchor missing for "${label}"`);
  }
  applied.add(label);
  return source.replace(target, replacement);
}

const pilotSdkPatches = {
  name: "pilotthu-sdk-patches",
  setup(b) {
    // A department report can omit a course. The extension also queries by exact course code.
    b.onLoad({ filter: /packages\/core\/src\/zhjwxk\/client\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const anchor = "export async function fetchXkVolunteerByDept(";
      const lookup = `export async function fetchXkVolunteerForCourses(
  s: ZhjwxkSession, term: string, codes: string[],
): Promise<Record<string, XkVolRow>> {
  const { entry, semester } = await ensure(s, term);
  const endpoint = "/xkBks.xkBksZytjb.do";
  const landing = await proxyZhjwxkApi(s, entry, endpoint + "?m=tbzySearchBR&p_xnxq=" + semester);
  assertNotDenied(s, landing);
  const token = TOKEN_RE().exec(landing)?.[1];
  if (!token) return {};
  const result: Record<string, XkVolRow> = {};
  for (const code of codes) {
    const html = await postZhjwxkApi(s, entry, endpoint, {
      m: "tbzySearchBR", page: "-1", token, p_xnxq: semester,
      "p_sort.p1": "", "p_sort.p2": "", "p_sort.asc1": "true", "p_sort.asc2": "true",
      p_kch: code, p_kcm: "", p_lrdwnm: "",
    });
    assertNotDenied(s, html);
    for (const [key, row] of Object.entries(parseVolRows(html))) if (row.code === code) result[key] = row;
  }
  return result;
}

`;
      let contents = replaceExact(source, anchor, lookup + anchor, "selection-volunteer-course");
      // Reuse the registrar's normal session and parser for the English catalog.
      // Each locale keeps its own entry cache and retries.
      const start = contents.indexOf("async function ensure(");
      const end = contents.indexOf("function assertNotDenied(", start);
      if (start < 0 || end < 0) throw new Error("English registrar session patch anchors missing");
      let session = contents.slice(start, end)
        .replaceAll("ZHJWXK +", "registrarOrigin(s) +")
        .replaceAll('"https://zhjwxk.cic.tsinghua.edu.cn"', 'registrarOrigin(s).replace("http:", "https:")')
        .replaceAll(", ZHJWXK)", ", registrarOrigin(s))")
        .replaceAll("lastXkReloginAt", "registrarTiming(s).lastLogin")
        .replaceAll("xkFailCooldownUntil", "registrarTiming(s).cooldown")
        .replace('if (xkReloginHook) {', 'if (xkReloginHook && registrarOrigin(s) === ZHJWXK) {')
        .replace('"https://webvpn.tsinghua.edu.cn/wengine-vpn/cookie?method=get&host=zhjwxk.cic.tsinghua.edu.cn&scheme=http&path=/"',
          '`https://webvpn.tsinghua.edu.cn/wengine-vpn/cookie?method=get&host=${new URL(registrarOrigin(s)).hostname}&scheme=http&path=/`');
      contents = contents.slice(0, start) + session + contents.slice(end);
      contents = replaceExact(contents, "let lastXkReloginAt = 0;", `const registrarOrigin = (s: ZhjwxkSession) =>
  s.catalogLanguage === "en-US" ? "http://zhjwxkyw.cic.tsinghua.edu.cn" : ZHJWXK;
const zhRegistrarTiming = { lastLogin: 0, cooldown: 0 };
const enRegistrarTiming = { lastLogin: 0, cooldown: 0 };
const registrarTiming = (s: ZhjwxkSession) => s.catalogLanguage === "en-US" ? enRegistrarTiming : zhRegistrarTiming;`, "selection-english-origin");
      contents = replaceExact(contents, "let xkFailCooldownUntil = 0;", "", "selection-english-retry");
      contents = replaceExact(contents, "export interface ZhjwxkSession {", 'export interface ZhjwxkSession {\n  readonly catalogLanguage?: "en-US";', "selection-english-session");
      return { contents, loader: "ts" };
    });
    b.onLoad({ filter: /packages\/core\/src\/index\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const anchor = "  fetchXkVolunteerByDept,";
      return { contents: replaceExact(source, anchor, anchor + "\n  fetchXkVolunteerForCourses,", "selection-volunteer-export"), loader: "ts" };
    });
    // 1. Classify Learn WebVPN <title>登录超时</title> stub as an auth page so silent relogin runs.
    b.onLoad({ filter: /packages\/core\/src\/learn\/client\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      contents = replaceExact(
        contents,
        'if (html.length < 4000 && html.includes("__vpn_hostname_data") && html.includes("__vpn_app_hostname_data") && !businessMarkup && !learningNavigation) return "webvpn-guide";',
        'if (/<title>\\s*(?:登录超时|Session\\s+Timeout|超时)/i.test(markup)) return "learn-login-shell";\n  if (html.length < 4000 && html.includes("__vpn_hostname_data") && html.includes("__vpn_app_hostname_data") && !businessMarkup && !learningNavigation) return "webvpn-guide";',
        "learn-timeout-classify",
      );
      return { contents, loader: "ts" };
    });

    b.onLoad({ filter: /packages\/sdk\/src\/node\/madmodel\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      contents = replaceExact(contents, "let inflight: Promise<CachedToken> | null = null;", `let inflight: { epoch: number; user: string; promise: Promise<CachedToken> } | null = null;
  let credentialAttempt: { epoch: number; at: number } | undefined;`, "madmodel-renewal-state");
      contents = replaceExact(contents, "cachedToken.expiresAt - Date.now() <= RENEW_MARGIN_MS", "cachedToken.expiresAt <= Date.now()", "madmodel-retain-valid-token");
      contents = replaceExact(contents, `  async function ensureToken(force = false, signal?: AbortSignal): Promise<CachedToken> {
    if (!force) {
      const hit = activeToken();
      if (hit) return hit;
    }
    if (!runtime.status().authenticated || !runtime.session.username) {
      throw makeErr('SCHOOL_SESSION_REQUIRED', 'OneTHU 校园会话未登录');
    }
    if (inflight) return inflight;
    const expectedEpoch = runtime.epoch();
    const expectedUser = runtime.session.username;
    inflight = (async () => {`, `  async function ensureToken(force = false, callerSignal?: AbortSignal): Promise<CachedToken> {
    callerSignal?.throwIfAborted();
    const hit = force ? null : activeToken();
    if (hit && hit.expiresAt - Date.now() > RENEW_MARGIN_MS) return hit;
    const expectedEpoch = runtime.epoch();
    const expectedUser = runtime.session.username;
    if (!runtime.status().authenticated || !expectedUser) {
      throw makeErr('SCHOOL_SESSION_REQUIRED', 'OneTHU 校园会话未登录');
    }
    if (inflight?.epoch !== expectedEpoch || inflight.user !== expectedUser) {
      // One cancelled search must not abort renewal for the next search.
      const promise = renewToken(expectedEpoch, expectedUser, AbortSignal.timeout(16_000));
      const renewal = { epoch: expectedEpoch, user: expectedUser, promise };
      inflight = renewal;
      void promise.finally(() => { if (inflight === renewal) inflight = null; }).catch(() => undefined);
    }
    try {
      const token = await inflight.promise;
      callerSignal?.throwIfAborted();
      return token;
    } catch (error) {
      callerSignal?.throwIfAborted();
      const fallback = hit && activeToken() === hit ? hit : null;
      if (fallback) return fallback;
      throw error;
    }
  }

  async function renewToken(expectedEpoch: number, expectedUser: string, signal: AbortSignal): Promise<CachedToken> {`, "madmodel-share-renewal");
      contents = replaceExact(contents, `      runtime.assertCurrent(expectedEpoch);
      if (runtime.session.username !== expectedUser) {`, `      runtime.assertCurrent(expectedEpoch);
      if (runtime.session.username !== expectedUser || !runtime.status().authenticated) {
        throw makeErr('AUTH_SESSION_CHANGED', '校园账号会话已切换');
      }
      if (!exchanged && !signal.aborted && runtime.info.hasIdCredentials() &&
          !(credentialAttempt?.epoch === expectedEpoch && Date.now() - credentialAttempt.at < 60_000)) {
        credentialAttempt = { epoch: expectedEpoch, at: Date.now() };
        stage = 'sso-renew';
        const capture = { ticket: null as string | null };
        await runtime.info.ensureDirectIdLogin(SSO_FORM, { consumeDirect: async (raw: string) => {
          signal.throwIfAborted();
          runtime.assertCurrent(expectedEpoch);
          const callback = new URL(webvpnDecodeUrl(raw) || raw, SSO_FORM);
          if (callback.origin !== SITE || callback.pathname !== '/authLogin' ||
              callback.username || callback.password || callback.hash) return false;
          capture.ticket = callback.searchParams.get('ticket');
          return Boolean(capture.ticket);
        } }).catch(() => false);
        signal.throwIfAborted();
        runtime.assertCurrent(expectedEpoch);
        if (capture.ticket) exchanged = await exchangeTicket(capture.ticket, signal);
      }
      runtime.assertCurrent(expectedEpoch);
      if (runtime.session.username !== expectedUser || !runtime.status().authenticated) {`, "madmodel-restore-id-session");
      contents = replaceExact(contents, `    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }`, "  }", "madmodel-renewal-return");
      return { contents, loader: "ts" };
    });

    // 2. Wire reloginHook + credentialProvider + session persist into NodeSession.ensureLearnReady.
    b.onLoad({ filter: /packages\/sdk\/src\/node\/session\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      contents = replaceExact(
        contents,
        "const candidate=new LearnClient(http);\n      const promise=(async()=>{\n        try{\n          const ready=await candidate.resume();check();\n          if(!ready||!candidate.csrfToken)throw authError('LEARN_SESSION_UNAVAILABLE');\n          learn.applyCsrf(candidate.csrfToken);warnings.delete('LEARN_SESSION_UNAVAILABLE');",
        "const candidate=new LearnClient(http);\n      candidate.reloginHook=learn.reloginHook;\n      candidate.credentialProvider=learn.credentialProvider;\n      const promise=(async()=>{\n        try{\n          let ready=await candidate.resume();check();\n          if((!ready||!candidate.csrfToken)&&learn.reloginHook){\n            const roamed=await learn.reloginHook().catch(()=>false);check();\n            if(roamed){ready=await candidate.resume().catch(()=>false);check();}\n          }\n          if(!ready||!candidate.csrfToken)throw authError('LEARN_SESSION_UNAVAILABLE');\n          learn.applyCsrf(candidate.csrfToken);warnings.delete('LEARN_SESSION_UNAVAILABLE');\n          await persist().catch(()=>undefined);",
        "session-ensure-learn-roam",
      );
      contents = replaceExact(contents, "  function restore():Promise<ReturnType<typeof status>> {",
        `  async function revalidateUniversitySession():Promise<boolean> {
    const expected=epoch(),revision=cookieRevision;
    if(explicitLogout||!session.username||flow.status().pending)return false;
    const valid=await probe();
    assertCurrent(expected);
    if(revision!==cookieRevision)throw authError('AUTH_SESSION_CHANGED');
    if(!valid){session.state='idle';invalidateLearn();}
    return valid;
  }
  function restore():Promise<ReturnType<typeof status>> {`, "session-revalidate-university");
      contents = replaceExact(contents, "createServiceTransport,restore,login,twoFactor,logout,status",
        "createServiceTransport,restore,revalidateUniversitySession,login,twoFactor,logout,status", "session-revalidate-export");
      contents = replaceExact(contents, "info.setRenewers({info:probe,card:probe});",
        `let cardRenewal: { epoch: number; at: number; result: Promise<boolean> } | undefined;
  let cardCredentialAttempt: { epoch: number; at: number } | undefined;
  info.setRenewers({info:probe,card:()=>{
    const current = epoch();
    if (cardRenewal?.epoch === current && Date.now() - cardRenewal.at < 45_000) return cardRenewal.result;
    const signal = AbortSignal.timeout(8_000);
    const result = (async()=>{
      const origin = 'https://card.tsinghua.edu.cn';
      if (await ensureCampusService(origin, signal).then(()=>true,()=>false)) return true;
      assertCurrent(current);
      if (signal.aborted || !info.hasIdCredentials() ||
          (cardCredentialAttempt?.epoch === current && Date.now() - cardCredentialAttempt.at < 300_000)) return false;
      cardCredentialAttempt = { epoch: current, at: Date.now() };
      const form = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/eea30cbedcaf97c69d28b2d92f22a259/0?/userindex';
      const ok = await info.ensureDirectIdLogin(form, { consumeDirect: async (raw: string) => {
        assertCurrent(current);
        const target = new URL(raw, form);
        if (target.origin !== origin || target.username || target.password) return false;
        const reply = await http.request(webvpnWrap(target.href), { redirect: 'follow', signal });
        await reply.body?.cancel();
        assertCurrent(current);
        return reply.ok;
      }});
      if (ok) await persist();
      return ok;
    })().catch(()=>false);
    cardRenewal = { epoch: current, at: Date.now(), result };
    return result;
  }});`, "session-renew-campus-card");
      return { contents, loader: "ts" };
    });

    // 3. Expose coreRuntime/coreStore handles and brand list() output as PilotTHU SDK (based on OneTHU SDK).
    b.onLoad({ filter: /packages\/sdk\/src\/index\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      contents = replaceExact(
        contents,
        "return {name:'OneTHU CLI',version:VERSION,",
        "return {name:'PilotTHU SDK (based on OneTHU SDK)',version:VERSION,",
        "sdk-list-brand",
      );
      contents = replaceExact(
        contents,
        "return {\n    desktop,campusGateway,dataDir:runtime.dataDir,",
        "return {\n    coreRuntime:runtime,coreStore:store,desktop,campusGateway,dataDir:runtime.dataDir,",
        "sdk-expose-core-handles",
      );
      return { contents, loader: "ts" };
    });

    b.onLoad({ filter: /packages\/core\/src\/info\/client\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      // Reuse an authenticated registrar session before attempting portal roaming.
      contents = replaceExact(contents,
        "async getSchedule(startDate: string, endDate: string): Promise<ScheduleEntry[]> {\n    return this.#withRenew(async () => {\n      await this.#ensureZhjw();",
        "async getSchedule(startDate: string, endDate: string): Promise<ScheduleEntry[]> {\n    const read = async (): Promise<ScheduleEntry[]> => {",
        "schedule-reuse-registrar-session");
      contents = replaceExact(contents,
        "      if (entries.length > 0) return entries;\n      // 夏季学期兜底",
        `      return entries;
    };
    let entries: ScheduleEntry[];
    try {
      entries = await read();
    } catch (error) {
      if (!(error instanceof AuthRequiredError)) throw error;
      entries = await this.#withRenew(async () => {
        this.#zhjwRoamed = false;
        await this.#ensureZhjw();
        return read();
      });
    }
    if (entries.length > 0) return entries;
    // 夏季学期兜底`, "schedule-roam-on-auth-error");
      contents = replaceExact(contents,
        "      return this.#crScheduleFallback(startDate, endDate);\n    });",
        "    return this.#crScheduleFallback(startDate, endDate);", "schedule-keep-summer-fallback");
      contents = replaceExact(contents,
        "options: { consumeServiceTicket?: boolean } = {}",
        "options: { consumeServiceTicket?: boolean; consumeDirect?: (url: string) => Promise<boolean> } = {}",
        "venue-direct-id-option",
      );
      contents = replaceExact(contents,
        "return options.consumeServiceTicket ? this.#consumeIdTicketUrl(out.ticketUrl, formUrl) : true;",
        "if (options.consumeDirect) return options.consumeDirect(out.ticketUrl);\n        return options.consumeServiceTicket ? this.#consumeIdTicketUrl(out.ticketUrl, formUrl) : true;",
        "venue-direct-id-callback",
      );
      contents = replaceExact(contents,
        "async confirmIdCheckSingle(formUrl: string): Promise<boolean>",
        "async confirmIdCheckSingle(formUrl: string, options: { consumeDirect?: (url: string) => Promise<boolean> } = {}): Promise<boolean>",
        "venue-direct-check-single-option",
      );
      contents = replaceExact(contents,
        "return this.#consumeIdTicketUrl(out.ticketUrl, formUrl);",
        "return options.consumeDirect ? options.consumeDirect(out.ticketUrl) : this.#consumeIdTicketUrl(out.ticketUrl, formUrl);",
        "venue-direct-check-single-callback",
      );
      contents = replaceExact(contents, "#withCardSession<T>(op: () => Promise<T>): Promise<T> {",
        "#withCardSession<T>(op: () => Promise<T>, retry = true): Promise<T> {", "card-session-retry-policy");
      contents = replaceExact(contents, "if (!(e instanceof AuthRequiredError) || !this.#renewCard) throw e;",
        "if (!retry || !(e instanceof AuthRequiredError) || !this.#renewCard) throw e;", "card-session-retry-guard");
      const cardStart = contents.indexOf("  async cardRechargeQrcode(");
      const cardEnd = contents.indexOf("  #dormRoamed", cardStart);
      const cardWrites = contents.slice(cardStart, cardEnd);
      if (cardStart < 0 || cardEnd < 0 || cardWrites.split("\n    });\n  }").length !== 3) {
        throw new Error("Campus Card recharge patch anchors missing");
      }
      contents = contents.slice(0, cardStart) + cardWrites.replaceAll("\n    });\n  }", "\n    }, false);\n  }") + contents.slice(cardEnd);
      applied.add("card-recharge-no-write-retry");
      return { contents, loader: "ts" };
    });

    // 4. Allow Venue SSO exchange to confirm checkSingle or perform silent direct ID login using in-memory creds.
    b.onLoad({ filter: /packages\/sdk\/src\/catalog\.json$/ }, async (args) => {
      const catalog = JSON.parse(await readFile(args.path, "utf8"));
      const page = catalog.find(op => op.name === "venue.currentPage");
      if (!page?.parameters?.items?.[0]?.properties) throw new Error("Venue parameters missing");
      Object.assign(page.parameters.items[0].properties, {
        devKindUuid: { type: "string", maxLength: 128 },
        classTypeEnum: { enum: ["BUILDING", "ROOM"] },
        sceneUseType: { enum: ["NORMAL", "SPORT_GROUP", "SPORT_PERSON"] },
      });
      applied.add("venue-site-filters");
      return { contents: JSON.stringify(catalog), loader: "json" };
    });

    b.onLoad({ filter: /packages\/sdk\/src\/services\/school\.ts$/ }, async (args) => {
      let contents = await readFile(args.path, "utf8");
      const venueBlock = /    const cas = await venue\.casAddress\([^\n]*\n[\s\S]*?venueEpoch = epoch;/;
      const currentVenueBlock = venueBlock.exec(contents)?.[0];
      if (!currentVenueBlock) throw new Error("Venue SSO block missing");
      contents = replaceExact(contents, currentVenueBlock, "    " + VENUE_SSO.trim(), "venue-silent-sso");
      contents = replaceExact(contents,
        "  bind('gitlab', helper, {",
        CAMPUS_OPERATIONS + "\n  bind('gitlab', helper, {",
        "campus-services-and-venue-facets",
      );
      contents = replaceExact(contents,
        "  async function ensureVenue() {",
        "  let venueLoginFlight: { epoch: number; promise: Promise<void> } | undefined;\n  let venueGeneration = 0;\n  async function exchangeVenue() {",
        "venue-session-exchange",
      );
      contents = replaceExact(contents,
        "  const withVenue = (fn:ServiceOperation['run']) => async (args:any[],ctx:OperationContext) => {await ensureVenue();return fn(args,ctx);};",
        `  async function ensureVenue() {
    const epoch = runtime.epoch();
    if (venueEpoch === epoch) return;
    if (venueLoginFlight?.epoch === epoch) return venueLoginFlight.promise;
    const promise = exchangeVenue().then(() => { venueGeneration++; }).finally(() => {
      if (venueLoginFlight?.promise === promise) venueLoginFlight = undefined;
    });
    venueLoginFlight = { epoch, promise };
    return promise;
  }
  const withVenue = (fn:ServiceOperation['run'], mutation = false) => async (args:any[],ctx:OperationContext) => {
    await ensureVenue();
    const epoch = runtime.epoch();
    const generation = venueGeneration;
    try { return await fn(args,ctx); }
    catch (error) {
      if ((error as Error)?.name !== 'VenueAuthRequiredError') throw error;
      runtime.assertCurrent(epoch);
      if (venueEpoch === epoch && venueGeneration === generation) venueEpoch = -1;
      if (mutation) throw error;
      await ensureVenue();
      await ctx.beforeWrite();
      return fn(args,ctx);
    }
  };`,
        "venue-session-renewal",
      );
      contents = replaceExact(contents,
        "withVenue(([id],ctx) => venue.cancelReserve(id,ctx.beforeWrite))",
        "withVenue(([id],ctx) => venue.cancelReserve(id,ctx.beforeWrite), true)",
        "venue-no-write-retry",
      );
      return { contents, loader: "ts" };
    });
  },
};

if (portable) {
  const sdk = path.join(upstream, "packages/sdk/src");
  const src = name => path.join(portableSource, name);
  const builtins = new Map([
    ["node:buffer", require.resolve("buffer/")], ["node:path", require.resolve("path-browserify")],
    ["node:crypto", src("crypto.mjs")], ["node:fs", src("files.mjs")], ["node:fs/promises", src("files.mjs")],
    ...["child_process", "util", "net", "os", "url", "http"].map(name => ["node:" + name, src("node.mjs")]),
  ]);
  await build({
    absWorkingDir: path.join(upstream, "packages/sdk"),
    entryPoints: [src("backend.mjs")],
    outfile: path.join(pkgRoot, "portable.mjs"),
    bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true,
    legalComments: "inline", inject: [src("inject.mjs")],
    banner: { js: "/* PilotTHU campus runtime for Android WebView, based on OneTHU SDK. */" },
    alias: {
      "@onethu/sdk-src": src("sdk.mjs"),
      "@onethu/gateway/policy": path.join(upstream, "packages/gateway/src/policy.mjs"),
      "@onethu/gateway/routes": path.join(upstream, "packages/gateway/src/routes.mjs"),
      "@onethu/core": path.join(upstream, "packages/core/src/index.ts"),
      "@onethu/info-lib/network": path.join(upstream, "packages/info-lib/src/utils/network.ts"),
      "@onethu/info-lib": path.join(upstream, "packages/info-lib/src/index.ts"),
      "@onethu/portable-washer": path.join(upstream, "packages/core/src/info/washer.ts"),
      buffer: require.resolve("buffer/"),
    },
    plugins: [{
      name: "pilotthu-android-platform",
      setup(builder) {
        builder.onResolve({ filter: /^node:/ }, args => {
          if (!builtins.has(args.path)) throw new Error("Unported campus dependency: " + args.path + " in " + args.importer);
          return { path: builtins.get(args.path) };
        });
        builder.onResolve({ filter: /^@onethu\/portable-sdk\// }, args => ({
          path: path.join(sdk, args.path.slice("@onethu/portable-sdk/".length).replace(/\.js$/, ".ts")),
        }));
        builder.onResolve({ filter: /^\.\/mail\.js$/ }, args => {
          if (args.importer === path.join(sdk, "services/extended.ts")) return { path: src("mail.mjs") };
        });
        builder.onResolve({ filter: /^\.\/sdk\/index\.mjs$/ }, args => {
          if (["commandBridge.mjs", "learningSync.mjs"].some(name => args.importer === path.join(repoRoot, "server", name))) {
            return { path: path.join(repoRoot, "packages/pilot-brain/src/learningSync.ts") };
          }
        });
        builder.onLoad({ filter: /\/sdk\/src\/node\/storage\.ts$/ }, async args => {
          const input = await readFile(args.path, "utf8");
          const definitions = input.slice(input.indexOf("export function authError"), input.indexOf("const isMissing"));
          const validation = input.slice(input.indexOf("function validateSession"), input.indexOf("export async function openSessionStorage"));
          if (!definitions.includes("function gatewayCache") || !validation.includes("export function validateDesktopSession")) {
            throw new Error("OneTHU session validation entry changed");
          }
          return { loader: "ts", contents: `
            import type { SessionData } from '@onethu/core';
            import { isDynamicCampusOrigin } from '@onethu/gateway/policy';
            import { createPortableSessionStorage } from ${JSON.stringify(src("sessionStorage.mjs"))};
            ${definitions.replace(/const noFollow = [^;]+;/, "")}
            ${validation}
            export const openSessionStorage = async (dir: string) => createPortableSessionStorage(dir, validateSession);
          ` };
        });
        builder.onLoad({ filter: /\/sdk\/src\/node\/campusDirect\.ts$/ }, () => ({ loader: "js",
          contents: `export { nativeFetch as campusDirectFetch } from ${JSON.stringify(src("platform.mjs"))};`,
        }));
        builder.onLoad({ filter: /\/sdk\/src\/node\/deviceName\.ts$/ }, () => ({ loader: "js",
          contents: `import { formatTrustDeviceName } from '@onethu/core';
            export const trustDeviceName = async () => formatTrustDeviceName('PilotTHU', 'Android');`,
        }));
        builder.onLoad({ filter: /\/sdk\/src\/notifications\/storage\.mjs$/ }, async args => {
          const input = await readFile(args.path, "utf8");
          return { loader: "js", contents: replaceExact(input, "let cursor = path.parse(target).root;", `
            let cursor = process.cwd();
            if (path.resolve(target) !== cursor && !path.resolve(target).startsWith(cursor + path.sep)) {
              fail('NOTIFICATION_STORAGE_UNSAFE_PATH');
            }`, "mobile-notification-storage-root") };
        });
      },
    }, pilotSdkPatches],
  });
  process.exit(0);
}

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const result = await build({
  absWorkingDir: path.join(upstream, "packages/sdk"),
  entryPoints: {
    index: path.join(pkgRoot, "src/entry.ts"),
    "learn-export": path.join(upstream, "packages/cli/src/export.mjs"),
    worker: path.join(upstream, "packages/sdk/src/plugins/worker.mjs"),
    washer: path.join(upstream, "packages/core/src/info/washer.ts"),
  },
  bundle: true,
  outdir: distDir,
  outExtension: { ".js": ".mjs" },
  platform: "node",
  format: "esm",
  target: "node20",
  metafile: true,
  plugins: [pilotSdkPatches],
  banner: {
    js: "/* PilotTHU SDK (based on OneTHU SDK) */\nimport { createRequire as __nodeCreateRequire } from 'node:module'; const require = __nodeCreateRequire(import.meta.url);",
  },
  alias: {
    "@onethu/sdk-src": path.join(upstream, "packages/sdk/src/index.ts"),
    "@onethu/gateway/manager": path.join(upstream, "packages/gateway/src/manager.mjs"),
    "@onethu/gateway/policy": path.join(upstream, "packages/gateway/src/policy.mjs"),
    "@onethu/gateway/routes": path.join(upstream, "packages/gateway/src/routes.mjs"),
    "@onethu/core": path.join(upstream, "packages/core/src/index.ts"),
    "@onethu/info-lib/network": path.join(upstream, "packages/info-lib/src/utils/network.ts"),
    "@onethu/info-lib": path.join(upstream, "packages/info-lib/src/index.ts"),
  },
  external: ["bufferutil", "utf-8-validate"],
  logLevel: "warning",
});

for (const expected of ["madmodel-renewal-state", "madmodel-retain-valid-token", "madmodel-share-renewal", "madmodel-restore-id-session", "madmodel-renewal-return", "schedule-reuse-registrar-session", "schedule-roam-on-auth-error", "schedule-keep-summer-fallback", "learn-timeout-classify", "session-ensure-learn-roam", "session-revalidate-university", "session-revalidate-export", "session-renew-campus-card", "card-session-retry-policy", "card-session-retry-guard", "card-recharge-no-write-retry", "sdk-list-brand", "sdk-expose-core-handles", "venue-silent-sso", "venue-direct-id-option", "venue-direct-id-callback", "venue-direct-check-single-option", "venue-direct-check-single-callback", "venue-site-filters", "campus-services-and-venue-facets", "venue-session-exchange", "venue-session-renewal", "venue-no-write-retry", "selection-volunteer-course", "selection-volunteer-export", "selection-english-origin", "selection-english-retry", "selection-english-session"]) {
  if (!applied.has(expected)) {
    throw new Error(`[@pilotthu/sdk build] patch "${expected}" did not execute`);
  }
}

const notices = [
  "PilotTHU SDK (@pilotthu/sdk) — based on OneTHU SDK.\n",
  "Bundled third-party dependency notices follow.\n",
];
const seen = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  let dir = path.dirname(path.resolve(upstream, "packages/sdk", input));
  while (dir !== path.dirname(dir)) {
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
      if (pkg.name) {
        seen.set(`${pkg.name}@${pkg.version}`, { dir, pkg });
        break;
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    dir = path.dirname(dir);
  }
}
for (const [name, { dir, pkg }] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
  const files = (await readdir(dir)).filter((f) => /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i.test(f));
  const blocks = [];
  for (const file of files) {
    try {
      blocks.push(`${file}\n${await readFile(path.join(dir, file), "utf8")}`);
    } catch {
      /* ignore dirs */
    }
  }
  notices.push(`\n${"=".repeat(72)}\n${name}\nDeclared license: ${pkg.license ?? "See upstream"}\n${blocks.join("\n\n")}`);
}
await writeFile(path.join(distDir, "THIRD_PARTY_NOTICES.txt"), notices.join("\n"), "utf8");

// Mirror into server/sdk/ for self-contained Tauri bundling.
await rm(serverSdkDir, { recursive: true, force: true });
await mkdir(serverSdkDir, { recursive: true });
for (const file of ["index.mjs", "worker.mjs", "washer.mjs", "learn-export.mjs", "THIRD_PARTY_NOTICES.txt"]) {
  await copyFile(path.join(distDir, file), path.join(serverSdkDir, file));
}

process.stdout.write(`Built @pilotthu/sdk (patches: ${[...applied].join(", ")}) -> ${distDir} & ${serverSdkDir}\n`);
