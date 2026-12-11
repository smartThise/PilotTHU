import { useLayoutEffect, useRef, useState } from "react";

export function useFogPresence<T>(active: T | null) {
  const latest = useRef(active);
  const [retained, setRetained] = useState(active !== null);
  const open = active !== null;
  if (open) latest.current = active;

  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    if (latest.current === null) return;
    const clear = () => {
      latest.current = null;
      setRetained(false);
    };
    if (document.documentElement.classList.contains("pt-still") || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      clear();
      return;
    }
    const timer = window.setTimeout(clear, 245);
    return () => window.clearTimeout(timer);
  }, [open]);

  return { content: active ?? (retained ? latest.current : null), leaving: !open && retained };
}
