import type { CardChannel } from "./campusIntent.ts";
import { requestPilotJson } from "./diagnostics.ts";

export const CARD_PORTAL = "https://webvpn.tsinghua.edu.cn/";
export const CARD_SESSION_HELP = "请先在 WebVPN 门户打开校园卡，再重试";

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function inCampusCardBankWindow(now = new Date()) {
  const time = clock.format(now);
  return time >= "06:00" && time <= "20:40";
}

export function requestCampusCardRecharge(amount: number, channel: CardChannel) {
  return requestPilotJson<{ ok?: boolean; url?: string; code?: string }>("/__pilot/card/recharge", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ amount, channel, confirm: true }),
  });
}
