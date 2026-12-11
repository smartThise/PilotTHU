// Horizontal navigation follows OneTHU's gesture thresholds. Vertical motion remains available to scroll the time axis.
export function installWeekSwipe(host: HTMLElement, content: HTMLElement, step: (dir: -1 | 1) => void): () => void {
  const view = host.ownerDocument.defaultView;
  const motion = () => !view?.matchMedia("(prefers-reduced-motion: reduce)").matches && !host.closest(".pt-still");
  let pointer: { id: number; x: number; y: number; active: boolean } | null = null;
  let suppressClick = 0;
  let lastWheel = -Infinity;
  let wheelDistance = 0;
  let wheelStepped = false;

  function clearPointer() {
    const id = pointer?.id;
    pointer = null;
    content.style.transform = "";
    if (id !== undefined && host.hasPointerCapture(id)) host.releasePointerCapture(id);
  }
  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    if ((event.target as Element).closest("input, select, textarea, a")) return;
    suppressClick = 0;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false };
  }
  function move(event: PointerEvent) {
    const current = pointer;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.active) {
      if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) { clearPointer(); return; }
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
      current.active = true;
      try { host.setPointerCapture(event.pointerId); } catch { /* The pointer may have just ended. */ }
    }
    if (motion()) content.style.transform = `translateX(${Math.max(-160, Math.min(160, dx * 0.7))}px)`;
    if (event.cancelable) event.preventDefault();
  }
  function up(event: PointerEvent) {
    const current = pointer;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    clearPointer();
    if (!current.active) return;
    suppressClick = performance.now() + 300;
    if (Math.abs(dx) >= Math.max(44, Math.min(82, host.clientWidth * 0.12))) step(dx < 0 ? 1 : -1);
  }
  function cancel(event: PointerEvent) {
    if (pointer?.id === event.pointerId) clearPointer();
  }
  function lostCapture(event: PointerEvent) {
    if (event.target === host) cancel(event);
  }
  function click(event: MouseEvent) {
    if (event.detail > 0 && performance.now() < suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey || pointer) return;
    const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
    if (!dx || (!event.shiftKey && Math.abs(dx) < Math.abs(event.deltaY) * 1.2)) return;
    if (event.cancelable) event.preventDefault();
    const now = performance.now();
    if (now - lastWheel > 180) {
      wheelStepped = false;
      wheelDistance = 0;
    }
    lastWheel = now;
    if (wheelStepped) return;
    wheelDistance += dx * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientWidth : 1);
    if (Math.abs(wheelDistance) >= 45) {
      wheelStepped = true;
      step(wheelDistance > 0 ? 1 : -1);
    }
  }
  host.addEventListener("pointerdown", down);
  host.addEventListener("pointermove", move, { passive: false });
  host.addEventListener("pointerup", up);
  host.addEventListener("pointercancel", cancel);
  host.addEventListener("lostpointercapture", lostCapture);
  host.addEventListener("click", click, true);
  host.addEventListener("wheel", wheel, { passive: false });
  view?.addEventListener("blur", clearPointer);
  return () => {
    clearPointer();
    host.removeEventListener("pointerdown", down);
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerup", up);
    host.removeEventListener("pointercancel", cancel);
    host.removeEventListener("lostpointercapture", lostCapture);
    host.removeEventListener("click", click, true);
    host.removeEventListener("wheel", wheel);
    view?.removeEventListener("blur", clearPointer);
  };
}
