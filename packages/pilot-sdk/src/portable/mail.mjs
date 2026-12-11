import { readMailConfig } from "@onethu/portable-sdk/services/calendar.js";
import { check, email, fail, operation, save, secret, string, tuple } from "@onethu/portable-sdk/services/extendedSupport.js";
import { runNativeMail } from "./platform.mjs";

export function createMailServices(runtime, store) {
  function folder(value) {
    if (!value || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) fail("MAIL_FOLDER_INVALID");
    return value;
  }
  function addresses(value, required) {
    if (/[\r\n\0]/.test(value)) fail("MAIL_ADDRESS_INVALID");
    const list = value.split(/[,;\s]+/).filter(Boolean);
    if ((required && !list.length) || list.length > 100 || list.some(v => !/^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$/.test(v))) fail("MAIL_ADDRESS_INVALID");
    return list;
  }
  async function run(action, ctx, fields = {}, override) {
    const epoch = runtime.epoch();
    const config = override ?? await readMailConfig(runtime, store);
    if (!config) fail("MAIL_NOT_CONFIGURED");
    check(runtime, ctx, epoch);
    if (action === "send" || action === "verify") await ctx.beforeWrite();
    const result = await runNativeMail(action, { ...config, ...fields, timeoutMs: Math.min(30000, ctx.deadline - Date.now()) });
    check(runtime, ctx, epoch);
    if (!result?.ok) fail(result?.code ?? "MAIL_REQUEST_FAILED");
    return result.value;
  }
  return [
    operation("mail.configure", "mail:write", async ([address, code], ctx) => {
      const config = { email: email(address), authCode: secret(code) };
      await run("verify", ctx, {}, config);
      await save(runtime, store, "mail", config, ctx);
      return { configured: true, email: config.email };
    }, { mutation: true, localOnly: true, parameters: tuple([string(254), { ...string(16384), writeOnly: true }]) }),
    operation("mail.status", "mail:read", async () => {
      const config = await readMailConfig(runtime, store);
      return { configured: !!config, email: config?.email ?? null };
    }),
    operation("mail.folders", "mail:read", (_args, ctx) => run("folders", ctx)),
    operation("mail.disconnect", "mail:write", async (_args, ctx) => {
      await save(runtime, store, "mail", null, ctx);
      return { configured: false };
    }, { mutation: true, localOnly: true }),
    operation("mail.list", "mail:read", ([name, limit], ctx) => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail("MAIL_LIMIT_INVALID");
      return run("list", ctx, { folder: folder(name), limit });
    }),
    operation("mail.search", "mail:read", ([name, query], ctx) => run("search", ctx, { folder: folder(name), query })),
    operation("mail.read", "mail:read", ([name, uid], ctx) => {
      if (!Number.isSafeInteger(uid) || uid < 1) fail("MAIL_UID_INVALID");
      return run("read", ctx, { folder: folder(name), uid });
    }),
    operation("mail.send", "mail:write", ([to, cc, subject, text], ctx) => {
      if (/[\r\n\0]/.test(subject)) fail("MAIL_SUBJECT_INVALID");
      return run("send", ctx, { to: addresses(to, true), cc: addresses(cc), subject, text });
    }),
  ];
}
