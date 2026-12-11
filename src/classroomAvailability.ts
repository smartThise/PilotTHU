export type ClassroomBuilding = { name: string; searchName?: string; weekNumber: number };

export type ClassroomAvailability = {
  datesOfCurrentWeek: string[];
  classroomStates: Array<{ name: string; status?: number[] }>;
};

// Values from OneTHU core's ClassroomStatus, shared by the registrar views.
export const CLASSROOM_FREE = 5;
export const CLASSROOM_STATUS = ["上课中", "考试中", "借用", "停用", "已预约", "空闲"] as const;

const ROOM_CODE = /(?<![A-Z0-9])\d{1,2}\s*[A-Z]{1,2}[\s-]*\d{2,4}(?![A-Z0-9])/i;
const NUMBERED_BUILDING = /(?:第\s*)?([一二三四五六七八九]|\d{1,2})\s*(?:号\s*)?(?:教学楼|教学|教)|\b(?:teaching\s+)?building\s*(\d{1,2})\b/i;
const BUILDING_NUMBER = "零一二三四五六七八九";

export function classroomCode(text: string) {
  return ROOM_CODE.exec(text.normalize("NFKC"))?.[0].replace(/[\s-]+/g, "").toUpperCase();
}

export function classroomRoomMatches(name: string, room: string) {
  const code = classroomCode(room);
  if (code) return classroomCode(name) === code;
  const label = name.normalize("NFKC").split(":", 1)[0]?.trim();
  if (/^\d{2,4}$/.test(room)) return /(?<![A-Z0-9])\d{2,4}$/i.exec(label ?? "")?.[0] === room;
  return label?.toUpperCase() === room.normalize("NFKC").trim().toUpperCase();
}

export function classroomLocation(label: string) {
  return label.normalize("NFKC").split(":", 1)[0]!.trim();
}

export function classroomOnFloor(name: string, floor: number) {
  const label = classroomLocation(name);
  const number = (classroomCode(label) ?? label).match(/\d{3,4}$/)?.[0];
  return number !== undefined && Math.trunc(Number(number) / 100) === floor;
}

function buildingNumber(text: string) {
  const normalized = text.normalize("NFKC").trim();
  const match = NUMBERED_BUILDING.exec(normalized);
  const value = match?.[1] ?? match?.[2] ?? (/^\d{1,2}$/.test(normalized) ? normalized : undefined);
  return value ? (/^\d+$/.test(value) ? Number(value) : BUILDING_NUMBER.indexOf(value)) : undefined;
}

export function resolveClassroomBuilding(rows: ClassroomBuilding[], query: string, room?: string, building?: string) {
  const queryText = query.normalize("NFKC").replace(/\s+/g, "");
  const names = (row: ClassroomBuilding) => [row.name, row.searchName].filter(Boolean) as string[];
  const named = rows.filter(row => names(row).some(name => queryText.includes(name.replace(/\s+/g, ""))));
  if (named.length === 1) return named[0];
  const number = buildingNumber(queryText) ?? (building ? buildingNumber(building) : undefined);
  if (number !== undefined) {
    const numbered = rows.filter(row => names(row).some(name => buildingNumber(name) === number));
    if (numbered.length === 1) return numbered[0];
    return undefined;
  }
  if (building) {
    const mentioned = rows.filter(row => names(row).includes(building));
    if (mentioned.length === 1) return mentioned[0];
  }
  const prefix = room && /^(\d{1,2})[A-Z]/i.exec(room)?.[1];
  if (prefix) {
    const inferred = rows.filter(row => names(row).some(name => buildingNumber(name) === Number(prefix)));
    if (inferred.length === 1) return inferred[0];
  }
}

export function classroomDateMatches(label: string | undefined, date: string) {
  const match = /^(\d{1,2})[./月-](\d{1,2})日?$/.exec(label?.trim() ?? "");
  return label === date || (match !== null && Number(match[1]) === Number(date.slice(5, 7)) && Number(match[2]) === Number(date.slice(8, 10)));
}
