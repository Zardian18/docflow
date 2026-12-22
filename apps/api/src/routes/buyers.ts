import {
  Buyer,
  BuyerUpsert,
  IdParam,
  ListQuery,
  paginated,
  SLOT_INFO,
  SLOTS,
  CURRENT_TEMPLATE,
  type Gate,
  type Slot,
  type SlotAssignment,
} from '@docflow/shared';
import { and, asc, count, eq, inArray, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { DbOrTx } from '../db/client.js';
import { buyers, buyerSlotGates, buyerSlotPeople, employees } from '../db/schema.js';
import type { AuthUser } from '../auth/sessions.js';
import { buyerVisibleTo } from '../domain/buyer-access.js';
import { deleteBuyer } from '../domain/deletion.js';
import { checkSlots } from '../engine/engine.js';
import { conflict, forbidden, isUniqueViolation, notFound } from '../errors.js';
import { currentUser, requireCapability } from '../plugins/auth.js';
import type { RouteDeps } from './deps.js';
import { containsPattern, pageOffset, statusCondition } from './query-helpers.js';

const columns = {
  id: buyers.id,
  name: buyers.name,
  code: buyers.code,
  country: buyers.country,
  address: buyers.address,
  contact: buyers.contact,
  isActive: buyers.isActive,
};

/** Named people and gates for a set of buyers, every slot listed (empty when not set) */
export async function slotsFor(db: DbOrTx, buyerIds: string[]) {
  const result = new Map<string, SlotAssignment[]>();
  if (buyerIds.length === 0) return result;
  const [people, gates] = await Promise.all([
    db
      .select({
        buyerId: buyerSlotPeople.buyerId,
        slot: buyerSlotPeople.slot,
        id: employees.id,
        name: employees.name,
        email: employees.email,
      })
      .from(buyerSlotPeople)
      .innerJoin(employees, eq(employees.id, buyerSlotPeople.employeeId))
      .where(inArray(buyerSlotPeople.buyerId, buyerIds))
      .orderBy(asc(buyerSlotPeople.ordinal)),
    db.select().from(buyerSlotGates).where(inArray(buyerSlotGates.buyerId, buyerIds)),
  ]);
  for (const id of buyerIds) {
    result.set(
      id,
      SLOTS.filter((s) => !CURRENT_TEMPLATE.retiredSlots?.includes(s)).map((slot) => ({
        slot,
        people: people
          .filter((p) => p.buyerId === id && p.slot === slot)
          .map(({ id: pid, name, email }) => ({ id: pid, name, email })),
        gate: SLOT_INFO[slot].hasGate
          ? (gates.find((g) => g.buyerId === id && g.slot === slot)?.gate ?? 'ALL')
          : null,
      })),
    );
  }
  return result;
}

/** One buyer, or 404; with `user`, also 404 for a buyer that isn't theirs (D52) */
async function getBuyer(db: DbOrTx, id: string, user?: AuthUser) {
  const [row] = await db
    .select(columns)
    .from(buyers)
    .where(and(eq(buyers.id, id), user ? buyerVisibleTo(user) : undefined));
  if (!row) throw notFound('Buyer');
  return { ...row, slots: (await slotsFor(db, [id])).get(id)! };
}

async function translateUniqueErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err, 'buyers_name_lower_unique')) {
      throw conflict('NAME_TAKEN', 'A buyer with this name already exists');
    }
    if (isUniqueViolation(err, 'buyers_code_unique')) {
      throw conflict('CODE_TAKEN', 'Another buyer already uses this code');
    }
    throw err;
  }
}

/**
 * Buyer Master (Q3). The buyer is the company the order is for, and holds its default chain
 * (D27). Admin sees and edits every buyer. Marketing adds buyers, and sees and edits those
 * whose chain they are in, the chain included (D52).
 */
export const buyerRoutes: FastifyPluginAsyncZod<RouteDeps> = async (app, { db }) => {
  app.addHook('onRequest', requireCapability('ADMIN', 'MARKETING'));

  app.get(
    '/',
    { schema: { querystring: ListQuery, response: { 200: paginated(Buyer) } } },
    async (request) => {
      const { query } = request;
      const pattern = query.q ? containsPattern(query.q) : undefined;
      const where = and(
        pattern
          ? or(
              sql`lower(${buyers.name}) like ${pattern}`,
              sql`lower(${buyers.code}) like ${pattern}`,
              sql`lower(${buyers.country}) like ${pattern}`,
            )
          : undefined,
        statusCondition(buyers.isActive, query.status),
        buyerVisibleTo(currentUser(request)),
      );
      const [rows, [totals]] = await Promise.all([
        db
          .select(columns)
          .from(buyers)
          .where(where)
          .orderBy(asc(sql`lower(${buyers.name})`))
          .limit(query.pageSize)
          .offset(pageOffset(query)),
        db.select({ total: count() }).from(buyers).where(where),
      ]);
      const slots = await slotsFor(
        db,
        rows.map((r) => r.id),
      );
      return {
        items: rows.map((r) => ({ ...r, slots: slots.get(r.id)! })),
        total: totals?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    },
  );

  app.get('/:id', { schema: { params: IdParam, response: { 200: Buyer } } }, async (request) =>
    getBuyer(db, request.params.id, currentUser(request)),
  );

  /**
   * Saving a buyer's named people checks them like an order would, but allows gaps: the
   * people can be chosen later, or by Marketing on the order. Orders already created keep
   * their own copy (D24).
   */
  async function save(id: string | null, body: z.output<typeof BuyerUpsert>) {
    const { slots: slotInput, ...details } = body;
    return translateUniqueErrors(() =>
      db.transaction(async (tx) => {
        let buyerId = id;
        if (buyerId) {
          await tx
            .update(buyers)
            .set({ ...details, updatedAt: new Date() })
            .where(eq(buyers.id, buyerId));
        } else {
          const [created] = await tx.insert(buyers).values(details).returning({ id: buyers.id });
          buyerId = created!.id;
        }
        if (slotInput) {
          const slots = new Map<Slot, string[]>(slotInput.map((s) => [s.slot, s.employeeIds]));
          await checkSlots(tx, slots, false);
          await tx.delete(buyerSlotPeople).where(eq(buyerSlotPeople.buyerId, buyerId));
          await tx.delete(buyerSlotGates).where(eq(buyerSlotGates.buyerId, buyerId));
          const people = slotInput.flatMap((s) =>
            s.employeeIds.map((employeeId, ordinal) => ({
              buyerId: buyerId!,
              slot: s.slot,
              employeeId,
              ordinal,
            })),
          );
          if (people.length > 0) await tx.insert(buyerSlotPeople).values(people);
          const gates = slotInput
            .filter((s) => SLOT_INFO[s.slot].hasGate && s.gate)
            .map((s) => ({ buyerId: buyerId!, slot: s.slot, gate: s.gate as Gate }));
          if (gates.length > 0) await tx.insert(buyerSlotGates).values(gates);
        }
        return buyerId;
      }),
    );
  }

  /** A buyer Marketing adds is theirs, unless they name a colleague as its Marketing person */
  const withCreator = (user: AuthUser, body: z.output<typeof BuyerUpsert>) => {
    const named = body.slots?.find((s) => s.slot === 'MARKETING')?.employeeIds.length;
    if (named || user.capabilities.includes('ADMIN')) return body;
    const others = (body.slots ?? []).filter((s) => s.slot !== 'MARKETING');
    const own = { slot: 'MARKETING' as const, employeeIds: [user.id], gate: null };
    return { ...body, slots: [own, ...others] };
  };

  app.post(
    '/',
    { schema: { body: BuyerUpsert, response: { 201: Buyer } } },
    async (request, reply) => {
      const user = currentUser(request);
      const id = await save(null, withCreator(user, request.body));
      request.log.info({ buyerId: id, actorId: user.id }, 'buyer created');
      return reply.code(201).send(await getBuyer(db, id));
    },
  );

  app.put(
    '/:id',
    { schema: { params: IdParam, body: BuyerUpsert, response: { 200: Buyer } } },
    async (request) => {
      const user = currentUser(request);
      await getBuyer(db, request.params.id, user);
      await save(request.params.id, request.body);
      request.log.info({ buyerId: request.params.id, actorId: user.id }, 'buyer updated');
      return getBuyer(db, request.params.id);
    },
  );

  // Only for buyers with no orders (D21); Marketing may create and edit buyers, only Admin
  // deletes them, since that also removes the default chain (D33)
  app.delete('/:id', { schema: { params: IdParam } }, async (request, reply) => {
    if (!currentUser(request).capabilities.includes('ADMIN')) throw forbidden();
    await deleteBuyer(db, request.params.id);
    return reply.code(204).send();
  });
};
