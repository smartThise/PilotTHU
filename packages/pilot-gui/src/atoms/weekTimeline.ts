export interface TimeWindow {
  from: number;
  to: number;
}

export interface TimedSlot<T> {
  day: number;
  start: number;
  end: number;
  value: T;
  instant?: boolean;
}

export function timelineMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return minutes < 60 && (hours < 24 || (hours === 24 && minutes === 0)) ? 60 * hours + minutes : null;
}

export function minuteLabel(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function timedSlots<T>(day: number, time: string, value: T): TimedSlot<T>[] {
  const [startText, endText] = time.split(/\s*[-–—]\s*/, 2);
  const start = timelineMinute(startText ?? "");
  if (start === null || start === 1440) return [];
  const end = timelineMinute(endText ?? "");
  if (end === null || end === start) return [{ day, start, end: start + 1, value, instant: true }];
  if (end > start) return [{ day, start, end, value }];
  return [{ day, start, end: 1440, value }, ...(day < 6 && end > 0 ? [{ day: day + 1, start: 0, end, value }] : [])];
}

export function automaticTimeWindow(events: TimedSlot<unknown>[]): TimeWindow {
  let from = 8 * 60;
  let to = 22 * 60;
  for (const event of events) {
    from = Math.min(from, Math.floor(event.start / 60) * 60);
    to = Math.max(to, Math.ceil(event.end / 60) * 60);
  }
  return { from, to };
}

/** Interval lanes are reused whenever an appointment finishes before the next starts. */
export function timelineLanes<T>(slots: TimedSlot<T>[], window: TimeWindow) {
  const visible = slots.filter(slot => slot.end > window.from && slot.start < window.to)
    .map(slot => ({ ...slot, start: Math.max(slot.start, window.from), end: Math.min(slot.end, window.to) }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const placed: Array<TimedSlot<T> & { lane: number; lanes: number }> = [];
  let clusterStart = 0;
  let latestEnd = -1;
  let laneEnds: number[] = [];
  const finishCluster = () => {
    for (let index = clusterStart; index < placed.length; index++) placed[index]!.lanes = laneEnds.length;
  };
  for (const slot of visible) {
    if (slot.start >= latestEnd) {
      finishCluster();
      clusterStart = placed.length;
      laneEnds = [];
    }
    const freeLane = laneEnds.findIndex(end => end <= slot.start);
    const lane = freeLane < 0 ? laneEnds.length : freeLane;
    laneEnds[lane] = slot.end;
    latestEnd = Math.max(...laneEnds);
    placed.push({ ...slot, lane, lanes: 1 });
  }
  finishCluster();
  return placed;
}
