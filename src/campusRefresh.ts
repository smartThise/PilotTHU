import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeCampusDisconnect } from "./diagnostics.ts";
import type { RealState } from "./realData.ts";
import type { SessionSnapshot } from "./session.tsx";

const RETRY_INTERVAL = 20_000;
const IDLE_REFRESH = 5 * 60_000;

export function useCampusRefresh(enabled: boolean, session: SessionSnapshot | null, reload: () => Promise<RealState>) {
  const [refreshing, setRefreshing] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const current = useRef({ enabled, session, reload });
  current.current = { enabled, session, reload };
  const flight = useRef<Promise<void> | null>(null);
  const lastAttempt = useRef(0);
  const lastSuccess = useRef(Date.now());

  const requestRefresh = useCallback((manual = true, verify = true) => {
    const state = current.current;
    if (!state.enabled || state.session?.status === "2fa") return Promise.resolve();
    if (manual) setRefreshing(true);
    if (flight.current) return flight.current;
    lastAttempt.current = Date.now();
    const request = Promise.resolve().then(async () => {
      const restored = state.session ? await state.session.refresh(verify) : undefined;
      if (!current.current.enabled) return;
      if (restored === "2fa") {
        setDisconnected(false);
        return;
      }
      if (restored === "error" || (restored === "logged-out" && state.session?.user)) {
        setDisconnected(true);
        return;
      }
      if (restored === "logged-out") return;
      const snapshot = await state.reload();
      if (!current.current.enabled || snapshot.status === "idle") return;
      if (snapshot.status === "ready") {
        lastSuccess.current = Date.now();
        setDisconnected(false);
        setRefreshKey(version => version + 1);
      } else if (verify) {
        setDisconnected(true);
      } else {
        window.setTimeout(() => { void requestRefresh(false, true); }, 0);
      }
    }).catch(() => {
      if (current.current.enabled) setDisconnected(true);
    }).finally(() => {
      if (flight.current === request) flight.current = null;
      setRefreshing(false);
    });
    flight.current = request;
    return request;
  }, []);

  useEffect(() => {
    if (!enabled) {
      setDisconnected(false);
      return;
    }
    let timer: number | undefined;
    const disconnect = () => {
      if (flight.current || current.current.session?.status !== "ready") return;
      if (Date.now() - lastAttempt.current < RETRY_INTERVAL) return;
      if (timer === undefined) timer = window.setTimeout(() => {
        timer = undefined;
        void requestRefresh(false, true);
      }, 220);
    };
    const unsubscribe = subscribeCampusDisconnect(disconnect);
    const refreshWhenStale = () => {
      if (document.visibilityState === "visible" && current.current.session?.status === "ready" &&
          Date.now() - Math.max(lastSuccess.current, lastAttempt.current) >= IDLE_REFRESH) {
        void requestRefresh(false, false);
      }
    };
    const online = () => {
      if (current.current.session?.status === "ready") void requestRefresh(false, true);
    };
    const interval = window.setInterval(refreshWhenStale, 60_000);
    document.addEventListener("visibilitychange", refreshWhenStale);
    window.addEventListener("online", online);
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenStale);
      window.removeEventListener("online", online);
    };
  }, [enabled, requestRefresh]);

  return { requestRefresh, refreshing, disconnected, refreshKey, setDisconnected };
}
