import {
  BuyerOption,
  IdParam,
  PeopleSearchQuery,
  PersonOption,
  SlotAssignment,
} from '@docflow/shared';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withCapability } from '../auth/sessions.js';
import { buyers, employeeCapabilities, employees, orders } from '../db/schema.js';
import { buyerVisibleTo } from '../domain/buyer-access.js';
import { visibleTo } from '../domain/order-access.js';
import { notFound } from '../errors.js';
import { currentUser, requireCapability, requireUser } from '../plugins/auth.js';
import { slotsFor } from './buyers.js';
import type { RouteDeps } from './deps.js';
import { prefixPattern } from './query-helpers.js';

/** Pickers: people who can fill a named slot, and the active buyers. */
export const lookupRoutes: FastifyPluginAsyncZod<RouteDeps> = async (app, { db }) => {
  app.get(
    '/v1/lookups/people',
    {
      onRequest: requireCapability('ADMIN', 'MARKETING'),
      schema: { querystring: PeopleSearchQuery, response: { 200: PersonOption.array() } },
    },
    async ({ query }) =>
      db
        .select({ id: employees.id, name: employees.name, email: employees.email })
        .from(employees)

        .where(
          and(
            eq(employees.isActive, true),
            sql`exists (select 1 from ${employeeCapabilities}
              where ${employeeCapabilities.employeeId} = ${employees.id} and ${withCapability(query.capability)})`,
            query.q ? sql`lower(${employees.name}) like ${prefixPattern(query.q)}` : undefined,
          ),
        )
        .orderBy(asc(sql`lower(${employees.name})`))
        .limit(20),
  );

  // The buyer's default chain, to start a new order from (Marketing, Q61, D27)
  app.get(
    '/v1/lookups/buyers/:id/slots',
    {
      onRequest: requireCapability('ADMIN', 'MARKETING'),
      schema: { params: IdParam, response: { 200: SlotAssignment.array() } },
    },
    async (request) => {
      const { params } = request;
      const [exists] = await db
        .select({ id: buyers.id })
        .from(buyers)
        .where(and(eq(buyers.id, params.id), buyerVisibleTo(currentUser(request))));
      if (!exists) throw notFound('Buyer');
      return (await slotsFor(db, [params.id])).get(params.id)!;
    },
  );

  app.get(
    '/v1/lookups/buyers',
    {
      onRequest: requireUser,
      schema: {
        querystring: z.object({
          q: z.string().trim().max(100).default(''),
          /** Only the buyers this person can start an order for (D52) */
          forOrder: z.literal('yes').optional(),
        }),
        response: { 200: BuyerOption.array() },
      },
    },
    async (request) => {
      const { query } = request;
      const user = currentUser(request);
      const seesOrders = visibleTo(user);
      // Names only of buyers whose orders this person sees, or for Marketing whose chain (D54)
      const known =
        seesOrders &&
        or(
          sql`exists (select 1 from ${orders} where ${orders.buyerId} = ${buyers.id} and ${seesOrders})`,
          user.capabilities.includes('MARKETING') ? buyerVisibleTo(user) : undefined,
        );
      const pattern = query.q ? prefixPattern(query.q) : undefined;
      return db
        .select({ id: buyers.id, name: buyers.name, code: buyers.code, country: buyers.country })
        .from(buyers)
        .where(
          and(
            eq(buyers.isActive, true),
            query.forOrder ? buyerVisibleTo(user) : known,
            pattern
              ? or(
                  sql`lower(${buyers.name}) like ${pattern}`,
                  sql`lower(${buyers.code}) like ${pattern}`,
                )
              : undefined,
          ),
        )
        .orderBy(asc(sql`lower(${buyers.name})`))
        .limit(20);
    },
  );
};
