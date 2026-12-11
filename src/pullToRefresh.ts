import { useEffect, useRef, useState, type RefObject } from "react";

export const REFRESH_PULL_DISTANCE = 78;
const DRAG_SLOP = 8;

function canPull(root: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !root.contains(target) ||
      target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-tauri-drag-region]")) return false;
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node.scrollTop > 1 && /auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) return false;
    if (node === root) return true;
  }
  return false;
}

export function usePullToRefresh(root: RefObject<HTMLDivElement | null>, enabled: boolean, onRefresh: () => void) {
  const [distance, setDistance] = useState(0);
  const refresh = useRef(onRefresh);
  const suppressClick = useRef(false);
  refresh.current = onRefresh;

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    const allowClick = () => { suppressClick.current = false; };
    const preventDragClick = (event: MouseEvent) => {
      if (!suppressClick.current || event.detail === 0) return;
      allowClick();
      event.preventDefault();
      event.stopPropagation();
    };
    // The click can follow mouseup after refreshing has disabled the gesture.
    host.addEventListener("pointerdown", allowClick, true);
    host.addEventListener("click", preventDragClick, true);
    return () => {
      host.removeEventListener("pointerdown", allowClick, true);
      host.removeEventListener("click", preventDragClick, true);
    };
  }, [root]);

  useEffect(() => {
    const host = root.current;
    if (!host || !enabled) {
      setDistance(0);
      return;
    }
    let drag: { source: "touch" | "mouse"; x: number; y: number; active: boolean } | null = null;
    let travel = 0;
    const move = (value: number) => {
      travel = Math.min(Math.max(0, value), REFRESH_PULL_DISTANCE + 14);
      setDistance(travel);
    };
    const reset = () => {
      drag = null;
      move(0);
    };
    const finish = () => {
      const armed = travel >= REFRESH_PULL_DISTANCE;
      reset();
      if (armed) refresh.current();
    };
    const start = (source: "touch" | "mouse", point: { clientX: number; clientY: number }, target: EventTarget | null) => {
      reset();
      if (canPull(host, target)) drag = { source, x: point.clientX, y: point.clientY, active: false };
    };
    const dragTo = (point: { clientX: number; clientY: number }, event: Event) => {
      if (!drag) return;
      const dx = point.clientX - drag.x;
      const dy = point.clientY - drag.y;
      if (!drag.active) {
        if (dy < -DRAG_SLOP || Math.abs(dx) > Math.max(DRAG_SLOP, dy)) {
          reset();
          return;
        }
        if (dy <= DRAG_SLOP) return;
        drag.active = true;
        suppressClick.current = true;
      }
      if (event.cancelable) event.preventDefault();
      move(dy);
    };
    const touchStart = (event: TouchEvent) => {
      const point = event.touches[0];
      if (event.touches.length === 1 && point) start("touch", point, event.target);
      else reset();
    };
    const touchMove = (event: TouchEvent) => {
      const point = event.touches[0];
      if (drag?.source === "touch" && point) dragTo(point, event);
    };
    const touchEnd = () => { if (drag?.source === "touch") finish(); };
    const mouseDown = (event: MouseEvent) => {
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        start("mouse", event, event.target);
      }
    };
    const mouseMove = (event: MouseEvent) => {
      if (drag?.source !== "mouse") return;
      if (!(event.buttons & 1)) {
        reset();
        return;
      }
      dragTo(event, event);
    };
    const mouseUp = (event: MouseEvent) => {
      if (event.button === 0 && drag?.source === "mouse") finish();
    };
    const nativeDrag = (event: DragEvent) => {
      if (drag?.source !== "mouse") return;
      if (drag.active) event.preventDefault();
      else reset();
    };

    host.addEventListener("touchstart", touchStart, { passive: true, capture: true });
    host.addEventListener("touchmove", touchMove, { passive: false, capture: true });
    host.addEventListener("touchend", touchEnd, true);
    host.addEventListener("touchcancel", reset, true);
    host.addEventListener("mousedown", mouseDown, true);
    host.addEventListener("dragstart", nativeDrag, true);
    window.addEventListener("mousemove", mouseMove, true);
    window.addEventListener("mouseup", mouseUp, true);
    window.addEventListener("blur", reset);
    return () => {
      host.removeEventListener("touchstart", touchStart, true);
      host.removeEventListener("touchmove", touchMove, true);
      host.removeEventListener("touchend", touchEnd, true);
      host.removeEventListener("touchcancel", reset, true);
      host.removeEventListener("mousedown", mouseDown, true);
      host.removeEventListener("dragstart", nativeDrag, true);
      window.removeEventListener("mousemove", mouseMove, true);
      window.removeEventListener("mouseup", mouseUp, true);
      window.removeEventListener("blur", reset);
    };
  }, [root, enabled]);

  return distance;
}
