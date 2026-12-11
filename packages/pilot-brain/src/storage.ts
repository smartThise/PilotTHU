import type { PilotState } from "./state.ts";

export interface PilotStore {
  load(): Promise<PilotState | null>;
  save(state: PilotState): Promise<void>;
  clear(): Promise<void>;
}

/** 内存实现：单测与无 IndexedDB 环境的兜底。 */
export class MemoryStore implements PilotStore {
  private state: string | null = null;

  async load(): Promise<PilotState | null> {
    return this.state ? (JSON.parse(this.state) as PilotState) : null;
  }

  async save(state: PilotState): Promise<void> {
    this.state = JSON.stringify(state);
  }

  async clear(): Promise<void> {
    this.state = null;
  }
}

/** 浏览器实现：全部学习状态落盘 IndexedDB，刷新后完整恢复。 */
export class IndexedDbStore implements PilotStore {
  private dbName: string;
  private storeName: string;
  private key: string;

  constructor(dbName = "pilotthu", storeName = "dna", key = "state") {
    this.dbName = dbName;
    this.storeName = storeName;
    this.key = key;
  }

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("当前环境没有 IndexedDB"));
        return;
      }
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(this.storeName)) req.result.createObjectStore(this.storeName);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("打开本地存储失败"));
    });
  }

  async load(): Promise<PilotState | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(this.storeName, "readonly").objectStore(this.storeName).get(this.key);
      req.onsuccess = () => resolve((req.result as PilotState | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error("读取学习状态失败"));
    });
  }

  async save(state: PilotState): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).put(state, this.key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("写入学习状态失败"));
    });
  }

  async clear(): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).delete(this.key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("清空学习状态失败"));
    });
  }
}

export const DNA_FORMAT = "pilotdna";

export function exportDna(state: PilotState): string {
  return JSON.stringify({ format: DNA_FORMAT, version: 1, exportedAt: new Date().toISOString(), state }, null, 2);
}

export function importDna(text: string): PilotState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("这不是合法的 .pilotdna 文件");
  }
  const state = (raw as { state?: unknown })?.state ?? raw;
  if (!isPilotState(state)) throw new Error("文件内容不是 PilotTHU 的学习状态");
  return state;
}

function isPilotState(v: unknown): v is PilotState {
  if (!v || typeof v !== "object") return false;
  const s = v as Partial<PilotState>;
  return (
    s.version === 1 &&
    (s.mode === "calm" || s.mode === "balanced" || s.mode === "crazy") &&
    !!s.search &&
    typeof s.search === "object" &&
    !!s.transitions &&
    typeof s.transitions === "object" &&
    !!s.layout &&
    typeof s.layout === "object" &&
    !!s.reward &&
    typeof s.reward === "object"
  );
}
