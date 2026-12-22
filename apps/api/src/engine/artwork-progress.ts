import type { ArtworkWait } from '@docflow/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { artworkRequests, orderEvents } from '../db/schema.js';
import type { Interval } from './clock.js';

/** Where each action on an artwork request leaves it (template ARTWORK_ROUTES) */
const AFTER: Record<string, ArtworkWait['state'] | 'ACCEPTED'> = {
  REQUEST: 'DESIGN',
  ANSWER: 'DESIGN',
  RETURN: 'DESIGN',
  ASK: 'CLARIFY',
  SUBMIT: 'REGULATION',
  APPROVE: 'CREATOR',
  ACCEPT: 'ACCEPTED',
};
const ORDER: ArtworkWait['state'][] = ['DESIGN', 'REGULATION', 'CLARIFY', 'CREATOR'];

export interface ArtworkProgress {
  /** Requests not accepted yet, by who has them, each with how long (D51) */
  waits: ArtworkWait[];
  /** When the last request was accepted, once none is open */
  backSince: Date | null;
  /** While Design or Regulation had a request: not the Creator's time */
  away: Interval[];
}

/**
 * Who really has the CBM while artwork is being made (D51), read from the requests and their
 * history. For tracking only: the CBM step stays the Creator's, and nobody's access changes.
 * No title or message is included, since not everyone who sees the order may read them.
 */
export async function artworkProgress(
  db: Db,
  orderIds: string[],
): Promise<Map<string, ArtworkProgress>> {
  const result = new Map<string, ArtworkProgress>();
  if (orderIds.length === 0) return result;
  const requests = await db
    .select({ id: artworkRequests.id, orderId: artworkRequests.orderId })
    .from(artworkRequests)
    .where(inArray(artworkRequests.orderId, orderIds));
  if (requests.length === 0) return result;
  const withArtwork = [...new Set(requests.map((r) => r.orderId))];
  const events = await db
    .select({
      requestId: sql<string>`${orderEvents.details}->>'requestId'`,
      action: sql<string>`${orderEvents.details}->>'action'`,
      at: orderEvents.createdAt,
    })
    .from(orderEvents)
    .where(and(inArray(orderEvents.orderId, withArtwork), eq(orderEvents.type, 'CBM_ARTWORK')))
    .orderBy(asc(orderEvents.createdAt));

  for (const orderId of withArtwork) {
    const open: Array<{ state: ArtworkWait['state']; since: Date }> = [];
    const accepted: Date[] = [];
    const away: Interval[] = [];
    for (const r of requests.filter((x) => x.orderId === orderId)) {
      const steps = events.filter((e) => e.requestId === r.id);
      steps.forEach((e, i) => {
        const state = AFTER[e.action];
        const endedAt = steps[i + 1]?.at ?? null;
        if (state === 'DESIGN' || state === 'REGULATION') away.push({ startedAt: e.at, endedAt });
        if (endedAt || !state) return;
        if (state === 'ACCEPTED') accepted.push(e.at);
        else open.push({ state, since: e.at });
      });
    }
    result.set(orderId, {
      waits: ORDER.flatMap((state) => {
        const mine = open.filter((o) => o.state === state);
        if (mine.length === 0) return [];
        const since = new Date(Math.min(...mine.map((o) => o.since.getTime())));
        return [{ state, count: mine.length, since: since.toISOString() }];
      }),
      backSince:
        open.length === 0 && accepted.length > 0
          ? new Date(Math.max(...accepted.map((d) => d.getTime())))
          : null,
      away,
    });
  }
  return result;
}
