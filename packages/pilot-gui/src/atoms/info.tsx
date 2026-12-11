import { useMemo } from "react";
import DOMPurify from "dompurify";
import { ui, useUiLocale } from "../i18n.ts";
import { EntityRefLink } from "../EntityRef.tsx";
import { injectPointers, PointerText } from "../PointerText.tsx";
import { asRef, cx, humanCountdown, list, numList, str, tone } from "../util.ts";
import type { AtomProps } from "./types.ts";

export function TextHero({ spec, host }: AtomProps) {
  const p = spec.props;
  const locale = useUiLocale();
  const title = (locale === "en-US" ? str(p.englishTitle) : "") || str(p.title, spec.type);
  return (
    <div>
      {str(p.kicker) && <div className="pt-hero-kicker">{str(p.kicker)}</div>}
      <h2 className="pt-hero-title">{title}</h2>
      {str(p.subtitle) && (
        <div className="pt-hero-sub">
          <PointerText text={str(p.subtitle)} host={host} />
        </div>
      )}
    </div>
  );
}

export function MetaStrip({ spec, host }: AtomProps) {
  const items = list<{ label?: unknown; value?: unknown; ref?: unknown }>(spec.props.items);
  const breadcrumb = spec.props.breadcrumb === true;
  return (
    <div className={cx("pt-meta", breadcrumb && "pt-meta--crumb")}>
      {items.map((it, i) => {
        const ref = asRef(it.ref);
        const value = str(it.value);
        const label = str(it.label);
        return (
          <span className="pt-meta-item" key={i}>
            {breadcrumb && i > 0 && (
              <span className="pt-meta-sep" aria-hidden="true">›</span>
            )}
            {label && <span className="pt-meta-key">{label}</span>}
            {ref ? (
              <EntityRefLink entityRef={ref} onOpen={host.onEntityRef}>
                <b className="pt-meta-link">{value || ref.label}</b>
              </EntityRefLink>
            ) : (
              <b>
                <PointerText text={value} host={host} />
              </b>
            )}
          </span>
        );
      })}
    </div>
  );
}

export function StatusBadge({ spec }: AtomProps) {
  const t = tone(spec.props.tone);
  return <span className={cx("pt-badge", t !== "neutral" && `pt-badge--${t}`)}>{str(spec.props.label, "状态")}</span>;
}

export function Countdown({ spec }: AtomProps) {
  useUiLocale();
  const p = spec.props;
  const hours = typeof p.hoursLeft === "number" && Number.isFinite(p.hoursLeft) ? p.hoursLeft : hoursUntil(str(p.deadline));
  if (hours === null) return <span className="pt-metric-hint">—</span>;
  const explicitTone = typeof p.tone === "string" ? tone(p.tone) : null;
  const derived = explicitTone ?? (hours > 0 && hours < 12 ? "danger" : hours <= 0 || hours < 48 ? "warn" : "neutral");
  const label = ui(str(p.label, hours <= 0 ? "" : "后截止"));
  return (
    <div className={cx("pt-countdown", derived !== "neutral" && `pt-countdown--${derived}`)}>
      <span className="pt-countdown-value">{humanCountdown(hours)}</span>
      {label && hours > 0 && <span className="pt-countdown-label">{label}</span>}
    </div>
  );
}

function hoursUntil(iso: string): number | null {
  if (!iso) return null;
  const t = Date.parse(iso.includes(" ") ? iso.replace(" ", "T") : iso);
  if (Number.isNaN(t)) return null;
  return (t - Date.now()) / 3_600_000;
}

/** 外部链接一律新标签打开，防止点题面/公告里的 URL 直接把 PilotTHU 当前页跳走 */
function hardenLinks(html: string): string {
  return html.replace(/<a\b([^>]*)>/gi, (_m, attrs: string) => {
    const cleaned = attrs.replace(/\s+(?:target|rel)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    return `<a${cleaned} target="_blank" rel="noopener noreferrer">`;
  });
}

export function RichDoc({ spec, host }: AtomProps) {
  const p = spec.props;
  const html = str(p.html);
  const pointers = host.pointers;
  /* 稳定 dangerouslySetInnerHTML 引用，避免父级状态刷新在 pointerdown/pointerup 之间重建内部虚线按钮导致吞 click */
  const renderedHtml = useMemo(() => {
    if (!html) return null;
    const clean = hardenLinks(DOMPurify.sanitize(html, { USE_PROFILES: { html: true } }));
    return { __html: injectPointers(clean, pointers ?? []) };
  }, [html, pointers]);
  if (renderedHtml) {
    return <div className="pt-doc" dangerouslySetInnerHTML={renderedHtml} />;
  }
  const placeholder = str(p.placeholder);
  if (placeholder) return <div className="pt-doc"><p>{placeholder}</p></div>;
  const text = str(p.text);
  return (
    <div className="pt-doc">
      {text.split(/\n{2,}/).map((para, i) => (
        <p key={i}>
          {para.split("\n").map((line, j) => (
            <span key={j}>
              {j > 0 && <br />}
              <PointerText text={line} host={host} />
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

export function MetricTile({ spec }: AtomProps) {
  const p = spec.props;
  const stats = list<{ label?: unknown; value?: unknown; unit?: unknown; hint?: unknown }>(p.stats);
  if (stats.length > 0) {
    return (
      <div className="pt-stat-band" style={{ gridTemplateColumns: `repeat(${Math.min(4, stats.length)}, minmax(0, 1fr))` }}>
        {stats.map((s, i) => (
          <div className="pt-stat-cell" key={i}>
            <span className="pt-metric-label">{str(s.label)}</span>
            <span className="pt-metric-line">
              <span className="pt-metric-value">{str(s.value, "—")}</span>
              {str(s.unit) && <span className="pt-metric-unit">{str(s.unit)}</span>}
            </span>
            {str(s.hint) && <span className="pt-metric-hint">{str(s.hint)}</span>}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="pt-metric">
      <span className="pt-metric-label">{str(p.label)}</span>
      <span className="pt-metric-line">
        <span className="pt-metric-value">{str(p.value, "—")}</span>
        {str(p.unit) && <span className="pt-metric-unit">{str(p.unit)}</span>}
      </span>
      {str(p.hint) && <span className="pt-metric-hint">{str(p.hint)}</span>}
    </div>
  );
}

function fmtScale(n: number, unit: string): string {
  const text = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return unit ? `${text} ${unit}` : text;
}

export function Sparkline({ spec }: AtomProps) {
  const p = spec.props;
  const pts = numList(p.points);
  const unit = str(p.unit);
  if (pts.length < 2) return <span className="pt-metric-hint">{str(p.label, "暂无趋势")}</span>;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const flat = max - min < 1e-6;
  const span = flat ? 1 : max - min;
  const w = 100;
  const h = 44;
  const padY = 4;
  const usableH = h - padY * 2;
  const coords = pts.map((v, i) => [(i / (pts.length - 1)) * w, flat ? h / 2 : padY + usableH - ((v - min) / span) * usableH] as const);
  const line = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1]!;
  const delta = pts[pts.length - 1]! - pts[0]!;
  const deltaText = `${delta > 0 ? "+" : ""}${fmtScale(delta, unit)}`;
  return (
    <div className="pt-spark">
      {str(p.label) && (
        <div className="pt-spark-head">
          <span className="pt-metric-label">{str(p.label)}</span>
          <span className="pt-spark-delta">{deltaText}</span>
        </div>
      )}
      <div className="pt-spark-plot">
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={str(p.label, "趋势")}>
          <path className="pt-spark-area" d={`${line} L${w},${h} L0,${h} Z`} />
          <path className="pt-spark-line" d={line} />
        </svg>
        <span className="pt-spark-dot" style={{ left: `${last[0]}%`, top: `${(last[1] / h) * 100}%` }} aria-hidden="true" />
      </div>
      <div className="pt-spark-scale">
        <span>低 {fmtScale(min, unit)}</span>
        <span>高 {fmtScale(max, unit)}</span>
      </div>
    </div>
  );
}

export function EntityChip({ spec, host }: AtomProps) {
  const ref = asRef(spec.props.ref);
  if (!ref) {
    return (
      <span className="pt-chip">
        <PointerText text={str(spec.props.label, "未命名")} host={host} />
      </span>
    );
  }
  return (
    <span className="pt-chip">
      {str(spec.props.prefix) && <span className="pt-stream-meta">{str(spec.props.prefix)}</span>}
      <EntityRefLink entityRef={ref} onOpen={host.onEntityRef}>
        <PointerText text={ref.label} host={host} bare />
      </EntityRefLink>
      {str(spec.props.hint) && <span className="pt-stream-meta">{str(spec.props.hint)}</span>}
      <span className="pt-row-chevron" aria-hidden="true">↗</span>
    </span>
  );
}
