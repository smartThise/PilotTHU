import type { AtomManifest, AtomSpec, AtomType } from "@pilotthu/brain";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { AtomView } from "./atoms/index.tsx";
import { EmbeddedToolbar, parseTabGroup } from "./atoms/toolbar.tsx";
import type { AtomHost } from "./atoms/types.ts";
import { EntityRefLink } from "./EntityRef.tsx";
import { ui, useUiLocale } from "./i18n.ts";
import { asRef, cx, list, str } from "./util.ts";

/** 页面头原子：标题永远在最上面，状态 / 倒计时 / 内联元信息并进标题下那一行。 */
const HEADER_TYPES = new Set<AtomType>(["TextHero", "MetaStrip", "StatusBadge", "Countdown"]);

function isHoistedHeader(spec: AtomSpec): boolean {
  if (spec.type === "TextHero") return true;
  if (spec.props.inline === false) return false;
  return HEADER_TYPES.has(spec.type);
}

/** 不加底色的原子：虚线上传框、独立胶囊、筛选框、按钮、面包屑。 */
const BARE_TYPES = new Set<AtomType>([
  "FileDropzone",
  "OptionPills",
  "QuickFilterInput",
  "ActionButton",
  "EntityChip",
  "MetaStrip",
]);

/** 需要小标题的原子（MetricTile / Sparkline 自带小标题，不再重复）。 */
const LABELED_TYPES = new Set<AtomType>([
  "RichDoc",
  "ItemStream",
  "KeyValueGrid",
  "AttachmentRow",
  "TextComposer",
  "DocPreviewer",
  "WeekGrid",
  "ProbMatrix",
  "SlotMatrix",
  "EmptyOrError",
]);

const INLINE_TAB_TYPES = new Set<AtomType>(["ItemStream", "WeekGrid", "SlotMatrix"]);
export interface FlowCanvasProps {
  manifest: AtomManifest;
  host: AtomHost;
  className?: string;
  fillViewportAtom?: string;
  footer?: ReactNode;
}

function Card({ spec, host, index }: { spec: AtomSpec; host: AtomHost; index: number }) {
  const [foldedByUser, setFoldedByUser] = useState<boolean | null>(null);
  const folded = !spec.essential && (foldedByUser ?? spec.props.defaultFolded === true);
  const delay = { animationDelay: `${Math.min(index, 10) * 48}ms` };
  const label = str(spec.props.label, spec.type);
  if (folded) {
    return (
      <button
        type="button"
        className="pt-fold-row"
        style={delay}
        data-atom={spec.id}
        data-folded="1"
        aria-expanded={false}
        onClick={() => setFoldedByUser(false)}
      >
        <span className="pt-fold-dot" />
        <span className="pt-fold-label">{label}</span>
        <span className="pt-row-right">
          {spec.mutation && <span className="pt-stream-meta">写操作</span>}
          <span className="pt-row-chevron">›</span>
        </span>
      </button>
    );
  }
  const labeled = LABELED_TYPES.has(spec.type);
  const canCollapse = !spec.essential && (spec.props.defaultFolded === true || foldedByUser !== null) && labeled;
  const rawTabs = INLINE_TAB_TYPES.has(spec.type) ? parseTabGroup(spec.props.tabs) : null;
  const inlineTabs = labeled && rawTabs && rawTabs.options.length <= 5 ? rawTabs : null;
  const bodySpec = inlineTabs ? { ...spec, props: { ...spec.props, tabs: undefined } } : spec;
  const isBare = BARE_TYPES.has(spec.type) || (spec.type === "MetricTile" && Array.isArray(spec.props.stats) && spec.props.stats.length > 0);
  return (
    <section
      className={cx("pt-card", isBare && "pt-card--bare")}
      style={delay}
      data-atom={spec.id}
      data-folded="0"
    >
      {labeled && (label || inlineTabs || canCollapse) && (
        <div className="pt-card-head">
          <div className="pt-card-label">{label}</div>
          {(inlineTabs || canCollapse) && (
            <div className="pt-card-head-right">
              {inlineTabs && <EmbeddedToolbar tabs={inlineTabs} host={host} inline />}
              {canCollapse && (
                <button
                  type="button"
                  className="pt-fold-toggle"
                  aria-label={ui("收起 {label}", { label })}
                  onClick={() => setFoldedByUser(true)}
                >
                  {ui("收起")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <AtomView spec={bodySpec} host={host} />
    </section>
  );
}

function Head({ atoms, host }: { atoms: AtomSpec[]; host: AtomHost }) {
  const locale = useUiLocale();
  const title = atoms.find((a) => a.type === "TextHero");
  const metas = atoms.filter((a) => a !== title);
  if (!title && metas.length === 0) return null;
  const p = title?.props ?? {};
  const heading = (locale === "en-US" ? str(p.englishTitle) : "") || str(p.title, title?.type);
  const kicker = str(p.kicker);
  const englishKicker = locale === "en-US" ? str(p.englishKicker) : "";
  const kickerRef = asRef(p.kickerRef);
  const subtitle = str(p.subtitle);
  const actions = list<unknown>(p.actions).map(asRef).filter((r): r is NonNullable<typeof r> => !!r);
  return (
    <header className="pt-head">
      {kickerRef && kicker && (
        <div className="pt-head-kicker">
          <EntityRefLink entityRef={kickerRef} onOpen={host.onEntityRef}>{englishKicker || undefined}</EntityRefLink>
          <span className="pt-head-arrow" aria-hidden="true">↗</span>
        </div>
      )}
      <div className="pt-head-row">
        <div className="pt-head-main">
          {title && <h1 className="pt-head-title">{ui(heading)}</h1>}
          {subtitle && <span className="pt-head-sub">{subtitle}</span>}
        </div>
        {actions.length > 0 && (
          <nav className="pt-head-actions" aria-label="相关入口">
            {actions.map((ref) => (
              <button key={`${ref.kind}:${ref.id}`} type="button" className="pt-head-link" onClick={() => host.onEntityRef(ref)}>
                <span>{ref.label}</span>
              </button>
            ))}
          </nav>
        )}
      </div>
      {metas.length > 0 && (
        <div className="pt-head-meta">
          {metas.map((m) => (
            <AtomView key={m.id} spec={m} host={host} />
          ))}
        </div>
      )}
    </header>
  );
}

export function FlowCanvas({ manifest, host, className, fillViewportAtom, footer }: FlowCanvasProps) {
  const [flash, setFlash] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFlash(false), 1080);
    return () => clearTimeout(timer);
  }, []);

  const headAtoms = manifest.atoms.filter(isHoistedHeader);
  const bodyAtoms = manifest.atoms.filter(spec => !isHoistedHeader(spec));
  const primary = bodyAtoms.find(spec => spec.id === fillViewportAtom);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest?.("[data-pointer]") as HTMLElement | null;
    if (!el) return;
    const hit = (host.pointers ?? []).find((p) => `${p.ref.kind}:${p.ref.id}` === el.dataset.pointer);
    if (hit) {
      e.stopPropagation();
      host.onEntityRef(hit.ref);
    }
  };

  return (
    <div className={cx("pt-flow", flash && "is-flash", className)} onClick={onClick}>
      {primary ? (
        <>
          <div className="pt-flow-primary">
            <Head atoms={headAtoms} host={host} />
            <Card key={primary.id} spec={primary} host={host} index={0} />
          </div>
          {bodyAtoms.filter(spec => spec !== primary).map((spec, i) => <Card key={spec.id} spec={spec} host={host} index={i + 1} />)}
        </>
      ) : (
        <>
          <Head atoms={headAtoms} host={host} />
          {bodyAtoms.map((spec, index) => <Card key={spec.id} spec={spec} host={host} index={index} />)}
        </>
      )}
      {footer}
    </div>
  );
}
