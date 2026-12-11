import { useEffect, useState } from "react";
import { EntityRefLink } from "../EntityRef.tsx";
import { PointerText } from "../PointerText.tsx";
import { asRef, cx, list, str, tone } from "../util.ts";
import { EmbeddedToolbar, parseFilter, parseTabGroup } from "./toolbar.tsx";
import { useUiLocale } from "../i18n.ts";
import type { AtomProps } from "./types.ts";

interface StreamRow {
  id?: unknown;
  title?: unknown;
  englishTitle?: unknown;
  sub?: unknown;
  meta?: unknown;
  badge?: unknown;
  badgeTone?: unknown;
  ref?: unknown;
}

const DEFAULT_PAGE_SIZE = 8;

export function ItemStream({ spec, host }: AtomProps) {
  const locale = useUiLocale();
  const rows = list<StreamRow>(spec.props.items);
  const configured = typeof spec.props.limit === "number" && spec.props.limit > 0 ? Math.floor(spec.props.limit) : null;
  const pageSize = configured ?? (rows.length > 10 ? DEFAULT_PAGE_SIZE : rows.length);
  const resetKey = `${spec.id}:${pageSize}:${rows.length}`;
  const [shown, setShown] = useState(pageSize);

  useEffect(() => {
    setShown(pageSize);
  }, [resetKey, pageSize]);

  const tabs = parseTabGroup(spec.props.tabs);
  const subTabs = parseTabGroup(spec.props.subTabs);
  const filter = parseFilter(spec.props.filter);
  const toolbar = <EmbeddedToolbar tabs={tabs} subTabs={subTabs} filter={filter} host={host} />;

  if (rows.length === 0) {
    return (
      <div className="pt-stream-wrap">
        {toolbar}
        <div className="pt-metric-hint pt-stream-empty">{str(spec.props.empty, "这里还没有内容")}</div>
      </div>
    );
  }

  const visible = rows.slice(0, shown);
  const remaining = Math.max(0, rows.length - visible.length);

  return (
    <div className="pt-stream-wrap">
      {toolbar}
      <div className="pt-stream">
      {visible.map((row, i) => {
        const ref = asRef(row.ref);
        const title = (locale === "en-US" ? str(row.englishTitle) : "") || str(row.title, "未命名");
        const sub = str(row.sub);
        const meta = str(row.meta);
        const badge = str(row.badge);
        const bTone = tone(row.badgeTone);
        const inner = (
          <>
            <span className="pt-stream-main">
              <span className="pt-stream-title-row">
                <span className="pt-stream-title">
                  <PointerText text={title} host={host} bare={!!ref} />
                </span>
                {badge && (
                  <span className={cx("pt-stream-badge", bTone !== "neutral" && `pt-stream-badge--${bTone}`)}>
                    {badge}
                  </span>
                )}
              </span>
              {sub && (
                <span className="pt-stream-sub">
                  <PointerText text={sub} host={host} bare={!!ref} />
                </span>
              )}
            </span>
            {(meta || ref) && (
              <span className="pt-row-right">
                {meta && (
                  <span className="pt-stream-meta">
                    <PointerText text={meta} host={host} bare={!!ref} />
                  </span>
                )}
                {ref && <span className="pt-row-chevron" aria-hidden="true">›</span>}
              </span>
            )}
          </>
        );
        return ref ? (
          <button key={str(row.id, String(i))} type="button" className="pt-stream-row" onClick={() => host.onEntityRef(ref)}>
            {inner}
          </button>
        ) : (
          <div key={str(row.id, String(i))} className="pt-stream-row pt-stream-row--static">
            {inner}
          </div>
        );
      })}
      {(remaining > 0 || shown > pageSize) && (
        <div className="pt-stream-footer">
          {remaining > 20 && (
            <button type="button" className="pt-stream-more" onClick={() => setShown((n) => Math.min(rows.length, n + 20))}>
              再显示 20 项
            </button>
          )}
          {remaining > 0 && (
            <button type="button" className="pt-stream-more" onClick={() => setShown(rows.length)}>
              展开全部 ({rows.length})
            </button>
          )}
          {shown > pageSize && (
            <button type="button" className="pt-stream-more" onClick={() => setShown(pageSize)}>
              收起
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

export function KeyValueGrid({ spec, host }: AtomProps) {
  const rows = list<{ key?: unknown; value?: unknown }>(spec.props.rows);
  if (rows.length === 0) return <span className="pt-metric-hint">{str(spec.props.empty, "暂无信息")}</span>;
  return (
    <div className="pt-kv">
      {rows.map((r, i) => {
        const val = str(r.value, "—");
        const block = val.length > 36 || val.includes("\n");
        return (
          <div className={cx("pt-kv-row", block && "pt-kv-row--block")} key={i}>
            <span className="pt-kv-key">{str(r.key)}</span>
            <span className="pt-kv-val">
              <PointerText text={val} host={host} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function AttachmentRow({ spec, host }: AtomProps) {
  const files = list<{ id?: unknown; name?: unknown; size?: unknown; ref?: unknown }>(spec.props.files);
  if (files.length === 0) return <span className="pt-metric-hint">{str(spec.props.empty, "没有附件")}</span>;
  return (
    <div className="pt-attach">
      {files.map((f, i) => {
        const ref = asRef(f.ref);
        const name = str(f.name, "附件");
        const size = str(f.size);
        return (
          <div className="pt-attach-row" key={str(f.id, String(i))}>
            <span className="pt-attach-name">
              {ref ? (
                <EntityRefLink entityRef={ref} onOpen={host.onEntityRef}>
                  <PointerText text={name} host={host} bare />
                </EntityRefLink>
              ) : (
                <PointerText text={name} host={host} />
              )}
            </span>
            {(size || ref) && (
              <span className="pt-row-right">
                {size && <span className="pt-stream-meta">{size}</span>}
                {ref && <span className="pt-row-chevron" aria-hidden="true">›</span>}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function EmptyOrError({ spec, host }: AtomProps) {
  const p = spec.props;
  const title = str(p.title, "暂时没有内容");
  return (
    <div className="pt-empty">
      {title && <span className="pt-empty-title">{title}</span>}
      {str(p.detail) && <span>{str(p.detail)}</span>}
      {str(p.actionLabel) && (
        <button type="button" className="pt-btn pt-btn--quiet" onClick={() => host.onAction(spec.id, str(p.action, "retry"))}>
          {str(p.actionLabel)}
        </button>
      )}
    </div>
  );
}
