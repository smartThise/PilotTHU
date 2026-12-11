import type { AtomManifest, LegalizedLayout } from "@pilotthu/brain";
import { AtomView } from "./atoms/index.tsx";
import type { AtomHost } from "./atoms/types.ts";
import { cx, str } from "./util.ts";

export interface BspCanvasProps {
  manifest: AtomManifest;
  layout: LegalizedLayout;
  host: AtomHost;
  onToggleFold?: (atomId: string) => void;
  className?: string;
}

/**
 * 按合法化矩形渲染原子。位置全部来自 pilot-brain 的现场采样，
 * 这里不写死任何槽位；rect 变化时靠 CSS 弹簧过渡完成「换一种摆法」。
 */
export function BspCanvas({ manifest, layout, host, onToggleFold, className }: BspCanvasProps) {
  return (
    <div className={cx("pt-canvas", className)} style={{ height: layout.contentHeight }}>
      {manifest.atoms.map((spec) => {
        const rect = layout.rects[spec.id];
        if (!rect) return null;
        const folded = !!layout.genome.fold[spec.id];
        const variant = layout.genome.variant[spec.id] ?? "standard";
        return (
          <div
            key={spec.id}
            className={cx("pt-atom", `pt-atom--${variant}`, folded && "pt-atom--folded", spec.mutation && "pt-atom--mutation")}
            data-atom={spec.id}
            data-folded={folded ? "1" : "0"}
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
          >
            {folded ? (
              <button type="button" className="pt-fold-pill" onClick={() => onToggleFold?.(spec.id)}>
                <span className="pt-fold-dot" />
                <span>{str(spec.props.label, spec.type)}</span>
                {spec.mutation && <span className="pt-stream-meta">写操作</span>}
              </button>
            ) : (
              <AtomView spec={spec} host={host} />
            )}
          </div>
        );
      })}
    </div>
  );
}
