import { createRoot } from "react-dom/client";
import { PilotApp } from "./PilotApp.tsx";
import { reportPilotError } from "./diagnostics.ts";
import { isAndroidRuntime } from "./runtimeBridge.ts";
import { startAndroidBackend } from "./androidBackend.ts";
import { getUiLocale, registerUiEnglish, ui } from "@pilotthu/gui";
import { UI_ENGLISH } from "./i18n/english.ts";
import { ONETHU_ENGLISH } from "./i18n/onethuEnglish.ts";
import "@pilotthu/gui/tokens.css";
import "@pilotthu/gui/pilot.css";
import "./pilot.css";

const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
registerUiEnglish({ ...ONETHU_ENGLISH, ...UI_ENGLISH });
document.documentElement.lang = getUiLocale();
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
if (isTauri && /Macintosh|Mac OS X/i.test(ua)) {
  document.documentElement.dataset.platform = "macos-tauri";
} else if (isTauri) {
  document.documentElement.dataset.platform = "tauri";
}

const root = document.getElementById("pilot-root");
window.addEventListener("error", event => reportPilotError("app.runtime", event.error));
window.addEventListener("unhandledrejection", event => reportPilotError("app.promise", event.reason));
function render(container: HTMLElement) {
  createRoot(container, {
    onCaughtError: error => reportPilotError("app.render", error),
    onUncaughtError: error => reportPilotError("app.render", error),
    onRecoverableError: error => reportPilotError("app.recovery", error),
  }).render(<PilotApp />);
}

if (root && isAndroidRuntime() && location.hostname === "tauri.localhost") {
  const start = () => {
    root.textContent = ui("正在启动 PilotTHU…");
    void startAndroidBackend().then(() => render(root)).catch(error => {
      reportPilotError("app.android-backend", error);
      root.textContent = ui("校园服务启动失败。");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "pt-pill";
      retry.textContent = ui("重试");
      retry.onclick = start;
      root.append(document.createElement("br"), retry);
    });
  };
  start();
} else if (root) render(root);
