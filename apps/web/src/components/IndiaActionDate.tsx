import { phase3IndiaDay } from '@docflow/shared';
import { useSyncExternalStore } from 'react';

const currentDay = () => phase3IndiaDay(new Date());

function subscribe(update: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    clearTimeout(timer);
    const now = new Date();
    const midnight = Date.parse(`${phase3IndiaDay(now)}T00:00:00+05:30`) + 86_400_000;
    timer = setTimeout(refresh, midnight - now.getTime());
  }
  function refresh() {
    update();
    schedule();
  }
  schedule();
  document.addEventListener('visibilitychange', refresh);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', refresh);
  };
}

/** Preview only: the action request never sends this value. */
export function IndiaActionDate() {
  const day = useSyncExternalStore(subscribe, currentDay, currentDay);
  return (
    <span className="text-muted-foreground block text-xs">
      Action date (India): <time dateTime={day}>{day}</time>
    </span>
  );
}
