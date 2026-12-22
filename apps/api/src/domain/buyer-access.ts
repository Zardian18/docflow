import { sql, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.js';
import { buyerSlotPeople } from '../db/schema.js';

// Named explicitly: in a single-table select the ORM writes a bare "id", which inside a
// subquery would resolve to the subquery's own table
const BUYER_ID = sql.raw('"buyers"."id"');

/**
 * The buyers a Marketing person works with (D52): those whose default chain they are in, and
 * those with no Marketing person named yet, so a buyer never disappears from everyone. Admin
 * sees all. Use on a query that selects from `buyers`.
 */
export function buyerVisibleTo(user: Pick<AuthUser, 'id' | 'capabilities'>): SQL | undefined {
  if (user.capabilities.includes('ADMIN')) return undefined;
  return sql`(exists (select 1 from ${buyerSlotPeople} p where p.buyer_id = ${BUYER_ID} and p.employee_id = ${user.id})
    or not exists (select 1 from ${buyerSlotPeople} p where p.buyer_id = ${BUYER_ID} and p.slot = 'MARKETING'))`;
}
