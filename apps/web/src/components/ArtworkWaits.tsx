import { ARTWORK_WAIT_LABEL, type ArtworkWait } from '@docflow/shared';
import { formatDateTime } from '@/lib/format';
import { waitedFor } from '@/lib/labels';
import { StatusPill } from './StatusPill';

/** Artwork out during CBM preparation: who has it and for how long (D51) */
export function ArtworkWaits({ waits }: { waits: ArtworkWait[] }) {
  return (
    <span className="flex flex-col items-start gap-1">
      {waits.map((w) => {
        const { title, holder } = ARTWORK_WAIT_LABEL[w.state];
        return (
          <span key={w.state} className="flex flex-col items-start gap-0.5">
            <StatusPill tone="amber" className="max-w-full whitespace-normal">
              {`${title}${w.count > 1 ? ` (${w.count})` : ''} · With ${holder}`}
            </StatusPill>
            <span className="text-muted-foreground text-xs">
              For {waitedFor(w.since)}, since {formatDateTime(w.since)}
            </span>
          </span>
        );
      })}
    </span>
  );
}
