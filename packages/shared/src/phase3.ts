import { z } from 'zod';

/** India calendar dates of the two Phase 3 milestone actions. */
export const Phase3Tracker = z.object({
  confirmedOn: z.iso.date(),
  sailedOn: z.iso.date().nullable(),
});
export type Phase3Tracker = z.infer<typeof Phase3Tracker>;

const indiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const phase3IndiaDay = (date: Date) => indiaDate.format(date);

export function phase3Elapsed(tracker: Phase3Tracker, now: Date) {
  const end = tracker.sailedOn ?? phase3IndiaDay(now);
  return 1 + Math.max(0, (Date.parse(end) - Date.parse(tracker.confirmedOn)) / 86_400_000);
}
