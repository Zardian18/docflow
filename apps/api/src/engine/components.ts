import { COMPONENT_FIELDS, COMPONENT_FIELD_LABEL, ComponentInput } from '@docflow/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AuthUser } from '../auth/sessions.js';
import type { Db, Tx } from '../db/client.js';
import type { StorageService } from '../storage/storage.js';
import { channelRounds, componentChanges, orderComponents, orderProducts } from '../db/schema.js';
import { AppError, forbidden, notFound } from '../errors.js';
import { canEditComponents, canSeeComponents, canSeeOrder } from './access.js';
import { localDay } from './clock.js';
import { actionsFor, advance, loadCtx, logEvent, type OrderCtx } from './engine.js';
import { attachFiles, prepareFiles, removeUploadObjects } from './files.js';

type Input = z.output<typeof ComponentInput>;

const EDITABLE = COMPONENT_FIELDS;

/** That this person may edit the order's component tables (Materials, C2); an unseen order is a 404 */
function checkEditable(user: AuthUser, ctx: OrderCtx) {
  if (!canSeeOrder(user, ctx)) throw notFound('Order');
  if (!canEditComponents(user, ctx)) throw forbidden();
  return ctx;
}

/** Locks the order, then checks the person may edit its component tables */
const editable = async (tx: Tx, user: AuthUser, orderId: string) =>
  checkEditable(user, await loadCtx(tx, orderId, true));

async function componentOr404(db: Db, componentId: string) {
  const [row] = await db.select().from(orderComponents).where(eq(orderComponents.id, componentId));
  if (!row) throw notFound('Component');
  return row;
}

function recordedFields(
  input: Input,
  at: Date,
  before?: { dispatchDate: string | null; deliverDate: string | null },
) {
  const today = localDay(at);
  if (input.poDate && input.poDate > today) {
    throw new AppError(400, 'DATE_IN_FUTURE', `${COMPONENT_FIELD_LABEL.poDate} is in the future.`);
  }
  return {
    ...input,
    dispatchDate: input.markDispatched && !before?.dispatchDate ? today : undefined,
    deliverDate: input.markDelivered && !before?.deliverDate ? today : undefined,
  };
}

async function recordChanges(
  tx: Tx,
  user: AuthUser,
  row: { id: string; orderId: string; productId: string },
  changes: Array<{ field: string; oldValue: string | null; newValue: string | null }>,
  comment: string | null,
  revisionRoundId: string | null = null,
) {
  if (changes.length === 0) return;
  await tx.insert(componentChanges).values(
    changes.map((c) => ({
      componentId: row.id,
      orderId: row.orderId,
      productId: row.productId,
      actorId: user.id,
      revisionRoundId,
      field: c.field,
      oldValue: c.oldValue,
      newValue: c.newValue,
      comment,
    })),
  );
}

export async function addComponent(
  db: Db,
  user: AuthUser,
  orderId: string,
  productId: string,
  input: Input,
) {
  return db.transaction(async (tx) => {
    const ctx = await editable(tx, user, orderId);
    const [product] = await tx
      .select({ id: orderProducts.id, name: orderProducts.name })
      .from(orderProducts)
      .where(and(eq(orderProducts.id, productId), eq(orderProducts.orderId, orderId)));
    if (!product) throw notFound('Product');
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`coalesce(max(${orderComponents.srNo}), 0)::int` })
      .from(orderComponents)
      .where(eq(orderComponents.productId, productId));
    const fields = recordedFields(input, new Date());
    const values = Object.fromEntries(EDITABLE.map((f) => [f, fields[f] ?? null]));
    const [row] = await tx
      .insert(orderComponents)
      .values({ orderId, productId, srNo: n + 1, ...values, name: input.name, kind: input.kind })
      .returning();
    await recordChanges(
      tx,
      user,
      row!,
      EDITABLE.filter((f) => values[f] !== null).map((f) => ({
        field: f,
        oldValue: null,
        newValue: String(values[f]),
      })),
      input.comment,
    );
    const sourceEventId = await logEvent(tx, {
      orderId,
      type: 'COMPONENT_ADDED',
      actorId: user.id,
      actingAs: 'MATERIALS',
      comment: input.comment,
      details: { product: product.name, component: input.name, kind: input.kind },
    });
    await advance(tx, ctx, sourceEventId);
    return row!.id;
  });
}

export async function updateComponent(db: Db, user: AuthUser, componentId: string, input: Input) {
  const existing = await componentOr404(db, componentId);
  await db.transaction(async (tx) => {
    const ctx = await editable(tx, user, existing.orderId);
    const [row] = await tx
      .select()
      .from(orderComponents)
      .where(eq(orderComponents.id, componentId));
    if (!row) throw notFound('Component');
    const at = new Date();
    const fields = recordedFields(input, at, row);
    const changes = EDITABLE.flatMap((f) => {
      if (fields[f] === undefined) return [];
      const before = row[f] === null ? null : String(row[f]);
      const after = fields[f] === null ? null : String(fields[f]);
      return before === after ? [] : [{ field: f, oldValue: before, newValue: after }];
    });
    if (changes.length === 0) {
      // Only a note ("Why") and nothing else changed: keep it, so it shows in the Notes column
      // and the row's history (D28). Saving with neither is a no-op.
      if (!input.comment) return;
      await tx
        .update(orderComponents)
        .set({ updatedAt: new Date() })
        .where(eq(orderComponents.id, componentId));
      await recordChanges(
        tx,
        user,
        row,
        [{ field: 'note', oldValue: null, newValue: input.comment }],
        input.comment,
      );
      await logEvent(tx, {
        orderId: row.orderId,
        type: 'COMPONENT_NOTE',
        actorId: user.id,
        actingAs: 'MATERIALS',
        comment: input.comment,
        details: { component: row.name },
      });
      return;
    }
    await tx
      .update(orderComponents)
      .set({
        ...Object.fromEntries(changes.map((c) => [c.field, c.newValue])),
        updatedAt: at,
      })
      .where(eq(orderComponents.id, componentId));
    await recordChanges(tx, user, row, changes, input.comment);
    const sourceEventId = await logEvent(tx, {
      orderId: row.orderId,
      type: 'COMPONENT_UPDATED',
      actorId: user.id,
      actingAs: 'MATERIALS',
      comment: input.comment,
      details: { component: row.name, fields: changes.map((c) => c.field) },
    });
    await advance(tx, ctx, sourceEventId);
  });
}

/** Edits only the current team's working copy, never the original or a submitted revision. */
export async function updateRevision(
  db: Db,
  user: AuthUser,
  componentId: string,
  roundId: string,
  input: Input,
) {
  const original = await componentOr404(db, componentId);
  await db.transaction(async (tx) => {
    const ctx = await loadCtx(tx, original.orderId, true);
    if (!canSeeOrder(user, ctx) || !canSeeComponents(user, ctx)) throw notFound('Component');
    const task = ctx.tasks.find((t) => t.stepKey === ctx.template.componentReview);
    if (!task) throw notFound('Revision');
    const [round, rejection] = await tx
      .select()
      .from(channelRounds)
      .where(eq(channelRounds.taskId, task.id))
      .orderBy(desc(channelRounds.round))
      .limit(2);
    if (
      !round?.revisionRows ||
      !rejection ||
      round.id !== roundId ||
      round.submittedAt ||
      task.side !== 'SUBMITTER'
    )
      throw new AppError(409, 'REVISION_CLOSED', 'This revision is no longer editable.');
    if (!(await actionsFor(tx, user, ctx, task)).includes('SUBMIT')) throw forbidden();
    const previous = round.revisionRows[componentId] ?? {};
    const before = { ...original, ...previous };
    const at = new Date();
    const fields = recordedFields(input, at, before);
    const changes = EDITABLE.flatMap((field) =>
      fields[field] === undefined || before[field] === fields[field]
        ? []
        : [{ field, oldValue: before[field], newValue: fields[field] ?? null }],
    );
    if (!changes.length && !input.comment) return;
    const now = at.toISOString();
    const overlay = {
      ...previous,
      ...Object.fromEntries(changes.map((c) => [c.field, c.newValue])),
      updatedAt: now,
      ...(input.comment
        ? {
            note: { text: input.comment, byName: user.name, at: now },
            noteAudienceId: rejection.verdictAudienceId,
          }
        : {}),
    };
    await tx
      .update(channelRounds)
      .set({ revisionRows: { ...round.revisionRows, [componentId]: overlay } })
      .where(eq(channelRounds.id, roundId));
    await recordChanges(
      tx,
      user,
      original,
      changes.length ? changes : [{ field: 'note', oldValue: null, newValue: input.comment }],
      input.comment,
      roundId,
    );
    await logEvent(tx, {
      orderId: original.orderId,
      stepKey: task.stepKey,
      taskId: task.id,
      type: 'COMPONENT_UPDATED',
      actorId: user.id,
      actingAs: task.holderTeam!,
      audienceId: rejection.verdictAudienceId,
      comment: input.comment,
      details: {
        component: before.name,
        revision: round.round - 1,
        fields: changes.map((c) => c.field),
      },
    });
  });
}

export async function deleteComponent(
  db: Db,
  user: AuthUser,
  componentId: string,
  comment: string | null,
) {
  const existing = await componentOr404(db, componentId);
  await db.transaction(async (tx) => {
    const ctx = await editable(tx, user, existing.orderId);
    await tx.delete(orderComponents).where(eq(orderComponents.id, componentId));
    await recordChanges(
      tx,
      user,
      existing,
      [{ field: 'deleted', oldValue: existing.name, newValue: null }],
      comment,
    );
    const sourceEventId = await logEvent(tx, {
      orderId: existing.orderId,
      type: 'COMPONENT_DELETED',
      actorId: user.id,
      actingAs: 'MATERIALS',
      comment,
      details: { component: existing.name },
    });
    await advance(tx, ctx, sourceEventId);
  });
}

/**
 * Materials attaches a component's purchase order (D29). A new one replaces the shown one; the
 * earlier ones stay in the order's documents. Only Materials, approvers, Head Approvers and Admin
 * open POs (template.docAccess, docsByAccessOnly).
 */
export async function uploadComponentPo(
  db: Db,
  storage: StorageService,
  user: AuthUser,
  componentId: string,
  uploadId: string,
) {
  const existing = await componentOr404(db, componentId);
  // Who may, before touching the upload (checked again under the lock)
  checkEditable(user, await loadCtx(db, existing.orderId));
  const { files, discard } = await prepareFiles(db, storage, user.id, existing.orderId, [
    { uploadId, kind: 'PO' },
  ]);
  try {
    await db.transaction(async (tx) => {
      const ctx = await editable(tx, user, existing.orderId);
      const [doc] = await attachFiles(tx, files, {
        orderId: existing.orderId,
        taskId: null,
        roundId: null,
        userId: user.id,
        componentId,
      });
      const sourceEventId = await logEvent(tx, {
        orderId: existing.orderId,
        type: 'COMPONENT_PO',
        actorId: user.id,
        actingAs: 'MATERIALS',
        details: {
          component: existing.name,
          documents: [{ id: doc!.id, kind: doc!.kind, fileName: doc!.fileName }],
        },
      });
      await advance(tx, ctx, sourceEventId);
    });
  } catch (err) {
    await discard();
    throw err;
  }
  await removeUploadObjects(storage, files);
}
