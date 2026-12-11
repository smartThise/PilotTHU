import type { EntityRef } from "@pilotthu/brain";
import type { AtomHost, PointerSpec } from "./atoms/types.ts";

interface Segment {
  text: string;
  ref?: EntityRef;
  tier?: "strong" | "mid" | "soft";
}

const ASCII_WORD = /[A-Za-z0-9_]/;

function hasAsciiBoundary(text: string, start: number, end: number): boolean {
  const first = text[start] ?? "";
  const last = text[end - 1] ?? "";
  if (ASCII_WORD.test(first) && start > 0 && ASCII_WORD.test(text[start - 1]!)) return false;
  if (ASCII_WORD.test(last) && end < text.length && ASCII_WORD.test(text[end]!)) return false;
  return true;
}

/** 把一段文字按「预测指针」切成若干段：最长优先、互不重叠、ASCII 词边界对齐。 */
export function splitByPointers(text: string, pointers: PointerSpec[]): Segment[] {
  if (!text || pointers.length === 0) return [{ text }];
  const byLabel = new Map<string, PointerSpec>();
  for (const p of pointers) if (p.label && p.label.length > 1) byLabel.set(p.label, p);
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length);
  if (labels.length === 0) return [{ text }];

  const hits: Array<{ start: number; end: number; ref: EntityRef; tier?: PointerSpec["tier"] }> = [];
  for (const label of labels) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(label, from);
      if (i < 0) break;
      const end = i + label.length;
      if (hasAsciiBoundary(text, i, end) && !hits.some((h) => i < h.end && end > h.start)) {
        const spec = byLabel.get(label)!;
        hits.push({ start: i, end, ref: spec.ref, tier: spec.tier });
      }
      from = i + 1;
    }
  }
  if (hits.length === 0) return [{ text }];

  hits.sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start > cursor) out.push({ text: text.slice(cursor, h.start) });
    out.push({ text: text.slice(h.start, h.end), ref: h.ref, tier: h.tier });
    cursor = h.end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) });
  return out;
}

const key = (ref: EntityRef): string => `${ref.kind}:${ref.id}`;

/**
 * 任意文字都可以成为指针：大脑预测到的字样画虚线，点击进 IFGO。
 * bare = 外面已经是一个可点区域（行式列表整行可点），只画线、不再套按钮。
 * 点击统一由 FlowCanvas 事件委托处理（data-pointer → host.onEntityRef）。
 */
export function PointerText({ text, host, bare = false }: { text: string; host: AtomHost; bare?: boolean }) {
  const segs = splitByPointers(text, host.pointers ?? []);
  if (segs.length === 1 && !segs[0]!.ref) return <>{text}</>;
  return (
    <>
      {segs.map((s, i) =>
        s.ref ? (
          bare ? (
            <span key={i} className="pt-pointer-mark" data-pointer-tier={s.tier ?? "mid"}>
              {s.text}
            </span>
          ) : (
            <button key={i} type="button" className="pt-pointer" data-pointer={key(s.ref)} data-pointer-tier={s.tier ?? "mid"}>
              {s.text}
            </button>
          )
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

/** 已清洗的 HTML 里，把预测指针塞进标签之间的文本段（不碰标签本身）。 */
export function injectPointers(html: string, pointers: PointerSpec[]): string {
  if (pointers.length === 0) return html;
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith("<")) return part;
      const segs = splitByPointers(part, pointers);
      if (segs.length === 1 && !segs[0]!.ref) return part;
      return segs
        .map((s) =>
          s.ref
            ? `<button type="button" class="pt-pointer" data-pointer="${key(s.ref)}" data-pointer-tier="${s.tier ?? "mid"}">${s.text}</button>`
            : s.text,
        )
        .join("");
    })
    .join("");
}
