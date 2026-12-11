import { ui } from "../i18n.ts";

export interface DeadlineLabel {
  dateTime: string;
  text: string;
  tone: "red" | "yellow" | "gray";
  overdue: boolean;
}

export function DeadlineTime({ deadline }: { deadline: DeadlineLabel }) {
  return <time className="pt-deadline-time" dateTime={deadline.dateTime} data-tone={deadline.tone}>
    {ui(deadline.overdue ? "已过截止 · {time}" : "{time} 截止", { time: deadline.text })}
  </time>;
}
