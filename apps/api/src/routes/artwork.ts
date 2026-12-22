import { IdParam, viewableInline } from '@docflow/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  artworkRequests as requests,
  artworkFiles,
  employees,
  holderIntervals,
  orders,
  orderSlotPeople,
  orderEvents,
} from '../db/schema.js';
import {
  artworkNeedsSubmission,
  canSeeOrder,
  hasApproverRole,
  inSlot,
  seesArtwork,
} from '../engine/access.js';
import { loadCtxs, type OrderCtx } from '../engine/engine.js';
import { claimUploads, prepareFiles, removeUploadObjects } from '../engine/files.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { currentUser } from '../plugins/auth.js';
import type { StorageService } from '../storage/storage.js';
import { perUserLimit, type RouteDeps } from './deps.js';

async function loadCtx(
  q: import('../db/client.js').Db | import('../db/client.js').Tx,
  id: string,
  lock = false,
) {
  const ctx = (await loadCtxs(q, [id], lock)).get(id);
  if (!ctx) throw notFound('Artwork');
  return ctx;
}
function allowed(
  routes: Record<string, Record<string, string>>,
  state: string,
  design: boolean,
  regulation: boolean,
  creator: boolean,
) {
  const holder = state === 'DESIGN' ? design : state === 'REGULATION' ? regulation : creator;
  return holder ? Object.keys(routes[state] ?? {}) : [];
}
function coverFor(r: typeof requests.$inferSelect, ctx: OrderCtx) {
  const cycle = ctx.template.artworkPreparation!;
  const creator = (ctx.slots.get(cycle.creator) ?? []).slice().sort().join(',');
  return `${r.id}:${r.revision}:${r.state}:${creator}`;
}
export const artworkRoutes: FastifyPluginAsyncZod<
  Pick<RouteDeps, 'db' | 'limits'> & { storage: StorageService }
> = async (app, { db, limits, storage }) => {
  const url = '/v1/orders/:id/artwork';
  const config = perUserLimit(limits.userActionsPerMinute);
  app.get(
    '/v1/artwork-work',
    { schema: { querystring: z.object({ cover: z.literal('yes').optional() }) } },
    async (req) => {
      const user = currentUser(req);
      const rows = await db
        .select({
          orderId: orders.id,
          ref: orders.ref,
          requestId: requests.id,
          productName: requests.productName,
          state: requests.state,
          // When it last changed hands (D51)
          since: sql<
            string | null
          >`(select max(e.created_at) from order_events e where e.order_id = ${orders.id} and e.type = 'CBM_ARTWORK' and e.details->>'requestId' = ${requests.id}::text)`,
          // What the Creator attached to work from (D49)
          documents: sql<number>`(select count(*)::int from artwork_files f where f.request_id = ${requests.id} and f.version = 0)`,
        })
        .from(requests)
        .innerJoin(orders, eq(orders.id, requests.orderId))
        .where(
          and(
            eq(orders.status, 'ACTIVE'),
            req.query.cover === 'yes' && hasApproverRole(user)
              ? sql`${requests.state} <> 'ACCEPTED'`
              : or(
                  user.teams.includes('DESIGN') ? eq(requests.state, 'DESIGN') : undefined,
                  user.teams.includes('REGULATION') ? eq(requests.state, 'REGULATION') : undefined,
                  and(
                    inArray(requests.state, ['CLARIFY', 'CREATOR']),
                    sql`exists(select 1 from ${orderSlotPeople} s where s.order_id=${orders.id} and s.employee_id=${user.id} and s.slot='CREATOR')`,
                  ),
                ),
          ),
        )
        .orderBy(asc(requests.createdAt));
      return rows.map((r) => ({ ...r, since: r.since ? new Date(r.since).toISOString() : null }));
    },
  );
  app.post(
    url,
    {
      config,
      schema: {
        params: IdParam,
        body: z.strictObject({
          preparation: z.iso.datetime(),
          productName: z.string().trim().min(1).max(200),
          /** Optional (D51): the title is enough */
          brief: z.string().trim().max(4000).default(''),
          /** Optional documents for Design to work from, any accepted type (D49) */
          uploadIds: z.array(z.uuid()).max(20).default([]),
        }),
      },
    },
    async (req, reply) => {
      const user = currentUser(req);
      const check = async (q: typeof db | import('../db/client.js').Tx, lock: boolean) => {
        const ctx = await loadCtx(q, req.params.id, lock);
        const cycle = ctx.template.artworkPreparation;
        if (!cycle || !inSlot(ctx, cycle.creator, user.id)) throw notFound('Artwork');
        if (
          ctx.order.status !== 'ACTIVE' ||
          !ctx.tasks.some(
            (t) =>
              t.stepKey === cycle.parent && t.status === 'OPEN' && t.holderSlot === cycle.creator,
          )
        )
          throw conflict('PREPARATION_CLOSED', 'CBM preparation is no longer open.');
        const task = ctx.tasks.find((t) => t.stepKey === cycle.parent)!;
        const [current] = await q
          .select({ at: holderIntervals.startedAt })
          .from(holderIntervals)
          .where(and(eq(holderIntervals.taskId, task.id), isNull(holderIntervals.endedAt)));
        if (current?.at.toISOString() !== req.body.preparation)
          throw conflict('STALE_PREPARATION', 'CBM preparation changed. Refresh and try again.');
        return { ctx, cycle };
      };
      // Checked before any file is copied, and again under the lock
      await check(db, false);
      const { files, discard } = await prepareFiles(
        db,
        storage,
        user.id,
        req.params.id,
        req.body.uploadIds.map((uploadId) => ({ uploadId, kind: 'ARTWORK' as const })),
      );
      let result: { id: string };
      try {
        result = await db.transaction(async (tx) => {
          const { ctx, cycle } = await check(tx, true);
          const [r] = await tx
            .insert(requests)
            .values({
              orderId: ctx.order.id,
              productName: req.body.productName,
              brief: req.body.brief,
            })
            .returning({ id: requests.id });
          if (files.length) {
            await claimUploads(tx, files);
            await tx.insert(artworkFiles).values(
              files.map((f) => ({
                requestId: r!.id,
                version: 0,
                documentName: f.fileName,
                fileKey: f.fileKey,
                fileName: f.fileName,
                fileMime: f.fileMime,
                fileSize: f.fileSize,
                fileSha256: f.fileSha256,
              })),
            );
          }
          await tx.insert(orderEvents).values({
            orderId: ctx.order.id,
            actorId: user.id,
            actingAs: cycle.creator,
            type: 'CBM_ARTWORK',
            comment: req.body.brief || null,
            details: { requestId: r!.id, productName: req.body.productName, action: 'REQUEST' },
          });
          return r!;
        });
      } catch (error) {
        await discard();
        throw error;
      }
      await removeUploadObjects(storage, files);
      return reply.code(201).send(result);
    },
  );
  app.post(
    `${url}/:requestId/actions`,
    {
      config,
      schema: {
        params: IdParam.extend({ requestId: z.uuid() }),
        body: z.strictObject({
          revision: z.number().int().positive(),
          coverToken: z.string().max(512).optional(),
          action: z.enum(['ASK', 'ANSWER', 'SUBMIT', 'APPROVE', 'RETURN', 'ACCEPT']),
          comment: z.string().trim().max(4000).optional(),
          files: z
            .array(
              z.strictObject({
                uploadId: z.uuid(),
                documentName: z.string().trim().min(1).max(200),
              }),
            )
            .max(40)
            .default([]),
        }),
      },
    },
    async (req, reply) => {
      const { id, requestId } = req.params;
      const user = currentUser(req);
      const input = req.body;
      const perform = async (q: typeof db | import('../db/client.js').Tx, lock: boolean) => {
        const ctx = await loadCtx(q, id, lock);
        const cycle = ctx.template.artworkPreparation;
        if (!cycle || !seesArtwork(user, ctx)) throw notFound('Artwork');
        const [row] = await q
          .select()
          .from(requests)
          .where(and(eq(requests.orderId, id), eq(requests.id, requestId)));
        if (!row || (artworkNeedsSubmission(user, ctx) && !row.version)) throw notFound('Artwork');
        if (ctx.order.status !== 'ACTIVE' || row.revision !== input.revision)
          throw conflict('STALE_ARTWORK', 'Artwork changed. Refresh and try again.');

        const actual = allowed(
          cycle.routes,
          row.state,
          user.teams.includes(cycle.design),
          user.teams.includes(cycle.review),
          inSlot(ctx, cycle.creator, user.id),
        );
        if (!actual.includes(input.action)) {
          if (
            !hasApproverRole(user) ||
            !input.coverToken ||
            !allowed(cycle.routes, row.state, true, true, true).includes(input.action)
          )
            throw forbidden();
          if (input.coverToken !== coverFor(row, ctx))
            throw conflict('STALE_ARTWORK', 'Artwork assignment changed.');
        }
        if (['RETURN', 'ASK', 'ANSWER'].includes(input.action) && !input.comment)
          throw badRequest('A reason or clarification is required.');
        if ((input.action === 'SUBMIT') !== input.files.length > 0)
          throw badRequest('Submit the complete named set of files.');
        return { row, cycle };
      };
      await perform(db, false);
      const { files, discard } = await prepareFiles(
        db,
        storage,
        user.id,
        id,
        input.files.map((f) => ({ ...f, kind: 'ARTWORK' })),
      ).catch(async (error) => {
        await db.transaction((tx) => perform(tx, true));
        throw error;
      });
      try {
        await db.transaction(async (tx) => {
          const { row, cycle } = await perform(tx, true);
          const version = row.version + (input.action === 'SUBMIT' ? 1 : 0);
          if (files.length) {
            await claimUploads(tx, files);
            await tx.insert(artworkFiles).values(
              files.map((f, i) => ({
                requestId,
                version,
                documentName: input.files[i]!.documentName,
                fileKey: f.fileKey,
                fileName: f.fileName,
                fileMime: f.fileMime,
                fileSize: f.fileSize,
                fileSha256: f.fileSha256,
              })),
            );
          }
          const state = cycle.routes[row.state]![input.action]!;
          await tx
            .update(requests)
            .set({ state, version, revision: row.revision + 1 })
            .where(eq(requests.id, requestId));
          await tx.insert(orderEvents).values({
            orderId: id,
            actorId: user.id,
            actingAs:
              row.state === 'DESIGN'
                ? cycle.design
                : row.state === 'REGULATION'
                  ? cycle.review
                  : cycle.creator,
            type: 'CBM_ARTWORK',
            comment: input.comment,
            details: { requestId, action: input.action, productName: row.productName, version },
          });
        });
      } catch (error) {
        await discard();
        throw error;
      }
      await removeUploadObjects(storage, files);
      return reply.code(204).send();
    },
  );
  app.get(
    `${url}/:requestId/files/:fileId`,
    {
      schema: {
        params: IdParam.extend({ requestId: z.uuid(), fileId: z.uuid() }),
        querystring: z.object({ mode: z.enum(['view', 'download']).default('download') }),
      },
    },
    async (req, reply) => {
      const { id, requestId, fileId } = req.params;
      const ctx = await loadCtx(db, id);
      if (!seesArtwork(currentUser(req), ctx)) throw notFound('Artwork');
      const [f] = await db
        .select({
          key: artworkFiles.fileKey,
          name: artworkFiles.fileName,
          mime: artworkFiles.fileMime,
          submitted: requests.version,
        })
        .from(artworkFiles)
        .innerJoin(requests, eq(requests.id, artworkFiles.requestId))
        .where(
          and(eq(requests.orderId, id), eq(requests.id, requestId), eq(artworkFiles.id, fileId)),
        );
      // Regulation joins a request, its reference documents included, once a set is submitted
      if (!f || (!f.submitted && artworkNeedsSubmission(currentUser(req), ctx)))
        throw notFound('Artwork');
      // Same short-lived plain link as every other document, so View and Download work as
      // ordinary browser navigations (no CORS dependency on the storage bucket).
      const link = await storage.presignGet(f.key, {
        fileName: f.name,
        contentType: f.mime,
        expiresInSeconds: 60,
        disposition: req.query.mode === 'view' && viewableInline(f.mime) ? 'inline' : 'attachment',
      });
      return reply
        .header('cache-control', 'private, no-store')
        .send({ url: link.url, expiresAt: link.expiresAt.toISOString() });
    },
  );
  app.get(url, { schema: { params: IdParam } }, async (req) => {
    const ctx = await loadCtx(db, req.params.id);
    if (!seesArtwork(currentUser(req), ctx)) throw notFound('Artwork');
    const rows = await db
      .select()
      .from(requests)
      .where(
        and(
          eq(requests.orderId, ctx.order.id),
          artworkNeedsSubmission(currentUser(req), ctx) ? sql`${requests.version}>0` : undefined,
        ),
      );
    if (!rows.length && !canSeeOrder(currentUser(req), ctx)) throw notFound('Artwork');
    const files = rows.length
      ? await db
          .select({
            requestId: artworkFiles.requestId,
            id: artworkFiles.id,
            version: artworkFiles.version,
            documentName: artworkFiles.documentName,
            fileName: artworkFiles.fileName,
            fileMime: artworkFiles.fileMime,
          })
          .from(artworkFiles)
          .where(
            inArray(
              artworkFiles.requestId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(asc(artworkFiles.version), asc(artworkFiles.documentName))
      : [];
    const history = await db
      .select({
        details: orderEvents.details,
        comment: orderEvents.comment,
        actor: employees.name,
        at: orderEvents.createdAt,
      })
      .from(orderEvents)
      .innerJoin(employees, eq(employees.id, orderEvents.actorId))
      .where(and(eq(orderEvents.orderId, ctx.order.id), eq(orderEvents.type, 'CBM_ARTWORK')))
      .orderBy(asc(orderEvents.createdAt));
    const cycle = ctx.template.artworkPreparation!;
    const user = currentUser(req);
    return rows.map((r) => ({
      ...r,
      coverToken: hasApproverRole(user) && ctx.order.status === 'ACTIVE' ? coverFor(r, ctx) : null,
      coverActions:
        hasApproverRole(user) && ctx.order.status === 'ACTIVE'
          ? allowed(cycle.routes, r.state, true, true, true).filter(
              (a) =>
                !allowed(
                  cycle.routes,
                  r.state,
                  user.teams.includes(cycle.design),
                  user.teams.includes(cycle.review),
                  inSlot(ctx, cycle.creator, user.id),
                ).includes(a),
            )
          : [],
      files: files.filter((f) => f.requestId === r.id),
      history: history.filter((e) => (e.details as { requestId: string }).requestId === r.id),
      actions:
        ctx.order.status === 'ACTIVE'
          ? allowed(
              cycle.routes,
              r.state,
              user.teams.includes(cycle.design),
              user.teams.includes(cycle.review),
              inSlot(ctx, cycle.creator, user.id),
            )
          : [],
    }));
  });
};
