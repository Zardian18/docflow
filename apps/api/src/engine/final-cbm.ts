import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { channelRounds, documents } from '../db/schema.js';
import type { OrderCtx } from './engine.js';

/** D39: call only after checking order visibility. Resolve evidence, never upload order. */
export async function finalCbmId(db: Db, ctx: OrderCtx): Promise<string | null> {
  if (!ctx.order.chainStartedAt) return null;
  const confirmations = ctx.template.steps.filter((s) => s.effect === 'START_CHAIN');
  const confirmation = confirmations[0];
  if (
    confirmations.length !== 1 ||
    !confirmation ||
    !ctx.tasks.some((t) => t.stepKey === confirmation.key && t.status === 'DONE')
  )
    return null;
  const loops = ctx.template.steps.filter(
    (s) =>
      confirmation.after.includes(s.key) &&
      s.kind === 'REVIEW_LOOP' &&
      s.channel === 'CBM' &&
      s.doc === 'CBM',
  );
  const tasks = ctx.tasks.filter((t) => t.stepKey === loops[0]?.key);
  const task = tasks[0];
  if (loops.length !== 1 || tasks.length !== 1 || task?.status !== 'DONE') return null;
  // LEFT JOIN deliberately retains a second confirmed round even if its file is missing.
  const rows = await db
    .select({ id: documents.id, submitted: channelRounds.submittedAt })
    .from(channelRounds)
    .leftJoin(
      documents,
      and(
        eq(documents.roundId, channelRounds.id),
        eq(documents.taskId, task.id),
        eq(documents.orderId, ctx.order.id),
        eq(documents.kind, 'CBM'),
      ),
    )
    .where(
      and(
        eq(channelRounds.orderId, ctx.order.id),
        eq(channelRounds.taskId, task.id),
        eq(channelRounds.channel, 'CBM'),
        eq(channelRounds.verdict, 'CONFIRMED'),
      ),
    )
    .limit(2);
  return rows.length === 1 && rows[0]?.submitted ? rows[0].id : null;
}
