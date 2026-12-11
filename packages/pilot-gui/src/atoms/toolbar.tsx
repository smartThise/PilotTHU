import type { AtomHost } from "./types.ts";
import { ui } from "../i18n.ts";
import { cx, list, str } from "../util.ts";

export interface EmbeddedTabGroup {
  atomId: string;
  label?: string;
  value: string;
  options: Array<{ id: string; label: string }>;
}

export interface EmbeddedFilter {
  atomId: string;
  value: string;
  placeholder: string;
  submitLabel?: string;
  submitAction?: string;
}

export function parseTabGroup(raw: unknown): EmbeddedTabGroup | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const options = list<{ id?: unknown; label?: unknown }>(o.options)
    .map((x) => ({ id: str(x.id), label: str(x.label) }))
    .filter((x) => x.id && x.label);
  if (options.length === 0) return null;
  return { atomId: str(o.atomId, "tab"), label: str(o.label) || undefined, value: str(o.value, options[0]!.id), options };
}

export function parseFilter(raw: unknown): EmbeddedFilter | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  return {
    atomId: str(o.atomId, "filter"),
    value: str(o.value),
    placeholder: str(o.placeholder, "筛选……"),
    ...(str(o.submitLabel) ? { submitLabel: str(o.submitLabel), submitAction: str(o.submitAction, "search-domain") } : {}),
  };
}

/** 紧贴在列表 / 课表 / 占用矩阵内部顶部的分段胶囊与筛选条，永远不与被控内容拆散 */
export function EmbeddedToolbar({
  tabs,
  subTabs,
  filter,
  host,
  compact = false,
  inline = false,
}: {
  tabs?: EmbeddedTabGroup | null;
  subTabs?: EmbeddedTabGroup | null;
  filter?: EmbeddedFilter | null;
  host: AtomHost;
  compact?: boolean;
  inline?: boolean;
}) {
  if (!tabs && !subTabs && !filter) return null;
  return (
    <div className={cx("pt-toolbar", compact && "pt-toolbar--compact", inline && "pt-toolbar--inline")}>
      {tabs && (
        <div className="pt-seg" role="tablist" aria-label={tabs.label}>
          {tabs.options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="tab"
              aria-selected={tabs.value === o.id}
              className="pt-seg-btn"
              onClick={() => host.onAction(tabs.atomId, "pill", o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {subTabs && (
        <div className="pt-pills pt-toolbar-sub">
          {subTabs.options.map((o) => (
            <button
              key={o.id}
              type="button"
              className="pt-pill pt-pill--sm"
              aria-pressed={subTabs.value === o.id}
              onClick={() => host.onAction(subTabs.atomId, "pill", o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {filter && (
        <div className="pt-search-inline">
          <input
            className="pt-filter pt-filter--sm"
            value={filter.value}
            placeholder={filter.placeholder}
            aria-label={filter.placeholder}
            onChange={(e) => host.onAction(filter.atomId, "filter", e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && filter.submitAction) {
                e.preventDefault();
                host.onAction(filter.atomId, filter.submitAction);
              }
            }}
          />
          {filter.value && (
            <button
              type="button"
              className="pt-inline-clear"
              aria-label={ui("清空")}
              onClick={() => host.onAction(filter.atomId, "filter", "")}
            >
              ×
            </button>
          )}
          {filter.submitLabel && filter.submitAction && (
            <button
              type="button"
              className="pt-inline-go"
              onClick={() => host.onAction(filter.atomId, filter.submitAction!)}
            >
              {filter.submitLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
