import { EntityRefLink } from "../EntityRef.tsx";
import { PointerText } from "../PointerText.tsx";
import { asRef, bool, cx, list, str, strList } from "../util.ts";
import { EmbeddedToolbar, parseFilter, parseTabGroup } from "./toolbar.tsx";
import type { AtomProps } from "./types.ts";

export function DocPreviewer({ spec, host }: AtomProps) {
  const p = spec.props;
  const prose = bool(p.prose);
  return (
    <div className="pt-preview">
      <div className="pt-preview-head">
        <span className="pt-preview-title">{str(p.title, "预览")}</span>
        <span className="pt-stream-meta">{str(p.meta, str(p.kind, ""))}</span>
      </div>
      <div className={cx("pt-preview-body", prose && "pt-preview-body--prose")}>
        <PointerText text={str(p.body, "（空文档）")} host={host} />
      </div>
    </div>
  );
}

export function ProbMatrix({ spec }: AtomProps) {
  const labels = strList(spec.props.labels);
  const cells = list<unknown[]>(spec.props.cells);
  const n = Math.max(1, labels.length);
  return (
    <div className="pt-matrix" style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
      {cells.flatMap((row, r) =>
        row.map((v, c) => (
          <div className="pt-matrix-cell" key={`${r}-${c}`}>
            {typeof v === "number" ? `${Math.round(v * 100)}%` : str(v)}
          </div>
        )),
      )}
    </div>
  );
}

export function SlotMatrix({ spec, host }: AtomProps) {
  const rows = strList(spec.props.rows);
  const cols = strList(spec.props.cols);
  const taken = list<unknown[]>(spec.props.taken);
  const tabs = parseTabGroup(spec.props.tabs);
  const subTabs = parseTabGroup(spec.props.subTabs);
  const filter = parseFilter(spec.props.filter);
  const toolbar = <EmbeddedToolbar tabs={tabs} subTabs={subTabs} filter={filter} host={host} />;
  if (rows.length === 0) {
    return (
      <div className="pt-slot-section">
        {toolbar}
        <div className="pt-metric-hint pt-stream-empty">{str(spec.props.empty, "暂无数据")}</div>
      </div>
    );
  }
  const n = Math.max(1, cols.length);
  return (
    <div className="pt-slot-section">
      {toolbar}
      <div className="pt-slot-wrap">
      <div className="pt-slot-grid" style={{ gridTemplateColumns: `minmax(96px, 1.8fr) repeat(${n}, minmax(30px, 1fr))` }}>
        <div className="pt-slot-head pt-slot-head--label">{str(spec.props.rowTitle, "名称")}</div>
        {cols.map((col, c) => (
          <div className="pt-slot-head" key={`c-${c}`}>
            {col}
          </div>
        ))}
        {rows.flatMap((row, r) => [
          <div className="pt-slot-row-label" key={`rl-${r}`} title={row}>
            {row}
          </div>,
          ...cols.map((_col, c) => {
            const value = taken[r]?.[c];
            const busy = bool(value);
            return (
              <div className={cx("pt-matrix-cell", busy && "pt-matrix-cell--taken")} key={`${r}-${c}`}>
                {value === null ? "—" : busy ? "占" : "空"}
              </div>
            );
          }),
        ])}
      </div>
      </div>
    </div>
  );
}
