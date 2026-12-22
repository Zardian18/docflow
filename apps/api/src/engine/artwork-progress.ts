import type { ArtworkWait } from '@docflow/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { artworkRequests, orderEvents } from '../db/schema.js';
import type { Interval } from './clock.js';

/** Who has a request after each action (template ARTWORK_ROUTES; APPROVE and ACCEPT are history) */
const AFTER: Record<string, 'DESIGN' | 'CLARIFY' | 'BACK'> = {
  REQUEST: 'DESIGN',
  ANSWER: 'DESIGN',
  RETURN: 'DESIGN',
  ASK: 'CLARIFY',
  SUBMIT: 'BACK',
  APPROVE: 'BACK',
  ACCEPT: 'BACK',
};
const ORDER: ArtworkWait['state'][] = ['DESIGN', 'CLARIFY'];

export interface ArtworkProgress {
  /** Requests not back with the Creator yet, by who has them, each with how long (D51) */
  waits: ArtworkWait[];
  /** When the last request came back to the Creator, once none is out */
  backSince: Date | null;
  /** While Design had a request: not the Creator's time */
  away: Interval[];
  /** Per request: the event that last handed it over, and every time Design has had it */
  requests: Map<string, { handedOver: string; since: Date; design: Interval[] }>;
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
      id: orderEvents.id,
      requestId: sql<string>`${orderEvents.details}->>'requestId'`,
      action: sql<string>`${orderEvents.details}->>'action'`,
      at: orderEvents.createdAt,
    })
    .from(orderEvents)
    .where(and(inArray(orderEvents.orderId, withArtwork), eq(orderEvents.type, 'CBM_ARTWORK')))
    .orderBy(asc(orderEvents.createdAt));

  for (const orderId of withArtwork) {
    const out: Array<{ state: ArtworkWait['state']; since: Date }> = [];
    const back: Date[] = [];
    const byRequest: ArtworkProgress['requests'] = new Map();
    for (const r of requests.filter((x) => x.orderId === orderId)) {
      const steps = events.filter((e) => e.requestId === r.id);
      const design: Interval[] = [];
      steps.forEach((e, i) => {
        const state = AFTER[e.action];
        const endedAt = steps[i + 1]?.at ?? null;
        if (state === 'DESIGN') design.push({ startedAt: e.at, endedAt });
        if (endedAt || !state) return;
        if (state === 'BACK') back.push(e.at);
        else out.push({ state, since: e.at });
      });
      const last = steps.at(-1);
      if (last) byRequest.set(r.id, { handedOver: last.id, since: last.at, design });
    }
    result.set(orderId, {
      waits: ORDER.flatMap((state) => {
        const mine = out.filter((o) => o.state === state);
        if (mine.length === 0) return [];
        const since = new Date(Math.min(...mine.map((o) => o.since.getTime())));
        return [{ state, count: mine.length, since: since.toISOString() }];
      }),
      backSince:
        out.length === 0 && back.length > 0
          ? new Date(Math.max(...back.map((d) => d.getTime())))
          : null,
      away: [...byRequest.values()].flatMap((r) => r.design),
      requests: byRequest,
    });
  }
  return result;
}
