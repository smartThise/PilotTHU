import { useCallback, useEffect, useRef, useState } from "react";
import type { PilotBrain } from "@pilotthu/brain";
import { requestPilotJson } from "./diagnostics.ts";

interface SyncStatus {
  ok?: boolean;
  enabled?: boolean;
  scope?: string | null;
  lastSynced?: number;
  deviceCount?: number;
  contributions?: unknown[];
}

const endpoint = "/__pilot/brain/sync";
const post = (body: object) => requestPilotJson<SyncStatus>(endpoint, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}, "learning.sync");

export function useLearningSync(brain: PilotBrain, owner: string | null, notifyRanking: () => void, epoch?: number) {
  const [status, setStatus] = useState<SyncStatus>({});
  const [busy, setBusy] = useState(false);
  const scope = useRef<{ deviceId: string | null; busy: boolean } | null>(null);
  const notify = useRef(notifyRanking);
  notify.current = notifyRanking;

  const saveLocal = useCallback(() => {
    const current = scope.current;
    const contribution = current?.deviceId ? brain.learningContribution() : null;
    if (current?.deviceId && contribution) {
      try { localStorage.setItem(`pilotthu.learning-device.${current.deviceId}`, JSON.stringify(contribution)); } catch { /* Private mode can disable storage. */ }
    }
    return contribution;
  }, [brain]);
  const setCollection = useCallback((current: NonNullable<typeof scope.current>, deviceId: string | null) => {
    if (current.deviceId === deviceId) return;
    if (current.deviceId) saveLocal();
    current.deviceId = deviceId;
    let saved: unknown = null;
    if (deviceId) {
      try { saved = JSON.parse(localStorage.getItem(`pilotthu.learning-device.${deviceId}`) ?? "null"); } catch { /* No saved contribution. */ }
    }
    brain.setLearningCollection(Boolean(deviceId), saved);
    if (!deviceId) notify.current();
  }, [brain, saveLocal]);

  const sync = useCallback(async () => {
    const current = scope.current;
    if (!current?.deviceId || current.busy) return;
    const deviceId = current.deviceId;
    const contribution = saveLocal();
    if (!contribution) return;
    current.busy = true;
    setBusy(true);
    try {
      const result = await post({ action: "exchange", scope: deviceId, epoch, contribution });
      if (scope.current === current && current.deviceId === deviceId && result.ok) {
        setStatus({ enabled: true, deviceCount: result.deviceCount, lastSynced: result.lastSynced });
        brain.applyRemoteLearning(result.contributions ?? []);
        notify.current();
      }
    } catch { /* The request client captures diagnostics. */ }
    finally {
      current.busy = false;
      if (scope.current === current) setBusy(false);
    }
  }, [brain, saveLocal, epoch]);

  useEffect(() => {
    setStatus({});
    setBusy(false);
    if (!owner) return;
    const current = { deviceId: null, busy: false };
    scope.current = current;
    void requestPilotJson<SyncStatus>(endpoint).then(result => {
      if (scope.current !== current || !result.ok) return;
      setCollection(current, result.enabled ? result.scope ?? null : null);
      setStatus(result);
      if (current.deviceId) void sync();
    }).catch(() => undefined);
    const local = window.setInterval(saveLocal, 15_000);
    const remote = window.setInterval(() => { void sync(); }, 120_000);
    const onPageHide = () => { saveLocal(); };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      saveLocal();
      window.clearInterval(local);
      window.clearInterval(remote);
      window.removeEventListener("pagehide", onPageHide);
      if (scope.current === current) {
        scope.current = null;
        brain.setLearningCollection(false);
        notify.current();
      }
    };
  }, [owner, brain, saveLocal, setCollection, sync]);

  const configure = useCallback(async (enabled: boolean) => {
    const current = scope.current;
    if (!current) return false;
    setBusy(true);
    try {
      const result = await post({ action: "configure", enabled, epoch, confirm: true });
      if (scope.current !== current || !result.ok) return false;
      setCollection(current, result.enabled ? result.scope ?? null : null);
      setStatus(result);
      if (current.deviceId) void sync();
      return true;
    } catch { return false; }
    finally { if (scope.current === current && !current.busy) setBusy(false); }
  }, [setCollection, sync, epoch]);

  return { available: owner !== null, enabled: status.enabled === true, loading: owner !== null && status.enabled === undefined,
    busy, lastSynced: status.lastSynced ?? 0, deviceCount: status.deviceCount ?? 0, configure, sync };
}

export type LearningSyncControls = ReturnType<typeof useLearningSync>;
