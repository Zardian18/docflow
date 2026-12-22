import {
  ARTWORK_WAIT_LABEL,
  findTemplate,
  slotLabel,
  stepOf,
  TEAM_LABEL,
  type Slot,
  type Tag,
  type Team,
  type WorkItem,
  type WorkQuery,
  type WorkResponse,
} from '@docflow/shared';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AuthUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import {
  artworkRequests,
  reminderDismissals,
  buyers,
  documents,
  employees,
  notices,
  orders,
  privateAttachments,
  marketingUpdateFiles,
  orderEvents,
} from '../db/schema.js';
import { sinceClock } from './clock.js';
import { artworkProgress } from './artwork-progress.js';
import { phase3Trackers } from './phase3-tracker.js';
import { canSeeOrder, hasApproverRole } from './access.js';
import { actionsOfKind, loadCtxs, taskAccess, type OrderCtx } from './engine.js';
import { privacyForMany, reviewDocsFor } from './views.js';

type Query = z.output<typeof WorkQuery>;

interface Row extends Record<string, unknown> {
  /** A Phase 1 artwork request with Design, not a workflow task (D53) */
  request?: boolean;
  run: number;
  overdue: boolean;
  dismissed: boolean;
  interval_id: string;
  task_id: string;
  order_id: string;
  number: number;
  ref: string;
  buyer_id: string;
  buyer_name: string;
  step_key: string;
  phase: number;
  product_name: string | null;
  tag: Tag | null;
  holder_team: Team | null;
  holder_slot: Slot | null;
  side: string | null;
  template_key: string;
  template_version: number;
  waiting_since: Date;
  held_seconds: number;
  held_since: Date;
  production_started_at: Date | null;
  chain_started_at: Date | null;
}

function assignmentQuery(user: AuthUser, includeCover = false) {
  const cutoff = new Date(Date.now() - 120 * 60 * 60 * 1000).toISOString();
  const teams = user.teams.length
    ? sql`t.holder_team::text in (${sql.join(
        user.teams.map((t) => sql`${t}`),
        sql`, `,
      )})`
    : sql`false`;
  return sql`
    select hi.started_at < ${cutoff}::timestamptz as overdue,
           exists(select 1 from reminder_dismissals d where d.interval_id=hi.id and d.employee_id=${user.id}) as dismissed,
           hi.id as interval_id, t.id as task_id, t.order_id, o.number, o.ref, b.id as buyer_id, b.name as buyer_name,
           t.step_key, t.phase, t.run,
           p.name as product_name, t.tag, t.holder_team, t.holder_slot, t.side,
           o.template_key, o.template_version, hi.started_at as waiting_since,
           h.held_seconds, h.held_since, o.production_started_at, o.chain_started_at
      from tasks t
      join orders o on o.id = t.order_id
      join buyers b on b.id = o.buyer_id
      left join order_products p on p.id = t.product_id
      join holder_intervals hi on hi.task_id = t.id and hi.ended_at is null
      cross join lateral (
        select coalesce(sum(extract(epoch from coalesce(x.ended_at, now()) - x.started_at)), 0)::float8 as held_seconds,
               min(x.started_at) as held_since
          from holder_intervals x
         where x.task_id = t.id
           and x.holder_team is not distinct from t.holder_team
           and x.holder_slot is not distinct from t.holder_slot
      ) h
     where t.status = 'OPEN'
       and o.status in ('ACTIVE', 'NO_ACTION_NEEDED')
       and (${includeCover} or ${teams} or (t.holder_slot is not null and exists (
             select 1 from order_slot_people s
              where s.order_id = t.order_id and s.slot = t.holder_slot and s.employee_id = ${user.id})))
       -- An approver who has voted on this stage is done with it, even if others haven't
       and not exists (
             select 1 from approval_votes v
              where v.task_id = t.id and v.run = t.run and v.stage = t.side and v.employee_id = ${user.id})`;
}

function reminderVisible(user: AuthUser, ctx: OrderCtx | undefined, r: Row) {
  const task = ctx?.tasks.find((t) => t.id === r.task_id);
  return ctx && task && canSeeOrder(user, ctx) && taskAccess(user, ctx, task) === 'assigned';
}

function taskTitle(r: Row) {
  const step = stepOf(findTemplate(r.template_key, r.template_version), r.step_key);
  return step.kind === 'APPROVAL_CHAIN'
    ? `${step.title} · ${step.stages.find((s) => s.key === r.side)?.title ?? ''}`
    : step.title;
}

/**
 * Phase 1 artwork requests waiting for Design (D53), as rows beside their other work. The
 * buyer is named only to someone who may open the order; Design can't until Phase 2.
 */
async function artworkRows(db: Db, user: AuthUser): Promise<Array<Row & { cover: boolean }>> {
  const mine = user.teams.includes('DESIGN');
  if (!mine && !hasApproverRole(user)) return [];
  const open = await db
    .select({ request: artworkRequests, order: orders, buyer: buyers })
    .from(artworkRequests)
    .innerJoin(orders, eq(orders.id, artworkRequests.orderId))
    .innerJoin(buyers, eq(buyers.id, orders.buyerId))
    .where(and(eq(artworkRequests.state, 'DESIGN'), eq(orders.status, 'ACTIVE')));
  const ids = [...new Set(open.map((r) => r.order.id))];
  const [progress, ctxs] = await Promise.all([artworkProgress(db, ids), loadCtxs(db, ids)]);
  return open.flatMap(({ request, order, buyer }) => {
    const p = progress.get(order.id)?.requests.get(request.id);
    const cycle = findTemplate(order.templateKey, order.templateVersion).artworkPreparation;
    if (!p || !cycle) return [];
    const named = canSeeOrder(user, ctxs.get(order.id)!);
    const now = Date.now();
    const ms = p.design.reduce(
      (sum, i) => sum + (i.endedAt?.getTime() ?? now) - i.startedAt.getTime(),
      0,
    );
    return [
      {
        request: true,
        cover: !mine,
        overdue: false,
        dismissed: false,
        interval_id: p.handedOver,
        task_id: request.id,
        order_id: order.id,
        number: order.number,
        ref: order.ref,
        buyer_id: named ? buyer.id : '',
        buyer_name: named ? buyer.name : '',
        step_key: cycle.parent,
        phase: 1,
        run: 1,
        product_name: request.productName,
        tag: null,
        holder_team: cycle.design,
        holder_slot: null,
        side: null,
        template_key: order.templateKey,
        template_version: order.templateVersion,
        waiting_since: p.since,
        held_seconds: ms / 1000,
        held_since: p.design[0]?.startedAt ?? p.since,
        production_started_at: null,
        chain_started_at: null,
      },
    ];
  });
}

/** What waits for this person across their teams and named slots. */
export async function myWork(db: Db, user: AuthUser, query: Query): Promise<WorkResponse> {
  // Keep private messages in the inbox even after opening them.
  const canCover = hasApproverRole(user);
  const [{ rows: candidates }, shared] = await Promise.all([
    db.execute<Row>(assignmentQuery(user, canCover)),
    db
      .select({
        marketingFile: {
          id: marketingUpdateFiles.eventId,
          fileName: marketingUpdateFiles.fileName,
        },
        attachment: { id: privateAttachments.audienceId, fileName: privateAttachments.fileName },
        id: notices.id,
        kind: notices.kind,
        unread: sql<boolean>`${notices.readAt} is null`,
        orderId: notices.orderId,
        orderRef: orders.ref,
        buyerName: buyers.name,
        taskId: notices.taskId,
        audienceId: notices.audienceId,
        title: notices.title,
        actorName: employees.name,
        comment: notices.comment,
        at: notices.createdAt,
      })
      .from(notices)
      .leftJoin(
        orderEvents,
        and(
          eq(orderEvents.orderId, notices.orderId),
          eq(orderEvents.audienceId, notices.audienceId),
          eq(orderEvents.type, 'MARKETING_UPDATE'),
        ),
      )
      .leftJoin(marketingUpdateFiles, eq(marketingUpdateFiles.eventId, orderEvents.id))
      .leftJoin(
        privateAttachments,
        and(
          eq(notices.kind, 'PRIVATE_MESSAGE'),
          eq(notices.audienceId, privateAttachments.audienceId),
        ),
      )
      .innerJoin(orders, eq(orders.id, notices.orderId))
      .innerJoin(buyers, eq(buyers.id, orders.buyerId))
      .leftJoin(employees, eq(employees.id, notices.actorId))
      .where(
        and(
          eq(notices.employeeId, user.id),
          or(eq(notices.kind, 'PRIVATE_MESSAGE'), isNull(notices.readAt)),
        ),
      )
      .orderBy(desc(notices.createdAt), desc(notices.id)),
  ]);

  const ctxOf = await loadCtxs(db, [
    ...new Set([...candidates.map((r) => r.order_id), ...shared.map((n) => n.orderId)]),
  ]);
  const tasksForMe = candidates.flatMap((r) => {
    const ctx = ctxOf.get(r.order_id);
    const task = ctx?.tasks.find((t) => t.id === r.task_id);
    if (
      !ctx ||
      !task ||
      !canSeeOrder(user, ctx) ||
      task.run !== r.run ||
      task.side !== r.side ||
      task.holderTeam !== r.holder_team ||
      task.holderSlot !== r.holder_slot
    )
      return [];
    const mode = taskAccess(user, ctx, task);
    return mode ? [{ ...r, cover: mode === 'cover' }] : [];
  });
  const all = [...tasksForMe, ...(await artworkRows(db, user))];
  const keep = (r: Row & { cover: boolean }) => {
    if ((query.tab === 'COVER') !== r.cover) return false;
    if (query.tab === 'NAMED' && !r.holder_slot) return false;
    if (query.tab && query.tab !== 'NAMED' && query.tab !== 'COVER' && r.holder_team !== query.tab)
      return false;
    if (query.buyerId && r.buyer_id !== query.buyerId) return false;
    if (query.stepKey && r.step_key !== query.stepKey) return false;
    if (query.tag && r.tag !== query.tag) return false;
    const since = new Date(r.waiting_since);
    if (query.since && since < new Date(query.since)) return false;
    if (query.until && since > new Date(query.until)) return false;
    if (query.q) {
      const needle = query.q.toLowerCase();
      if (!r.buyer_name.toLowerCase().includes(needle) && !r.ref.toLowerCase().includes(needle))
        return false;
    }
    return true;
  };

  const value = (r: Row): number | string => {
    switch (query.sort) {
      case 'waiting':
        return new Date(r.waiting_since).getTime();
      case 'held':
        return -Number(r.held_seconds);
      case 'order':
        return r.number;
      case 'buyer':
        return r.buyer_name.toLowerCase();
      case 'trackerA':
        return r.production_started_at ? new Date(r.production_started_at).getTime() : Infinity;
      case 'trackerB':
        return r.chain_started_at ? new Date(r.chain_started_at).getTime() : Infinity;
    }
  };
  const dir = query.dir === 'asc' ? 1 : -1;
  const shown = all.filter(keep);

  // The latest document each step is about, so it opens straight from the dashboard (D27)
  const orderIds = [...new Set(shown.filter((r) => !r.request).map((r) => r.order_id))];
  const pending = all.filter((r) => !r.cover && r.overdue && !r.dismissed);
  const dashboardOrderIds = [
    ...new Set([...orderIds, ...pending.map((r) => r.order_id), ...shared.map((n) => n.orderId)]),
  ];
  const [docs, trackers, progress] = await Promise.all([
    orderIds.length
      ? db.select().from(documents).where(inArray(documents.orderId, orderIds))
      : Promise.resolve([]),
    phase3Trackers(db, dashboardOrderIds),
    artworkProgress(db, orderIds),
  ]);
  const privacies = await privacyForMany(
    db,
    user,
    dashboardOrderIds.flatMap((id) => {
      const ctx = ctxOf.get(id);
      return ctx ? [ctx] : [];
    }),
  );
  // Only documents this person may open: by kind, phase and private audience (D29)
  const docsOf = new Map<string, typeof docs>();
  for (const d of docs) {
    if (privacies.get(d.orderId)!.seesDoc(d))
      docsOf.set(d.orderId, [...(docsOf.get(d.orderId) ?? []), d]);
  }

  const items = shown
    .sort((a, b) => {
      const x = value(a);
      const y = value(b);
      return (x < y ? -1 : x > y ? 1 : 0) * dir || a.task_id.localeCompare(b.task_id);
    })
    .map((r): WorkItem => {
      const template = findTemplate(r.template_key, r.template_version);
      const step = stepOf(template, r.step_key);
      const asTeam = r.holder_team;
      const asSlot = r.holder_slot;
      return {
        taskId: r.task_id,
        phase3Tracker: r.request ? null : (trackers.get(r.order_id) ?? null),
        orderId: r.order_id,
        orderRef: r.ref,
        buyerName: r.buyer_name,
        stepKey: r.step_key,
        title: r.request ? ARTWORK_WAIT_LABEL.DESIGN.title : taskTitle(r),
        phase: r.phase,
        productName: r.product_name,
        tag: r.tag,
        cover: r.cover,
        as: {
          team: asTeam,
          slot: asSlot,
          label: asTeam ? TEAM_LABEL[asTeam] : asSlot ? slotLabel(template, asSlot) : '',
        },
        waitingSince: new Date(r.waiting_since).toISOString(),
        held: {
          days: Math.ceil(Number(r.held_seconds) / 86_400),
          since: new Date(r.held_since).toISOString(),
        },
        artwork:
          r.step_key === template.artworkPreparation?.parent &&
          r.holder_slot === template.artworkPreparation.creator
            ? (progress.get(r.order_id)?.waits ?? [])
            : [],
        trackerA: sinceClock(r.production_started_at ? new Date(r.production_started_at) : null),
        trackerB: sinceClock(r.chain_started_at ? new Date(r.chain_started_at) : null),
        actions: r.request ? ['SUBMIT'] : actionsOfKind(step.kind, r.side),
        documents: r.request
          ? []
          : reviewDocsFor(
              user,
              ctxOf.get(r.order_id)!,
              { id: r.task_id, stepKey: r.step_key },
              docsOf.get(r.order_id) ?? [],
            ),
      };
    });

  const tabCounts = new Map<string, number>();
  for (const r of all) {
    const tab = r.cover ? 'COVER' : (r.holder_team ?? 'NAMED');
    tabCounts.set(tab, (tabCounts.get(tab) ?? 0) + 1);
  }
  const tabs = [
    ...user.teams.map((t) => ({ tab: t, label: TEAM_LABEL[t], count: tabCounts.get(t) ?? 0 })),
    ...(tabCounts.has('NAMED') || user.capabilities.some((c) => c !== 'ADMIN')
      ? [{ tab: 'NAMED', label: 'Named on orders', count: tabCounts.get('NAMED') ?? 0 }]
      : []),
    ...(canCover
      ? [{ tab: 'COVER', label: 'Optional cover', count: tabCounts.get('COVER') ?? 0 }]
      : []),
  ];
  const uniq = <T extends { id: string; name: string }>(list: T[]) =>
    [...new Map(list.map((x) => [x.id, x])).values()].sort((a, b) => a.name.localeCompare(b.name));
  // A notice shows only while its order and message are still open to this person (F7)
  const stillShared = (n: (typeof shared)[number]) => {
    const ctx = ctxOf.get(n.orderId);
    return (
      !!ctx && canSeeOrder(user, ctx) && privacies.get(n.orderId)!.seesPart(n.taskId, n.audienceId)
    );
  };
  return {
    viewerId: user.id,
    reminders: pending
      .filter((r) => reminderVisible(user, ctxOf.get(r.order_id), r))
      .sort(
        (a, b) =>
          new Date(a.waiting_since).getTime() - new Date(b.waiting_since).getTime() ||
          a.interval_id.localeCompare(b.interval_id),
      )
      .map((r) => ({
        id: r.interval_id,
        taskId: r.task_id,
        orderId: r.order_id,
        orderRef: r.ref,
        title: taskTitle(r),
        productName: r.product_name,
        waitingSince: new Date(r.waiting_since).toISOString(),
      })),
    assignmentIds: all.filter((r) => !r.cover).map((r) => r.interval_id),
    items,
    tabs,
    buyers: uniq(
      all
        .filter((r) => (query.tab === 'COVER') === r.cover && r.buyer_id)
        .map((r) => ({ id: r.buyer_id, name: r.buyer_name })),
    ),
    notices: shared.filter(stillShared).map(({ audienceId: _audience, marketingFile, ...n }) => ({
      ...n,
      attachment: marketingFile ?? n.attachment,
      at: n.at.toISOString(),
      phase3Tracker: trackers.get(n.orderId) ?? null,
    })),
  };
}

/** Serialize with workflow handovers, then recheck the very same open interval. */
export async function dismissReminder(db: Db, user: AuthUser, id: string) {
  return db.transaction(async (tx) => {
    const {
      rows: [order],
    } = await tx.execute<{ id: string }>(sql`select o.id from orders o
      join tasks t on t.order_id=o.id join holder_intervals hi on hi.task_id=t.id
      where hi.id=${id} and hi.ended_at is null for update of o`);
    if (!order) return false;
    const {
      rows: [r],
    } = await tx.execute<Row>(sql`${assignmentQuery(user)} and hi.id=${id}`);
    if (!r?.overdue) return false;
    const ctx = (await loadCtxs(tx, [order.id])).get(order.id);
    if (!reminderVisible(user, ctx, r)) return false;
    await tx
      .insert(reminderDismissals)
      .values({ employeeId: user.id, intervalId: id })
      .onConflictDoNothing();
    return true;
  });
}

/** Marks one of this person's notices read; someone else's is a 404 (D29) */
export async function markNoticeRead(db: Db, user: AuthUser, noticeId: string) {
  const [row] = await db
    .update(notices)
    .set({ readAt: new Date() })
    .where(and(eq(notices.id, noticeId), eq(notices.employeeId, user.id)))
    .returning({ id: notices.id });
  return Boolean(row);
}
