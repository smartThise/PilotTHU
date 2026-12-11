import assert from "node:assert/strict";
import test from "node:test";
import { createMobileCampus } from "./mobileCampus.ts";

const username = "2026000001";
const password = "test-only-password";
// Public generator point of the SM2 curve. This fixture uses no campus secrets.
const sm2Key = "0432c4ae2c1f1981195f9904466a39c9948fe30bbff2660be1715a4589334c74c7bc3736a2f4f6779c59bdcee36b692153d0a9877cc62a474002df32e52139f0a0";
const vpn = "https://webvpn.tsinghua.edu.cn";
const id = "https://id.tsinghua.edu.cn";
const successPage = url => `<p>登录成功。正在重定向到</p><a href="${url}">继续</a>`;

test("Android campus client signs in, verifies a code, reads Learn, and restores its own account", async () => {
  let stored = null;
  let clearCount = 0;
  const authActions = [];
  const seeded = [];
  const requests = [];
  const port = {
    async clear() { clearCount++; },
    async seed(url, pair, path, generation) { seeded.push({ url, pair, path, generation }); },
    async vault(action, value) {
      if (action === "read") return stored;
      stored = action === "write" ? value : null;
      return null;
    },
    async fetch(request) {
      const url = new URL(request.url);
      requests.push(url.origin + url.pathname);
      const params = new URLSearchParams(request.body);
      const reply = (body, finalUrl = url.href, status = 200) => ({
        status, url: finalUrl, sessionGeneration: clearCount, body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json" },
      });
      if (url.href === `${vpn}/login?oauth_login=true`) return reply(`<span id="sm2publicKey">${sm2Key}</span>`);
      if (url.href === `${id}/do/off/ui/auth/login/check`) {
        assert.equal(request.method, "POST");
        assert.equal(params.get("i_user"), username);
        assert.ok(params.get("i_pass")?.length > password.length);
        assert.ok(!request.body.includes(password));
        return reply("<html><head><title>二次认证</title></head><body></body></html>");
      }
      if (url.href === `${id}/b/doubleAuth/login`) {
        const action = params.get("action");
        authActions.push(action);
        if (action === "FIND_APPROACHES") return reply({ result: "success", object: { hasTotp: true } });
        if (action === "SEND_CODE") {
          assert.equal(params.get("type"), "totp");
          return reply({ result: "success" });
        }
        if (action === "VERITY_TOTP_CODE") {
          assert.equal(params.get("vericode"), "123456");
          return reply({ result: "success", object: { redirectUrl: "/fixture/after-2fa" } });
        }
      }
      if (url.href === `${id}/fixture/after-2fa`) return reply(successPage(`${vpn}/fixture/oauth`));
      if (url.href === `${vpn}/fixture/oauth`) return reply("<p>VPN connected</p>", `${vpn}/`);
      if (url.origin === id && url.pathname.startsWith("/do/off/ui/auth/login/form/")) {
        const target = url.pathname.endsWith("/0") ? `${vpn}/fixture/learn` : `${vpn}/fixture/info`;
        return reply(successPage(target));
      }
      if ((url.origin === "https://oauth.tsinghua.edu.cn" && url.pathname === "/lb-auth/lbredirect") || url.href === `${vpn}/fixture/learn`) {
        return reply("<p>Campus session</p>");
      }
      if (url.pathname.endsWith("/f/wlxt/index/course/student/")) {
        return reply('<input type="hidden" name="_csrf" value="fixture-learn-csrf">');
      }
      if (url.pathname.endsWith("/getCurrentAndNextSemester")) {
        assert.equal(url.searchParams.get("_csrf"), "fixture-learn-csrf");
        return reply({ result: { id: "2026-2027-1", kssj: "2026-09-14", jssj: "2027-01-18" } });
      }
      if (url.pathname.endsWith("/loadCourseBySemesterId/2026-2027-1/zh")) {
        return reply({ resultList: [{ wlkcid: "fixture-course", kcm: "数据结构", ywkcm: "Data Structures" }] });
      }
      if (url.pathname.endsWith("/zyListWj")) {
        return reply({ resultList: [{ zyid: "fixture-homework", bt: "编程作业", jzsjStr: "2026-12-16 23:59" }] });
      }
      if (/\/zyList(?:Yjwg|Ypg)$/.test(url.pathname)) return reply({ resultList: [] });
      if (url.pathname.endsWith("/kjxxbByWlkcidAndSizeForStudent")) {
        return reply({ resultList: [{ wjid: "fixture-file", bt: "课程讲义" }] });
      }
      if (url.pathname.endsWith("/onlineAppRedirect")) {
        return reply({ object: { roamingurl: `${vpn}/fixture/registrar` } });
      }
      if (url.href === `${vpn}/fixture/registrar`) return reply("<p>Registrar</p>");
      if (url.pathname.endsWith("/jxmh_out.do")) {
        return reply('m([{"nq":"2026-12-16","nr":"数据结构","kssj":"09:50","jssj":"11:25","dd":"六教"}])');
      }
      if (url.pathname.endsWith("/getUserInfoFromToken")) {
        return reply({ success: true, resultData: { loginuser: username } });
      }
      if (url.pathname.endsWith("/getCardUserinfo")) {
        return reply({ success: true, resultData: { baseAccount: { balance: 2094 } } });
      }
      if (url.pathname === "/wengine-vpn/cookie") return reply("XSRF-TOKEN=fixture-info-csrf");
      if (url.pathname.endsWith("/common/grjbxx")) {
        assert.equal(url.searchParams.get("_csrf"), "fixture-info-csrf");
        return reply({ result: "success", object: { ryh: username, xm: "测试学生" } });
      }
      throw new Error(`Unexpected fixture request to ${url.origin}${url.pathname}`);
    },
  };
  const request = (client, path, body) => client(`/__pilot/real/${path}`, body ? {
    method: "POST", body: JSON.stringify(body),
  } : undefined).then(response => response.json());
  const client = createMobileCampus(port);
  assert.equal((await request(client, "status")).session.state, "idle");
  assert.equal((await request(client, "call", { method: "learn.courses" })).code, "SESSION_NOT_READY");

  const login = await request(client, "auth", { action: "login", username, password });
  assert.equal(login.session.state, "2fa", JSON.stringify(login));
  assert.deepEqual(login.session.twoFactor.methods.map(m => m.type), ["totp"]);
  const verified = await request(client, "auth", { action: "verify", type: "totp", code: "123456" });
  assert.equal(verified.session.state, "ready", JSON.stringify({ verified, requests }));
  assert.deepEqual(authActions, ["FIND_APPROACHES", "SEND_CODE", "VERITY_TOTP_CODE"]);
  assert.equal(clearCount, 1);
  assert.equal(JSON.parse(stored).username, username);
  assert.ok(!stored.includes(password));

  const courses = await request(client, "call", { method: "learn.courses" });
  assert.ok(courses.ok, JSON.stringify(courses));
  assert.deepEqual(courses.value.map(c => [c.id, c.englishName]), [["fixture-course", "Data Structures"]]);

  const snapshot = await request(client, "snapshot");
  assert.ok(snapshot.ok, JSON.stringify(snapshot));
  assert.deepEqual(snapshot.errors, {});
  assert.equal(snapshot.user.name, "测试学生");
  assert.equal(snapshot.schedule[0].courseName, "数据结构");
  assert.equal(snapshot.card.balance, 20.94);
  assert.equal(snapshot.homework["fixture-course"][0].title, "编程作业");
  assert.equal(snapshot.files["fixture-course"][0].title, "课程讲义");
  assert.ok(seeded.some(seed => seed.generation === 1 && seed.pair === "XSRF-TOKEN=fixture-info-csrf"));

  const reopened = createMobileCampus(port);
  const restored = await request(reopened, "auth", { action: "restore" });
  assert.equal(restored.session.state, "ready", JSON.stringify(restored));
  assert.equal(restored.session.account, "***0001");
  assert.equal((await request(reopened, "auth", { action: "logout", confirm: true })).session.state, "idle");
  assert.equal(stored, null);
  assert.equal(clearCount, 2);
});
