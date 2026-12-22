import {
  CancelOrderRequest,
  MarketingUpdate,
  ComponentChange,
  ComponentInput,
  ComponentTables,
  CURRENT_TEMPLATE,
  IdParam,
  OrderCreate,
  OrderDetail,
  ProductionDetail,
  OrderEvent,
  OrderListQuery,
  OrderSlotUpdate,
  OrderSummary,
  paginated,
  RenameOrderRequest,
  ReplaceSlotPersonRequest,
  ShareCandidate,
  Slot,
  TaskActionRequest,
  WorkQuery,
  WorkResponse,
  stepOf,
  findTemplate,
  viewableInline,
  type Team,
} from '@docflow/shared';
import { and, asc, count, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AuthUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import {
  audiences,
  marketingUpdateFiles,
  orderEvents,
  buyers,
  privateAttachments,
  productionBatches,
  orderProducts,
  channelRounds,
  componentChanges,
  documents,
  employees,
  orderComponents,
  orders,
  orderSlotPeople,
  tasks,
} from '../db/schema.js';
import { canSeeComponents, seesPrivatePhaseByRole } from '../engine/access.js';
import { sinceClock } from '../engine/clock.js';
import { artworkProgress } from '../engine/artwork-progress.js';
import { phase3Trackers } from '../engine/phase3-tracker.js';
import { finalCbmId } from '../engine/final-cbm.js';
import {
  addComponent,
  deleteComponent,
  updateComponent,
  updateRevision,
  uploadComponentPo,
} from '../engine/components.js';
import {
  act,
  postMarketingUpdate,
  cancelOrder,
  createOrder,
  renameOrder,
  replaceSlotPerson,
  shareableCondition,
  updateOrderSlot,
} from '../engine/engine.js';
import {
  componentTables,
  orderDetail,
  orderTimeline,
  privacyFor,
  visibleCtx,
} from '../engine/views.js';
import { dismissReminder, markNoticeRead, myWork } from '../engine/work.js';
import { artworkRoutes } from './artwork.js';
import { notFound } from '../errors.js';
import { currentUser, requireUser } from '../plugins/auth.js';
import type { StorageService } from '../storage/storage.js';
import { perUserLimit, type RouteDeps } from './deps.js';
import { containsPattern } from './query-helpers.js';

const FILE_LINK_SECONDS = 5 * 60;

/**
 * Orders this person may list (§4.8): Admin all; named people theirs; team members once the
 * order reaches the phase their team joins in. Uses the current template's phases.
 */
function visibleTo(user: AuthUser): SQL | undefined {
  // Admin, Approvers see every order (D30)
  if (
    user.capabilities.includes('ADMIN') ||
    user.capabilities.includes('APPROVER') ||
    user.capabilities.includes('HEAD_APPROVER')
  )
    return undefined;
  const named = sql`(${orders.createdBy} = ${user.id} or exists (
    select 1 from ${orderSlotPeople} s where s.order_id = ${orders.id} and s.employee_id = ${user.id}))`;
  const phases = user.teams.map((t: Team) => CURRENT_TEMPLATE.teamVisibleFrom[t]);
  if (phases.length === 0) return named;
  const from = Math.min(...phases);
  return sql`(${named} or (select coalesce(max(t.phase), 0) from ${tasks} t where t.order_id = ${orders.id}) >= ${from})`;
}

async function listOrders(db: Db, user: AuthUser, query: z.output<typeof OrderListQuery>) {
  const pattern = query.q ? containsPattern(query.q) : undefined;
  // A phase hidden from Marketing alone (D29) stays hidden here too: no step titles from it,
  // and no filtering by its steps, which would reveal how far it has got
  const privateSteps = seesPrivatePhaseByRole(user, CURRENT_TEMPLATE)
    ? undefined
    : CURRENT_TEMPLATE.phasePrivacy;
  const asMarketing = user.capabilities.includes('MARKETING')
    ? sql<boolean>`true`
    : sql<boolean>`exists (select 1 from ${orderSlotPeople} s where s.order_id = ${orders.id}
        and s.slot = 'MARKETING' and s.employee_id = ${user.id})`;
  const stepHidden =
    query.stepKey &&
    privateSteps &&
    CURRENT_TEMPLATE.steps.find((s) => s.key === query.stepKey)?.phase === privateSteps.phase;
  const phaseOf = sql<number>`coalesce((select min(t.phase) from ${tasks} t where t.order_id = ${orders.id} and t.status = 'OPEN'),
                                      (select max(t.phase) from ${tasks} t where t.order_id = ${orders.id}), 1)`;
  const where = and(
    visibleTo(user),
    query.status ? eq(orders.status, query.status) : undefined,
    query.buyerId ? eq(orders.buyerId, query.buyerId) : undefined,
    query.phase ? sql`${phaseOf} = ${query.phase}` : undefined,
    query.stepKey
      ? sql`exists (select 1 from ${tasks} t where t.order_id = ${orders.id} and t.step_key = ${query.stepKey} and t.status = 'OPEN')`
      : undefined,
    stepHidden ? sql`not ${asMarketing}` : undefined,
    query.createdFrom ? gte(orders.createdAt, new Date(query.createdFrom)) : undefined,
    query.createdTo ? lte(orders.createdAt, new Date(query.createdTo)) : undefined,
    pattern
      ? or(sql`lower(${buyers.name}) like ${pattern}`, sql`lower(${orders.ref}) like ${pattern}`)
      : undefined,
  );
  const SORT: Record<typeof query.sort, SQL> = {
    updated: sql`${orders.updatedAt}`,
    created: sql`${orders.createdAt}`,
    number: sql`${orders.number}`,
    buyer: sql`lower(${buyers.name})`,
    // Older anchor = more days; nulls (not started) last
    trackerA: sql`${orders.productionStartedAt}`,
    trackerB: sql`${orders.chainStartedAt}`,
  };
  const order = query.dir === 'asc' ? asc : desc;
  const [rows, [totals]] = await Promise.all([
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.ref,
        buyerName: buyers.name,
        status: orders.status,
        phase: phaseOf,
        templateKey: orders.templateKey,
        templateVersion: orders.templateVersion,
        productionStartedAt: orders.productionStartedAt,
        chainStartedAt: orders.chainStartedAt,
        closedAt: orders.closedAt,
        createdAt: orders.createdAt,
        updatedAt: orders.updatedAt,
        asMarketing: privateSteps ? asMarketing : sql<boolean>`false`,
      })
      .from(orders)
      .innerJoin(buyers, eq(buyers.id, orders.buyerId))
      .where(where)
      .orderBy(sql`${order(SORT[query.sort])} nulls last`, order(orders.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db
      .select({ total: count() })
      .from(orders)
      .innerJoin(buyers, eq(buyers.id, orders.buyerId))
      .where(where),
  ]);
  const open = rows.length
    ? await db
        .select({ orderId: tasks.orderId, stepKey: tasks.stepKey })
        .from(tasks)
        .where(
          and(
            inArray(
              tasks.orderId,
              rows.map((r) => r.id),
            ),
            eq(tasks.status, 'OPEN'),
          ),
        )
    : [];
  const [trackers, progress] = await Promise.all([
    phase3Trackers(
      db,
      rows.map((r) => r.id),
    ),
    artworkProgress(
      db,
      rows.filter((r) => r.status === 'ACTIVE').map((r) => r.id),
    ),
  ]);
  return {
    items: rows.map((r) => {
      const template = findTemplate(r.templateKey, r.templateVersion);
      const hidden = r.asMarketing ? template.phasePrivacy?.phase : undefined;
      const artwork = progress.get(r.id)?.waits ?? [];
      const current = [
        ...new Set(
          open
            .filter((t) => t.orderId === r.id)
            .map((t) => stepOf(template, t.stepKey))
            .filter((s) => s.phase !== hidden)
            // While artwork is out, who has that is shown instead of the CBM step (D51)
            .filter((s) => !artwork.length || s.key !== template.artworkPreparation?.parent)
            .map((s) => s.title),
        ),
      ];
      return {
        id: r.id,
        number: r.number,
        ref: r.ref,
        buyerName: r.buyerName,
        status: r.status,
        phase: Number(r.phase),
        current,
        artwork,
        trackerA: sinceClock(r.productionStartedAt, r.closedAt ?? undefined),
        phase3Tracker: trackers.get(r.id) ?? null,
        trackerB: sinceClock(r.chainStartedAt, r.closedAt ?? undefined),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    }),
    total: totals?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export const orderRoutes: FastifyPluginAsyncZod<RouteDeps & { storage: StorageService }> = async (
  app,
  { db, storage, limits },
) => {
  app.addHook('onRequest', requireUser);
  await app.register(artworkRoutes, { db, storage, limits });

  app.post(
    '/v1/orders',
    {
      config: perUserLimit(limits.userActionsPerMinute),
      schema: { body: OrderCreate, response: { 201: z.object({ id: z.uuid() }) } },
    },
    async (request, reply) => {
      const id = await createOrder(db, storage, currentUser(request), request.body);
      request.log.info({ orderId: id, actorId: currentUser(request).id }, 'order created');
      return reply.code(201).send({ id });
    },
  );

  app.get(
    '/v1/orders',
    { schema: { querystring: OrderListQuery, response: { 200: paginated(OrderSummary) } } },
    async (request) => listOrders(db, currentUser(request), request.query),
  );

  app.get(
    '/v1/orders/:id',
    { schema: { params: IdParam, response: { 200: OrderDetail } } },
    async (request) => orderDetail(db, currentUser(request), request.params.id),
  );

  app.get(
    '/v1/orders/:id/timeline',
    { schema: { params: IdParam, response: { 200: OrderEvent.array() } } },
    async (request) => orderTimeline(db, currentUser(request), request.params.id),
  );

  app.post(
    '/v1/orders/:id/marketing-updates',
    {
      config: perUserLimit(limits.userActionsPerMinute),
      schema: { params: IdParam, body: MarketingUpdate },
    },
    async (request, reply) => {
      await postMarketingUpdate(db, storage, currentUser(request), request.params.id, request.body);
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/tasks/:id/actions',
    {
      config: perUserLimit(limits.userActionsPerMinute),
      schema: { params: IdParam, body: TaskActionRequest },
    },
    async (request, reply) => {
      const user = currentUser(request);
      await act(db, storage, user, request.params.id, request.body);
      request.log.info(
        { taskId: request.params.id, actorId: user.id, action: request.body.action },
        'task action',
      );
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/orders/:id/cancel',
    { schema: { params: IdParam, body: CancelOrderRequest } },
    async (request, reply) => {
      await cancelOrder(db, currentUser(request), request.params.id, request.body.reason);
      return reply.code(204).send();
    },
  );

  // The Creator renames the order to match the PI (D27); the change is in the history
  app.put(
    '/v1/orders/:id/ref',
    { schema: { params: IdParam, body: RenameOrderRequest } },
    async (request, reply) => {
      await renameOrder(db, currentUser(request), request.params.id, request.body.ref);
      return reply.code(204).send();
    },
  );

  // Marketing changes an approval stage of this order before it starts (D27)
  app.put(
    '/v1/orders/:id/slots/:slot',
    {
      schema: {
        params: z.object({ id: z.uuid(), slot: Slot }),
        body: OrderSlotUpdate,
      },
    },
    async (request, reply) => {
      const user = currentUser(request);
      await updateOrderSlot(db, user, request.params.id, request.params.slot, request.body);
      request.log.info(
        { orderId: request.params.id, actorId: user.id, slot: request.params.slot },
        'order slot changed',
      );
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/orders/:id/replace-person',
    { schema: { params: IdParam, body: ReplaceSlotPersonRequest } },
    async (request, reply) => {
      await replaceSlotPerson(db, currentUser(request), request.params.id, request.body);
      return reply.code(204).send();
    },
  );

  // Only published batches exist; delivery and an empty work queue never remove them.
  app.get(
    '/v1/production-details',
    { schema: { response: { 200: z.array(ProductionDetail) } } },
    async (request) => {
      const user = currentUser(request);
      const logistics = user.teams.includes('LOGISTICS');
      const b = productionBatches;
      return db
        .select({
          orderId: orders.id,
          orderRef: orders.ref,
          productName: orderProducts.name,
          productId: b.productId,
          batchNo: b.batchNo,
          manufacturer: b.manufacturer,
          expiry: b.expiry,
          packedKg: b.packedKg,
          quantity: b.quantity,
          unit: b.unit,
          coaText: b.coaText,
          documentId: b.documentId,
          fileName: documents.fileName,
          fileMime: documents.fileMime,
        })
        .from(b)
        .innerJoin(documents, eq(documents.id, b.documentId))
        .innerJoin(orderProducts, eq(orderProducts.id, b.productId))
        .innerJoin(orders, eq(orders.id, orderProducts.orderId))
        .where(
          logistics
            ? undefined
            : sql`exists(select 1 from ${orderSlotPeople} s where s.order_id=${orders.id} and s.slot='MARKETING' and s.employee_id=${user.id})`,
        )
        .orderBy(desc(orders.createdAt), asc(orderProducts.position), asc(b.batchNo));
    },
  );

  // A short-lived link to one document, only for people allowed that document kind
  app.get(
    '/v1/documents/:id/file',
    {
      schema: {
        params: IdParam,
        querystring: z.object({ mode: z.enum(['view', 'download']).default('download') }),
        response: { 200: z.object({ url: z.url(), expiresAt: z.iso.datetime({ offset: true }) }) },
      },
    },
    async (request) => {
      const user = currentUser(request);
      const [doc] = await db.select().from(documents).where(eq(documents.id, request.params.id));
      if (!doc) throw notFound('Document');
      const ctx = await visibleCtx(db, user, doc.orderId);
      // Kind, private audience and hidden phase, as everywhere else (D29)
      if (
        !(await privacyFor(db, user, ctx)).seesDoc(doc) &&
        !(doc.kind === 'CBM' && doc.id === (await finalCbmId(db, ctx)))
      )
        throw notFound('Document');
      const inline = request.query.mode === 'view' && viewableInline(doc.fileMime);
      const link = await storage.presignGet(doc.fileKey, {
        fileName: doc.fileName,
        expiresInSeconds: FILE_LINK_SECONDS,
        disposition: inline ? 'inline' : 'attachment',
        contentType: doc.fileMime,
      });
      return { url: link.url, expiresAt: link.expiresAt.toISOString() };
    },
  );

  // A message attachment never resolves through the workflow-document endpoint (or vice versa).
  app.get(
    '/v1/private-attachments/:id/file',
    {
      schema: {
        params: IdParam,
        response: { 200: z.object({ url: z.url(), expiresAt: z.iso.datetime({ offset: true }) }) },
      },
    },
    async (request) => {
      const user = currentUser(request);
      const [privateRow] = await db
        .select({ file: privateAttachments, orderId: audiences.orderId })
        .from(privateAttachments)
        .innerJoin(audiences, eq(audiences.id, privateAttachments.audienceId))
        .where(eq(privateAttachments.audienceId, request.params.id));
      const row = privateRow
        ? { ...privateRow, taskId: privateRow.file.taskId, audienceId: privateRow.file.audienceId }
        : (
            await db
              .select({
                file: marketingUpdateFiles,
                orderId: orderEvents.orderId,
                taskId: orderEvents.taskId,
                audienceId: orderEvents.audienceId,
              })
              .from(marketingUpdateFiles)
              .innerJoin(orderEvents, eq(orderEvents.id, marketingUpdateFiles.eventId))
              .where(eq(marketingUpdateFiles.eventId, request.params.id))
          )[0];
      if (!row) throw notFound('Attachment');
      const { file, orderId } = row;
      const ctx = await visibleCtx(db, user, orderId);
      if (!(await privacyFor(db, user, ctx)).seesPart(row.taskId, row.audienceId))
        throw notFound('Attachment');
      const link = await storage.presignGet(file.fileKey, {
        fileName: file.fileName,
        expiresInSeconds: FILE_LINK_SECONDS,
        disposition: 'attachment',
        contentType: file.fileMime,
      });
      return { url: link.url, expiresAt: link.expiresAt.toISOString() };
    },
  );

  // ---- Component tables -------------------------------------------------------

  app.get(
    '/v1/orders/:id/components',
    { schema: { params: IdParam, response: { 200: ComponentTables } } },
    async (request) => componentTables(db, currentUser(request), request.params.id),
  );

  app.post(
    '/v1/orders/:id/products/:productId/components',
    {
      schema: {
        params: z.object({ id: z.uuid(), productId: z.uuid() }),
        body: ComponentInput,
        response: { 201: z.object({ id: z.uuid() }) },
      },
    },
    async (request, reply) => {
      const id = await addComponent(
        db,
        currentUser(request),
        request.params.id,
        request.params.productId,
        request.body,
      );
      return reply.code(201).send({ id });
    },
  );

  app.put(
    '/v1/components/:id',
    { schema: { params: IdParam, body: ComponentInput } },
    async (request, reply) => {
      await updateComponent(db, currentUser(request), request.params.id, request.body);
      return reply.code(204).send();
    },
  );

  app.put(
    '/v1/components/:id/revisions/:roundId',
    { schema: { params: z.object({ id: z.uuid(), roundId: z.uuid() }), body: ComponentInput } },
    async (request, reply) => {
      await updateRevision(
        db,
        currentUser(request),
        request.params.id,
        request.params.roundId,
        request.body,
      );
      return reply.code(204).send();
    },
  );

  app.delete(
    '/v1/components/:id',
    {
      schema: {
        params: IdParam,
        querystring: z.object({ comment: z.string().trim().max(500).optional() }),
      },
    },
    async (request, reply) => {
      await deleteComponent(
        db,
        currentUser(request),
        request.params.id,
        request.query.comment || null,
      );
      return reply.code(204).send();
    },
  );

  app.get(
    '/v1/components/:id/history',
    { schema: { params: IdParam, response: { 200: ComponentChange.array() } } },
    async (request) => {
      const user = currentUser(request);
      const [row] = await db
        .select({ orderId: componentChanges.orderId })
        .from(componentChanges)
        .where(eq(componentChanges.componentId, request.params.id))
        .limit(1);
      const [live] = row
        ? [row]
        : await db
            .select({ orderId: orderComponents.orderId })
            .from(orderComponents)
            .where(eq(orderComponents.id, request.params.id));
      if (!live) throw notFound('Component');
      const ctx = await visibleCtx(db, user, live.orderId);
      if (!canSeeComponents(user, ctx)) throw notFound('Component');
      const changes = await db
        .select({
          id: componentChanges.id,
          revisionRoundId: componentChanges.revisionRoundId,
          field: componentChanges.field,
          oldValue: componentChanges.oldValue,
          newValue: componentChanges.newValue,
          comment: componentChanges.comment,
          actorName: employees.name,
          at: componentChanges.createdAt,
        })
        .from(componentChanges)
        .innerJoin(employees, eq(employees.id, componentChanges.actorId))
        .where(eq(componentChanges.componentId, request.params.id))
        .orderBy(desc(componentChanges.createdAt));
      if (!changes.some((c) => c.revisionRoundId))
        return changes.map((c) => ({ ...c, at: c.at.toISOString() }));
      const qa = ctx.tasks.find((t) => t.stepKey === ctx.template.componentReview);
      const [privacy, rounds] = await Promise.all([
        privacyFor(db, user, ctx),
        qa
          ? db
              .select({ id: channelRounds.id, audienceId: channelRounds.verdictAudienceId })
              .from(channelRounds)
              .where(eq(channelRounds.taskId, qa.id))
              .orderBy(asc(channelRounds.round))
          : [],
      ]);
      const visible = new Set(
        rounds.filter((_, i) => i > 0 && privacy.sees(rounds[i - 1]!.audienceId)).map((r) => r.id),
      );
      return changes
        .filter((c) => !c.revisionRoundId || visible.has(c.revisionRoundId))
        .map((c) => ({ ...c, at: c.at.toISOString() }));
    },
  );

  // ---- Dashboard ----------------------------------------------------------------

  app.get(
    '/v1/work',
    { schema: { querystring: WorkQuery, response: { 200: WorkResponse } } },
    async (request) => myWork(db, currentUser(request), request.query),
  );

  // People a private message on this order can be shared with (D31)
  app.get(
    '/v1/orders/:id/share-candidates',
    {
      schema: {
        params: IdParam,
        querystring: z.object({ q: z.string().trim().max(100).default('') }),
        response: { 200: ShareCandidate.array() },
      },
    },
    async (request) => {
      const ctx = await visibleCtx(db, currentUser(request), request.params.id);
      const q = request.query.q;
      return db
        .select({ id: employees.id, name: employees.name })
        .from(employees)
        .where(
          and(
            shareableCondition(ctx),
            q ? sql`lower(${employees.name}) like ${containsPattern(q)}` : undefined,
          ),
        )
        .orderBy(asc(sql`lower(${employees.name})`))
        .limit(20);
    },
  );

  app.post(
    '/v1/work/reminders/:id/dismiss',
    { schema: { params: IdParam } },
    async (request, reply) => {
      if (!(await dismissReminder(db, currentUser(request), request.params.id)))
        throw notFound('Reminder');
      return reply.code(204).send();
    },
  );

  // A notice on My Work, marked read (D29)
  app.post('/v1/notices/:id/read', { schema: { params: IdParam } }, async (request, reply) => {
    if (!(await markNoticeRead(db, currentUser(request), request.params.id))) {
      throw notFound('Notice');
    }
    return reply.code(204).send();
  });

  // Materials attaches a component's purchase order (D29)
  app.post(
    '/v1/components/:id/po',
    {
      config: perUserLimit(limits.userActionsPerMinute),
      schema: { params: IdParam, body: z.object({ uploadId: z.uuid() }) },
    },
    async (request, reply) => {
      const user = currentUser(request);
      await uploadComponentPo(db, storage, user, request.params.id, request.body.uploadId);
      request.log.info({ componentId: request.params.id, actorId: user.id }, 'component PO');
      return reply.code(204).send();
    },
  );
};
