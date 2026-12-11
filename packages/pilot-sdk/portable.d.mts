interface NativeCampusRequest {
  requestId: string;
  url: string;
  method: string;
  headers: [string, string][];
  body: string | null;
  timeoutMs: number;
}
interface NativeCampusReply {
  url: string;
  status: number;
  headers: [string, string][];
  body: string;
}
export interface MobileRuntimePorts {
  dataDir: string;
  port: number;
  fetch(request: NativeCampusRequest): Promise<NativeCampusReply>;
  abort(id: string): Promise<void>;
  file(action: string, path: string, options?: Record<string, unknown>): Promise<unknown>;
  mail(action: string, data: unknown): Promise<unknown>;
  setToken(token: string | null): Promise<void>;
}
export interface MobileRuntime {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  close(): Promise<void>;
  command(body: unknown): Promise<{ status: number; payload: unknown }>;
}
export function startBackend(ports: MobileRuntimePorts): Promise<MobileRuntime>;
