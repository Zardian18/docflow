import { phase3Elapsed, phase3IndiaDay, type Phase3Tracker } from '@docflow/shared';
import { useSyncExternalStore } from 'react';

// An open dashboard advances at India midnight without polling the API or waking Render.
function subscribeMidnight(update: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    const now = new Date();
    const midnight = Date.parse(`${phase3IndiaDay(now)}T00:00:00+05:30`) + 86_400_000;
    timer = setTimeout(() => {
      update();
      schedule();
    }, midnight - now.getTime());
  }
  schedule();
  return () => clearTimeout(timer);
}
const noSubscription = () => () => {};

export function Phase3Clock({ tracker }: { tracker: Phase3Tracker | null }) {
  const snapshot = () => (tracker ? phase3Elapsed(tracker, new Date()) : 0);
  const day = useSyncExternalStore(
    tracker && !tracker.sailedOn ? subscribeMidnight : noSubscription,
    snapshot,
    snapshot,
  );
  if (!tracker) return <span>Not started</span>;
  return (
    <span className="flex flex-col gap-0.5">
      <strong>{tracker.sailedOn ? `Final · Day ${day}` : `Day ${day}`}</strong>
      <span className="text-muted-foreground text-xs">Invoice confirmed {tracker.confirmedOn}</span>
      {tracker.sailedOn && (
        <span className="text-muted-foreground text-xs">Sailed {tracker.sailedOn}</span>
      )}
    </span>
  );
}
