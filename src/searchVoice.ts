import { reportPilotError } from "./diagnostics.ts";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

const PREF = "pilotthu.searchVoice.v1";
type Phase = "idle" | "starting" | "listening" | "finishing";
type Capture = { pressed: boolean; started: boolean; cancelled: boolean; poll?: number; limit?: number };

export function useSearchVoice(onText: (text: string) => void, onMessage: (message: string) => void) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(PREF) !== "off");
  const [supported, setSupported] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const capture = useRef<Capture | null>(null);
  const mounted = useRef(true);
  const callbacks = useRef({ onText, onMessage });
  callbacks.current = { onText, onMessage };

  const finish = useCallback((cancelled = false) => {
    const current = capture.current;
    if (!current) return;
    current.cancelled ||= cancelled;
    if (!current.pressed) return;
    current.pressed = false;
    window.clearInterval(current.poll);
    window.clearTimeout(current.limit);
    if (!current.started) return;
    if (mounted.current) setPhase("finishing");
    void (async () => {
      try {
        await invoke("pilot_speech_stop");
        await new Promise(resolve => window.setTimeout(resolve, 240));
        if (current.cancelled || !mounted.current) return;
        const text = (await invoke<string>("pilot_speech_poll")).trim();
        if (current.cancelled || !mounted.current) return;
        if (text) callbacks.current.onText(text);
        else callbacks.current.onMessage("没有听清，请再按住说一次");
      } catch (error) {
        if (mounted.current && !current.cancelled) reportPilotError("voice.finish", error);
      } finally {
        capture.current = null;
        if (mounted.current) setPhase("idle");
      }
    })();
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (isTauri()) void invoke<boolean>("pilot_speech_supported").then(value => {
      if (mounted.current) setSupported(value);
    }).catch(() => undefined);
    return () => {
      mounted.current = false;
      finish(true);
    };
  }, [finish]);

  const begin = useCallback(() => {
    if (!enabled || !supported || capture.current) return;
    const current: Capture = { pressed: true, started: false, cancelled: false };
    capture.current = current;
    setPhase("starting");
    void (async () => {
      const newlyAuthorized = await invoke<boolean>("pilot_speech_authorize");
      if (newlyAuthorized || !current.pressed || !mounted.current) {
        capture.current = null;
        if (mounted.current) {
          setPhase("idle");
          if (newlyAuthorized || !current.cancelled) callbacks.current.onMessage("语音已就绪，请再次按住搜索框说话");
        }
        return;
      }
      await invoke("pilot_speech_start", { language: document.documentElement.lang || "zh-CN" });
      if (!current.pressed || !mounted.current) {
        await invoke("pilot_speech_stop");
        capture.current = null;
        if (mounted.current) {
          setPhase("idle");
          if (!current.cancelled) callbacks.current.onMessage("语音已就绪，请再次按住搜索框说话");
        }
        return;
      }
      current.started = true;
      setPhase("listening");
      current.poll = window.setInterval(() => {
        void invoke<string>("pilot_speech_poll").then(text => {
          if (current.pressed && text.trim()) callbacks.current.onText(text);
        }).catch(() => undefined);
      }, 200);
      current.limit = window.setTimeout(() => finish(), 30_000);
    })().catch(error => {
      capture.current = null;
      if (mounted.current) {
        setPhase("idle");
        if (error === "VOICE_MICROPHONE_DENIED") callbacks.current.onMessage("麦克风权限未开启");
        else if (error === "VOICE_SPEECH_DENIED") callbacks.current.onMessage("语音识别权限未开启");
        else if (error === "VOICE_PERMISSION_PENDING") callbacks.current.onMessage("语音授权尚未完成");
        else if (!current.cancelled) reportPilotError("voice.start", error);
      }
    });
  }, [enabled, supported, finish]);

  const changeEnabled = useCallback((value: boolean) => {
    if (!value) finish(true);
    localStorage.setItem(PREF, value ? "on" : "off");
    setEnabled(value);
  }, [finish]);

  return { enabled, supported, phase, begin, finish, changeEnabled };
}
