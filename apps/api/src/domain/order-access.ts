import { CURRENT_TEMPLATE, type Team } from '@docflow/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.js';
import { orders, orderSlotPeople, tasks } from '../db/schema.js';

/**
 * Orders this person may list (§4.8): Admin all; named people theirs; team members once the
 * order reaches the phase their team joins in. Uses the current template's phases.
 */
export function visibleTo(user: AuthUser): SQL | undefined {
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
