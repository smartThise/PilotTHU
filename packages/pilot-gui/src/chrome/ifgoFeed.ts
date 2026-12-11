import { useEffect, useLayoutEffect, useRef, useState } from "react";

const PAGE_SIZE = 6;

export function nextIfgoPage(pool: readonly { id: string }[], history: readonly string[], limit = PAGE_SIZE): string[] {
  const counts = new Map<string, number>();
  for (const id of history) counts.set(id, (counts.get(id) ?? 0) + 1);
  const recent = new Set(history.slice(-Math.min(5, Math.floor(pool.length / 2))));
  return pool.map(({ id }, index) => ({ id, count: counts.get(id) ?? 0, index }))
    .filter(item => !recent.has(item.id))
    .sort((a, b) => a.count - b.count || a.index - b.index)
    .slice(0, limit)
    .map(item => item.id);
}

export function useIfgoFeed<T extends { id: string }>(pool: T[], enabled = true) {
  const [history, setHistory] = useState<string[]>([]);
  const viewport = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLSpanElement>(null);
  const latest = useRef(pool);
  latest.current = pool;
  const byId = new Map(pool.map(item => [item.id, item]));
  const visible = history.length ? history.flatMap(id => {
    const item = byId.get(id);
    return item ? [item] : [];
  }) : pool.slice(0, PAGE_SIZE);

  useEffect(() => { if (!enabled) setHistory([]); }, [enabled]);
  useEffect(() => {
    const marker = sentinel.current;
    const root = viewport.current;
    if (!enabled || !marker || !root || pool.length < 2) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setHistory(previous => {
        const available = latest.current;
        const shown = previous.length ? previous : available.slice(0, PAGE_SIZE).map(item => item.id);
        return [...shown, ...nextIfgoPage(available, shown)];
      });
    }, { root, rootMargin: "0px 0px 64px" });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [enabled, pool.length, visible.length]);

  useLayoutEffect(() => {
    const root = viewport.current;
    if (!enabled || !root) return;
    const updateEdge = () => {
      root.style.setProperty("--ifgo-top-blend", String(Math.min(1, Math.max(0, root.scrollTop / 24))));
    };
    root.addEventListener("scroll", updateEdge, { passive: true });
    updateEdge();
    return () => root.removeEventListener("scroll", updateEdge);
  }, [enabled]);

  return { visible, viewport, sentinel };
}
