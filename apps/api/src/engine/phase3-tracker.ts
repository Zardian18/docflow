import { phase3IndiaDay, type Phase3Tracker } from '@docflow/shared';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { orderEvents as e } from '../db/schema.js';

/** Read model only: derive existing milestones without replaying workflow. */
export async function phase3Trackers(db: Db, orderIds: string[]) {
  const trackers = new Map<string, Phase3Tracker>();
  if (!orderIds.length) return trackers;
  const events = await db
    .select({ orderId: e.orderId, type: e.type, at: e.createdAt })
    .from(e)
    .where(
      and(
        inArray(e.orderId, orderIds),
        or(
          and(eq(e.stepKey, 'invoice'), eq(e.type, 'CONFIRMED')),
          and(eq(e.stepKey, 'sailed'), eq(e.type, 'LOGGED')),
        ),
      ),
    )
    .orderBy(asc(e.createdAt));
  for (const event of events) {
    const tracker = trackers.get(event.orderId);
    if (event.type === 'CONFIRMED' && !tracker) {
      trackers.set(event.orderId, { confirmedOn: phase3IndiaDay(event.at), sailedOn: null });
    } else if (event.type === 'LOGGED' && tracker && !tracker.sailedOn) {
      tracker.sailedOn = phase3IndiaDay(event.at);
    }
  }
  return trackers;
}
