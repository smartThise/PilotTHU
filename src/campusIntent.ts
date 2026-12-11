import { campusDate, shiftCampusDate } from "./campusAgenda.ts";

export type CardChannel = "alipay" | "wechat" | "bank";
export type SeatVisitPreference = { part?: "morning" | "afternoon" | "evening"; from?: string; until?: string };

export type CampusIntent =
  | { kind: "seat"; query: string; seat: string; date: string; day: 0 | 1 | null; timeRequested: boolean; modelSeat: boolean;
      visit?: SeatVisitPreference; autoPick?: boolean; needCalendar?: boolean }
  | { kind: "recharge"; amount?: string; channel: CardChannel | "" };

const EXPRESS = /^(?:ifgo\s*[:：]?\s*|我想(?:要)?\s*|请\s*|帮我\s*)/i;
const ASKING = /(?:查(?:一下|看)|充值记录|充值历史|消费记录|上次|已经|明细|怎么|如何|为什么|教程|攻略|规则|能不能|能否|可以吗|可不可以|手续费|取消|退订|别|不要|无需|不想|不需要|how to|how do|what is|cancel|don't|do not|instead|还是|或者|(?:^|\s)or(?:\s|$))/i;
const LIBRARY_WORD = /图书馆|北馆|西馆|人文馆|逸夫馆|李文正|音乐馆|阅览区|座位|library|\bseat\b/i;
const BOOK_WORD = /预约|预定|预订|订座|订个|订一下|占座|选座|\b(?:book|reserve)\b/i;
const CARD_WORD = /校园卡|饭卡|学生卡|圈存|\bcampus\s+card\b/i;
const TOP_UP = /充值|圈存|充[上个点些点钱]|充(?:\s*[\d零一二两三四五六七八九十百千])|加点钱|打点钱|存点钱|top[\s-]*up|recharge/i;
const MODEL_SEAT_WORD = /座位|(?:\d|[A-Z])\s*(?:号|座)/i;
const OFFICIAL_ID = /\b[A-Z]{1,6}[A-Z0-9-]{0,22}\d[A-Z0-9-]*\b/i;
const EXPLICIT_SEAT = /(?:座位(?:号|编号)?|seat\s*(?:number|no\.?)?)\s*[:#]?\s*([A-Z0-9]+(?:[-_][A-Z0-9]+)*)|(?:^|[^A-Z0-9])([A-Z0-9]+(?:[-_][A-Z0-9]+)*)\s*(?:号座位|号座|号|座位|座)(?!楼|馆|阅览)/i;
const CHINESE_DIGITS = "零一二三四五六七八九";
const CHINESE_AMOUNT = "[零〇一二两三四五六七八九十百千万亿]+";
const EXPLICIT_AMOUNT = new RegExp(`(?:[¥￥]\\s*(\\d+(?:\\.\\d+)?)(?![0-9.A-Za-z])|(?<![0-9.A-Za-z])(\\d+(?:\\.\\d+)?|${CHINESE_AMOUNT})\\s*(?:元|块(?:钱)?|人民币|CNY|RMB))`, "gi");
const AMOUNT_AFTER_VERB = new RegExp(`(?:充值|充|recharge|top[\\s-]*up)\\s*(?:了|个|上|个整)?\\s*(\\d+(?:\\.\\d+)?|${CHINESE_AMOUNT})(?=\\s*(?:[。！!，,]?\\s*$))`, "i");
const BARE_RECHARGE = new RegExp(`^(?:(?:用)?(?:微信|支付宝|wechat|alipay)\\s*)?(?:充值|充|top[\\s-]*up|recharge)\\s*[¥￥]?\\s*(?:\\d+(?:\\.\\d+)?|${CHINESE_AMOUNT})\\s*(?:元|块(?:钱)?|人民币|CNY|RMB)?[。！!.]?$`, "i");

const LIBRARY_ALIASES: Record<string, string[]> = {
  "北馆(李文正馆)": ["北馆", "李文正馆", "文正馆", "李文正", "north library"],
  "西馆(逸夫馆)": ["西馆", "逸夫馆", "逸夫", "west library"],
  文科图书馆: ["文图", "文科馆", "人文馆", "人文图书馆", "humanities library"],
  法律图书馆: ["法图", "法律馆", "法学院图书馆", "law library"],
  美术图书馆: ["美图", "美术馆", "美院图书馆", "fine arts library", "art library"],
  金融图书馆: ["金图", "金融馆", "finance library"],
  "西馆401阅览室": ["西馆401", "401阅览室"],
};
const libraryNameToken = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s()]/g, "");

export function libraryNames(name: string): string[] {
  return [name, ...(LIBRARY_ALIASES[name.normalize("NFKC")] ?? [])];
}

function mentionsLibraryBranch(text: string): boolean {
  const query = libraryNameToken(text);
  return Object.keys(LIBRARY_ALIASES).some(name => libraryNames(name).some(alias => query.includes(libraryNameToken(alias))));
}

const FLOOR_NUMBER = "[一二两三四五六七八九十]|[0-9]{1,2}|G";
const FLOOR_EXPRESSION = new RegExp(`(?<![0-9])(?:第\\s*)?(地下\\s*)?(${FLOOR_NUMBER})\\s*[层楼]|\\b(?:floor|level)\\s*([0-9]{1,2}|G)\\b`, "i");

export function libraryFloorNumber(text: string): number | undefined {
  const match = FLOOR_EXPRESSION.exec(text.normalize("NFKC"));
  if (!match) return undefined;
  const value = (match[2] || match[3] || "").toUpperCase().replace("两", "二");
  const floor = /^[0-9]+$/.test(value) ? Number(value) : value === "G" ? 0 : "零一二三四五六七八九十".indexOf(value);
  return match[1] ? -floor : floor;
}

function chineseAmount(raw: string): number | undefined {
  const text = raw.replaceAll("〇", "零").replaceAll("两", "二");
  const match = /^(?:([一二三四五六七八九])千)?(?:零?([一二三四五六七八九])百)?(?:零?([一二三四五六七八九])?十)?(零?([一二三四五六七八九]))?$/.exec(text);
  if (!match || !text) return undefined;
  if ((text.includes("千") || text.includes("百")) && !text.includes("十") && match[4] && !match[4].startsWith("零")) return undefined;
  return CHINESE_DIGITS.indexOf(match[1] ?? "零") * 1000 +
    CHINESE_DIGITS.indexOf(match[2] ?? "零") * 100 +
    (text.includes("十") ? CHINESE_DIGITS.indexOf(match[3] ?? "一") * 10 : 0) +
    CHINESE_DIGITS.indexOf(match[5] ?? "零");
}

export function validRechargeAmount(raw: string): number | undefined {
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw.trim())) return undefined;
  const amount = Number(raw);
  return amount >= 10 && amount <= 5000 ? amount : undefined;
}

function rechargeIntent(text: string): CampusIntent {
  const literal = [...text.matchAll(EXPLICIT_AMOUNT)].map(match => match[1] || match[2] || "");
  const trailing = text.match(AMOUNT_AFTER_VERB)?.[1];
  const amountText = literal.length === 1 ? literal[0] : literal.length === 0 ? trailing : undefined;
  const value = amountText && (/^\d/.test(amountText) ? amountText : chineseAmount(amountText)?.toString());
  const channels = [
    /支付宝|\balipay\b/i.test(text) && "alipay",
    /微信|\bwechat\b/i.test(text) && "wechat",
    /银行(?:卡)?|圈存|\bbank\b/i.test(text) && "bank",
  ].filter(Boolean) as CardChannel[];
  const ambiguous = /(?:元|块)(?:半|[零〇一二两三四五六七八九0-9]+[毛角分])|(?:^|[^-\d])[-−]\s*\d|\d\s*(?:-|~|～|至|到)\s*\d|余额|充到|补到|凑到|最多|至少|大约|左右|翻倍|每|约\s*\d|between|balance|at least|around/i.test(text);
  return {
    kind: "recharge",
    amount: ambiguous ? undefined : value || undefined,
    channel: channels.length === 1 ? channels[0]! : channels.length ? "" : "alipay",
  };
}

function seatDate(text: string, today: string): Pick<Extract<CampusIntent, { kind: "seat" }>, "date" | "day" | "timeRequested"> {
  const tomorrow = shiftCampusDate(today, 1);
  const iso = /(?:\d{4}[-/.年])?(\d{1,2})[-/.月](\d{1,2})(?!\d)\s*(?:日|号)?/.exec(text);
  const explicitYear = iso?.[0].match(/^(\d{4})[-/.年]/)?.[1];
  const later = /后天|下周|next week|day after tomorrow|[周星期礼拜]+[一二三四五六日天]/i.test(text);
  const isTomorrow = /明天|明日|明晚|明早|\btomorrow\b/i.test(text);
  const timeRequested = /上午|下午|晚上|早上|中午|半夜|晚间|今晚|明晚|今早|明早|早晨|\b(?:am|pm|morning|afternoon|evening|noon)\b|\d{1,2}:\d{2}|\d{1,2}\s*[点时]/i.test(text);
  let date = iso ? `${explicitYear ?? today.slice(0, 4)}-${iso[1]?.padStart(2, "0")}-${iso[2]?.padStart(2, "0")}`
    : later ? "" : isTomorrow ? tomorrow : today;
  if (iso && !explicitYear && tomorrow.endsWith(date.slice(4))) date = tomorrow;
  return { date, day: date === today ? 0 : date === tomorrow ? 1 : null, timeRequested };
}

export function parseCampusIntent(raw: string, today = campusDate()): CampusIntent | null {
  const input = raw.normalize("NFKC").trim();
  const text = input.replace(EXPRESS, "").replace(/\b\d{1,3}(?:,\d{3})+\b/g, value => value.replaceAll(",", "")).trim();
  const branch = mentionsLibraryBranch(text);
  const library = branch || LIBRARY_WORD.test(text);
  if (!text || ASKING.test(text) || (CARD_WORD.test(text) && library && BOOK_WORD.test(text))) return null;
  if (BARE_RECHARGE.test(text) || (CARD_WORD.test(text) && TOP_UP.test(text) &&
      (EXPRESS.test(input) || text.match(EXPLICIT_AMOUNT) || AMOUNT_AFTER_VERB.test(text)))) {
    return rechargeIntent(text);
  }
  if (!library || !BOOK_WORD.test(text) || /羽毛球|体育场馆|研讨间|活动室|\b(?:badminton|seminar room)\b/i.test(text)) return null;
  const explicit = EXPLICIT_SEAT.exec(text);
  const code = text.match(OFFICIAL_ID)?.[0] || explicit?.[1] || explicit?.[2] || "";
  const seat = /\d/.test(code) ? code : "";
  const details = branch || /音乐馆|\S+楼|\S+层|今天|明天|后天|today|tomorrow/i.test(text);
  if (!EXPRESS.test(input) && !seat && !details) return null;
  return { kind: "seat", query: text, seat, ...seatDate(text, today), modelSeat: !seat && MODEL_SEAT_WORD.test(text) };
}

/** Model output is a literal candidate. Campus data remains authoritative. */
export function literalModelSeat(raw: string, candidate: unknown): string {
  if (typeof candidate !== "string") return "";
  const choice = candidate.normalize("NFKC").trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,23}$/i.test(choice) || !/\d/.test(choice)) return "";
  const terms = raw.normalize("NFKC").match(/[A-Z0-9]+(?:[-_][A-Z0-9]+)*/gi) ?? [];
  if (!terms.some(term => term.toLowerCase() === choice.toLowerCase())) return "";
  // Never turn a date, a floor, or a duration into a seat.
  const withoutDetails = raw.normalize("NFKC")
    .replace(/(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}(?:日|号)?|\d{1,2}(?::\d{2}|\s*[点时号楼层])/g, " ");
  return (withoutDetails.match(/[A-Z0-9]+(?:[-_][A-Z0-9]+)*/gi) ?? []).some(term => term.toLowerCase() === choice.toLowerCase()) ? choice : "";
}

export function campusModelScope(raw: string, local: CampusIntent | null): CampusIntent["kind"] | null {
  if (local) return local.kind === "seat" && local.modelSeat && !local.timeRequested && /[0-9]/.test(raw) ? "seat" : null;
  const text = raw.normalize("NFKC").trim();
  if (text.length > 110 || !EXPRESS.test(text) || ASKING.test(text)) return null;
  if (CARD_WORD.test(text) && !LIBRARY_WORD.test(text) && text.match(EXPLICIT_AMOUNT)) return "recharge";
  if (LIBRARY_WORD.test(text) && !CARD_WORD.test(text) && (MODEL_SEAT_WORD.test(text) || OFFICIAL_ID.test(text))) return "seat";
  return null;
}

export function applyCampusModel(raw: string, scope: CampusIntent["kind"], hints: { kind?: unknown; seat?: unknown }, local: CampusIntent | null): CampusIntent | null {
  if (hints.kind !== scope) return local;
  const text = raw.normalize("NFKC").trim();
  if (scope === "recharge") return local ?? rechargeIntent(text);
  const seat = literalModelSeat(text, hints.seat);
  if (local?.kind === "seat") return seat ? { ...local, seat } : local;
  if (!seat) return null;
  return { kind: "seat", query: text, seat, ...seatDate(text, campusDate()), modelSeat: false };
}
