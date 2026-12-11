import { ui } from "@pilotthu/gui";
import { selectionPreferenceLimit, type SelectionFlag } from "./lib/selectionRules.ts";

export interface SelectionVolunteerRow {
  id: string;
  title: string;
  subtitle?: string;
  flag: SelectionFlag;
  rank?: number;
}

export function SelectionVolunteers({ rows, flagName, loading, disabled, feedback, estimate, change, open }: {
  rows: SelectionVolunteerRow[];
  flagName: (flag: SelectionFlag) => string;
  loading: boolean;
  disabled: boolean;
  feedback?: string;
  estimate: (id: string, rank: number) => number | null;
  change: (id: string, rank: number) => void;
  open: (id: string) => void;
}) {
  if (loading || !rows.length) return <p className="pv-empty">{ui(loading ? "正在读取本学期志愿…" : "暂无已选课程")}</p>;
  const flags: SelectionFlag[] = ["bx", "xx", "rx", "ty"];
  const label = (rank: number | undefined) => ui(rank === 0 ? "任选优先志愿" : rank === undefined ? "档位待确认" : "第 {choice} 志愿", { choice: rank ?? "" });
  return <div className="xk-volunteer-overview">
    {feedback && <p role="status">{feedback}</p>}
    {flags.map(flag => {
      const group = rows.filter(row => row.flag === flag);
      if (!group.length) return null;
      return <section key={flag} className="xk-surface xk-volunteer-group">
        <h3>{ui(flagName(flag))}</h3>
        {[...group.some(row => row.rank === 0) ? [0] : [], 1, 2, 3, ...group.some(row => row.rank === undefined) ? [undefined] : []].map(rank => {
          const occupants = group.filter(row => row.rank === rank);
          const limit = rank === undefined ? Infinity : selectionPreferenceLimit(flag, rank);
          return <div className="xk-volunteer-tier" key={rank ?? "unknown"}>
            <div className="xk-volunteer-tier-head">
              <strong>{label(rank)}</strong>
              <span>{Number.isFinite(limit) ? `${occupants.length}/${limit}` : occupants.length}</span>
            </div>
            {occupants.map(row => <div className="xk-volunteer-course" key={row.id}>
              <button type="button" className="xk-volunteer-course-title" onClick={() => open(row.id)}>
                <strong>{row.title}</strong>{row.subtitle && <small>{row.subtitle}</small>}
              </button>
              {rank !== undefined && <div className="xk-volunteer-chances">
                {[1, 2, 3].map(target => {
                  const full = group.filter(other => other.id !== row.id && other.rank === target).length >= selectionPreferenceLimit(flag, target);
                  const current = rank === target;
                  const percent = estimate(row.id, target);
                  return <button type="button" key={target} className="xk-small" data-current={current} aria-current={current || undefined}
                    title={full ? ui("该档位已满") : undefined}
                    disabled={disabled || full || current || rank === 0}
                    onClick={() => change(row.id, target)}>
                    <small>{label(target)}</small><b>{percent === null ? "—" : `${Math.round(percent * 100)}%`}</b>
                  </button>;
                })}
              </div>}
            </div>)}
          </div>;
        })}
      </section>;
    })}
  </div>;
}
