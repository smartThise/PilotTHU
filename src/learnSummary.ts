import type { MockCourse, MockHomework } from "./mockData.ts";

export function homeworkStatus(item: MockHomework): "todo" | "overdue" | "submitted" | "graded" {
  if (item.graded) return "graded";
  if (item.submitted) return "submitted";
  return Number.isFinite(item.hoursLeft) && item.hoursLeft < 0 ? "overdue" : "todo";
}

export function courseLearnSummary(course: MockCourse, homework: MockHomework[]) {
  const due = homework.filter(item =>
    item.course.id === course.ref.id && !item.submitted && Number.isFinite(item.hoursLeft) && item.hoursLeft >= 0,
  ).sort((a, b) => a.hoursLeft - b.hoursLeft);
  return {
    due: Math.max(0, due.length || course.pendingHomeworkFallback || 0),
    next: due[0],
    notices: Math.max(0, course.notices),
    files: Math.max(0, course.unreadFiles ?? 0),
  };
}
