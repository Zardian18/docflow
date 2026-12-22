/**
 * The three day-counters (D24). Days are calendar days in India time (Q51); instants are
 * stored in UTC (invariant 9) and only converted for counting and display.
 */
export const TIME_ZONE = 'Asia/Kolkata';
const DAY_MS = 86_400_000;

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** YYYY-MM-DD of an instant, in India time */
export const localDay = (at: Date) => dayFormat.format(at);

/** Whole calendar days from one India-time date to another */
function daysBetweenLocal(fromDay: string, toDay: string) {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS,
  );
}

/** Trackers A and B: calendar days since the anchor, with the anchor itself */
export function sinceClock(since: Date | null, now = new Date()) {
  if (!since) return null;
  return {
    days: Math.max(0, daysBetweenLocal(localDay(since), localDay(now))),
    since: since.toISOString(),
  };
}

export interface Interval {
  startedAt: Date;
  endedAt: Date | null;
}

/**
 * Tracker C (Q50): total time a holder has had a task, rounded up to whole days. In the
 * owner's example (day 1 with Materials, three days with Regulation, then a day of rework)
 * Materials shows 2 days: the time with Regulation isn't counted. `away` is time inside those
 * intervals when someone else really had it (artwork during the CBM, D51); it may overlap.
 */
export function heldClock(intervals: Interval[], now = new Date(), away: Interval[] = []) {
  if (intervals.length === 0) return null;
  const span = (i: Interval) => [i.startedAt.getTime(), (i.endedAt ?? now).getTime()] as const;
  const others = away.map(span).sort((a, b) => a[0] - b[0]);
  const ms = intervals.reduce((sum, i) => {
    const [start, end] = span(i);
    let held = Math.max(0, end - start);
    let from = start;
    for (const [s, e] of others) {
      held -= Math.max(0, Math.min(e, end) - Math.max(s, from));
      from = Math.max(from, e);
    }
    return sum + held;
  }, 0);
  const first = intervals.reduce((a, b) => (a.startedAt < b.startedAt ? a : b));
  return { days: Math.ceil(ms / DAY_MS), since: first.startedAt.toISOString() };
}

/**
 * Calendar days from one date to another (component rows, D27): still running, counted up to
 * today, while the end date isn't filled in yet. Nothing when the start isn't known.
 */
export function dayCount(from: string | null, to: string | null, now = new Date()) {
  if (!from) return null;
  return {
    days: Math.max(0, daysBetweenLocal(from, to ?? localDay(now))),
    running: to === null,
  };
}
