export type CampusFetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface CampusRow { id: string; [key: string]: unknown }
export interface CampusJar { clear(): void }
export class HttpClient {
  constructor(options: { fetch: CampusFetch; webVPN?: boolean });
  jar: CampusJar;
  webVPNEncoder: ((url: string) => string) | null;
  nativeSeedHook?: (url: string, pair: string, path: string, generation?: number) => Promise<void>;
  resolveUrl(url: string): string;
}
export class InfoHelper {
  MOCK: string;
  userId: string;
  password: string;
  fingerprint: string;
  fingerGenPrint: string;
  clearCookieHandler: () => Promise<void>;
}
export class LearnClient {
  constructor(http: HttpClient);
  readonly csrfToken: string | null;
  applyCsrf(token: string): void;
  reloginHook: (() => Promise<boolean>) | null;
  resume(): Promise<boolean>;
  getCurrentSemester(): Promise<{ id: string }>;
  getSemesterIdList(): Promise<string[]>;
  getCourseList(semester: string): Promise<CampusRow[]>;
  getAllHomework(courses: string[]): Promise<CampusRow[]>;
  getFileList(course: string): Promise<CampusRow[]>;
  getNotificationList(course: string, expired?: boolean): Promise<CampusRow[]>;
  getNotificationPageDetail(course: string, id: string): Promise<unknown>;
  getHomeworkReadDetail(course: string, id: string): Promise<unknown>;
  getCourseGroups(course: string): Promise<unknown>;
  getBbsBoards(course: string): Promise<unknown>;
}
export class InfoClient {
  constructor(http: HttpClient);
  resume(): Promise<boolean>;
  resetStaticSessionCaches(): void;
  setIdCredentials(provider: () => { username: string; password: string; fingerprint: string; finger3?: string }): void;
  getUserInfo(): Promise<unknown>;
  getSchedule(start: string, end: string): Promise<unknown[]>;
  getCardInfo(): Promise<unknown>;
  getCardTransactions(start: string, end: string): Promise<unknown[]>;
  getExams(): Promise<unknown[]>;
  getDeadlines(): Promise<unknown[]>;
  getNews(page?: number, length?: number, language?: "zh" | "en"): Promise<unknown[]>;
  getNewsDetail(id: string): Promise<unknown>;
  getClassroomList(): Promise<unknown[]>;
  getClassroomState(building: string, week: number): Promise<unknown>;
  getReport(): Promise<unknown[]>;
}
export type TwoFactorMethod = "mobile" | "wechat" | "totp";
export function createAuthFlow(options: {
  helper: InfoHelper;
  trustDeviceName?: () => string;
  prepare(username: string, password: string): Promise<void>;
  ready(): Promise<void>;
  failed(): void;
  cancel(): void;
  resend(type: TwoFactorMethod): Promise<void>;
}): {
  login(input: { username: string; password: string; trustDevice: boolean }): Promise<unknown>;
  chooseMethod(type: TwoFactorMethod): Promise<unknown>;
  sendCode(type: TwoFactorMethod): Promise<unknown>;
  verify(type: TwoFactorMethod, code: string, trustDevice?: boolean): Promise<unknown>;
  cancel(): void;
  status(): { pending: boolean; selected?: TwoFactorMethod; methods: Array<{ type: TwoFactorMethod; detail?: string }> };
};
export function makeFingerprint(): string;
export function webvpnWrap(url: string): string;
export function clearOutstandingLogin(): void;
export function probeUniversityIdentity(fetch: CampusFetch, jar: CampusJar, check: () => void): Promise<string | null>;
export function roam(helper: InfoHelper, method: "id", target: string): Promise<unknown>;
export function uFetch(url: string, form: object): Promise<string>;
export function setPlatformFetch(fetch: (url: string, init: {
  method?: string; body?: string; headers: Record<string, string>; timeoutMs?: number;
}) => Promise<{ status: number; headers: [string, string][]; text: string; finalUrl: string }>): void;
