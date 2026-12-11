export type SelectionFlag = "bx" | "xx" | "rx" | "ty";
export interface VolunteerCounts {
  capacity: number;
  applied: number;
  volRequired: string;
  volElective: string;
  volOptional: string;
  volSports: string;
}
const NON_SPORTS = /航空体育|书院专项体育|体育(?:概论|管理|课程与教学论|科技前沿)/;

export function isSportsSelectionCourse(name: string, department: string | undefined, ...labels: (string | undefined)[]) {
  return !NON_SPORTS.test(name) && (
    /体育|体武|physical education|sports(?: science)?|^072$/i.test(department?.trim() ?? "") ||
    labels.some(label => /^(?:体育(?:课)?|ty|physical education|sports?|p\.?e\.?)$/i.test(label?.trim() ?? ""))
  );
}

export function selectionFlag(value: string | undefined, name: string): SelectionFlag {
  if (isSportsSelectionCourse(name, undefined, value)) return "ty";
  if (/必修|^006$|^bx$/i.test(value ?? "")) return "bx";
  if (/限选|^008$|^xx$/i.test(value ?? "")) return "xx";
  return "rx";
}

export function allowedSelectionFlags(flag: SelectionFlag): SelectionFlag[] {
  if (flag === "ty") return ["ty"];
  return (["bx", "xx", "rx"] as const).slice(["bx", "xx", "rx"].indexOf(flag));
}

export const selectionPreferenceLimit = (flag: SelectionFlag, preference: number) =>
  preference === 1 ? 1 : preference === 2 ? flag === "ty" ? 1 : 2 : Infinity;

export const externalSelectionCampus = (code: string) =>
  /^GPK/i.test(code) ? "北大研" : /^PK/i.test(code) ? "北大" : /^BW/i.test(code) ? "北外" : "";

function counts(value: string | undefined) {
  if (!value?.trim()) return null;
  const prefix = Number(/^\s*\((\d+)\)/.exec(value)?.[1] ?? 0);
  const parsed = (value.replace(/^\s*\(\d+\)/, "").match(/\d+/g) ?? []).slice(0, 3).map(Number);
  if (!parsed.length && !prefix) return null;
  return { prefix, firstReported: 4 - parsed.length, tiers: [...Array<number>(3 - parsed.length).fill(0), ...parsed] };
}

export function formatVolunteerLine(value: string | undefined) {
  const parsed = counts(value);
  if (!parsed) return "";
  return (parsed.prefix ? `(${parsed.prefix}) ` : "") + parsed.tiers.join("/");
}

export function estimateSelection(vol: VolunteerCounts | undefined, flag: SelectionFlag, preference: number, current?: number) {
  if (!vol || !Number.isFinite(vol.capacity) || vol.capacity < 0 || ![0, 1, 2, 3].includes(preference) || (preference === 0 && flag !== "rx")) return null;
  const tracks = flag === "ty" ? [counts(vol.volSports)] :
    [counts(vol.volRequired), counts(vol.volElective), counts(vol.volOptional)];
  if (!tracks.some(Boolean)) return null;
  const target = flag === "ty" ? 0 : ["bx", "xx", "rx"].indexOf(flag);
  let remaining = vol.capacity;
  for (let index = 0; index < target; index++) {
    remaining -= tracks[index]?.tiers.reduce((sum, value) => sum + value, 0) ?? 0;
  }
  const tier = tracks[target];
  if (!tier || (preference === 0 && !tier.prefix) || (current !== undefined && preference > 0 && preference < tier.firstReported)) return null;
  if (current !== undefined && current !== preference && (current === 0 ? flag === "rx" : [1, 2, 3].includes(current))) {
    if (current === 0) tier.prefix = Math.max(0, tier.prefix - 1);
    else tier.tiers[current - 1] = Math.max(0, (tier.tiers[current - 1] ?? 0) - 1);
    if (preference === 0) tier.prefix++;
    else tier.tiers[preference - 1] = (tier.tiers[preference - 1] ?? 0) + 1;
  }
  if (preference > 0) {
    if (flag === "rx") remaining -= tier.prefix;
    remaining -= tier.tiers.slice(0, preference - 1).reduce((sum, value) => sum + value, 0);
  }
  const applicants = preference === 0 ? tier.prefix : tier.tiers[preference - 1] ?? 0;
  const chance = remaining <= 0 ? 0 : applicants === 0 ? 1 : Math.min(1, remaining / applicants);
  return { chance, applicants, seats: Math.max(0, remaining) };
}
