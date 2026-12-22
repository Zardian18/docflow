import { CURRENT_TEMPLATE, type OrderDetail, type Slot } from '@docflow/shared';
import { sql } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { createSession, type AuthUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import type { Env } from '../env.js';
import { renameOrder } from '../engine/engine.js';
import { SESSION_COOKIE } from '../plugins/auth.js';
import type { StorageService } from '../storage/storage.js';
import { demoDriver, demoEmail, loadUser, PEOPLE } from './seed.js';

// Stable keys: never recycle a key for another case. The immutable creation event survives a UI rename.
export const CASES = [
  ['01-ART-CLARIFY', 'Sara: answer Design’s question; a second product remains with Design.'],
  ['02-ART-REVIEW', 'Lina: review the replacement carton and leaflet after a Regulation return.'],
  ['03-ART-CREATOR', 'Sara: accept or return the revised set after an earlier Creator return.'],
  ['04-CBM-RETURN', 'Sara: revise the CBM rejected by Marketing, no artwork requested.'],
  ['05-PI-ALL', 'Arjun: cast the outstanding PI Approver 1 ALL vote after Priya.'],
  [
    '06-PI-ANY',
    'Vikram or Meera: one PI Approver 2 vote suffices after a rejected PI was revised.',
  ],
  ['07-ADVANCE', 'Pooja: record the advance and start the production clock.'],
  ['08-PARALLEL', 'Lina: confirm the revised annexure; two products have independent open work.'],
  ['09-LAST-DELIVERY', 'Kabir: record the final component delivery to unlock QA.'],
  ['10-QA-RETURN', 'Neha: fix the returned whole-order component revision and resubmit.'],
  ['11-HANDOVER', 'Farhan: enter released batch weights and COAs for both products.'],
  ['12-INVOICE-RETURN', 'Imran: replace the invoice after Marketing requested a correction.'],
  [
    '13-PAY-RESTART',
    'Pooja: record corrected payment after an approval rejection; deadline running.',
  ],
  ['14-SAILING', 'Imran: record sailing; compare the invoice-to-sailing tracker before and after.'],
  [
    '15-SHIPPING-RETURN',
    'Imran: replace the returned named shipping PDF set while tracking remains open.',
  ],
  [
    '16-SHIPPING-REVIEW',
    'Rohan: review the replacement named set; Logistics can log another checkpoint.',
  ],
  [
    '17-PACK-ART-RETURN',
    'Lina: return the revised Phase 1 artwork again; use case 02 to test approval from the same starting state.',
  ],
  ['18-QA-DESIGN', 'Ananya: correct the second whole-order QA revision, now routed to Design.'],
  ['19-CONTAINER-RETURN', 'Imran: revise the container sizing sent back by Marketing.'],
  [
    '20-DELIVERY',
    'Tara: record a shipment checkpoint or close delivery after the approved set was sent.',
  ],
  [
    '21-PACKAGING-RETURN',
    'Ananya: replace the returned Phase 2 packaging artwork for the tablet product.',
  ],
] as const;
const prefix = 'TEST-V9-';
const marker = (key: string) => `Editable workflow test | ${prefix}${key}`;
type Driver = ReturnType<typeof demoDriver>;
type O = Awaited<ReturnType<Driver['order']>>;

async function populate(
  key: string,
  d: Driver,
  o: O,
  db: Db,
  users: Record<string, AuthUser>,
  env: Env,
  storage: StorageService,
) {
  const step = (who: string, k: string, body: Parameters<O['step']>[3]) => o.step(0, who, k, body);
  const pdf = d.file;
  if (['01-ART-CLARIFY', '02-ART-REVIEW', '03-ART-CREATOR', '17-PACK-ART-RETURN'].includes(key)) {
    // Exercise the same authenticated HTTP handlers as the UI; no public listener or password changes.
    const app = await buildApp({ db, env, storage });
    try {
      const tokens = new Map<string, string>();
      async function request(who: string, url: string, body?: object) {
        if (!tokens.has(who))
          tokens.set(who, (await createSession(db, users[who]!.id, 0.05, {})).token);
        const res = await app.inject({
          method: body ? 'POST' : 'GET',
          url,
          headers: { origin: env.WEB_ORIGIN, cookie: `${SESSION_COOKIE}=${tokens.get(who)!}` },
          ...(body ? { payload: body } : {}),
        });
        if (res.statusCode >= 300)
          throw new Error(`Artwork ${who}: ${res.statusCode} ${res.json().message}`);
        return res;
      }
      const base = `/v1/orders/${o.id}`;
      const detail = (await request('sara', base)).json<OrderDetail>();
      const preparation = detail.tasks.find((t) => t.stepKey === 'cbm')!.waitingSince;
      const make = async (productName: string) =>
        (
          await request('sara', base + '/artwork', {
            productName,
            preparation,
            brief: 'Prepare a carton panel and folded leaflet for this new pack.',
          })
        ).json<{ id: string }>().id;
      const first = await make('ORS citrus pack');
      let revision = 1;
      const action = (who: string, a: string, extra: object = {}) =>
        request(who, `${base}/artwork/${first}/actions`, {
          action: a,
          revision: revision++,
          ...extra,
        });
      await action('ananya', 'ASK', { comment: 'Which pack count belongs on the carton?' });
      if (key === '01-ART-CLARIFY') {
        await make('ORS travel pack');
        return;
      }
      await action('sara', 'ANSWER', { comment: 'Use the 20-sachet retail pack.' });
      const submit = async (v: number) =>
        action('ananya', 'SUBMIT', {
          files: await Promise.all(
            ['Carton panel', 'Folded leaflet'].map(async (documentName) => ({
              documentName,
              uploadId: (await pdf('ananya', 'ARTWORK', `${documentName} v${v}.pdf`)).uploadId,
            })),
          ),
        });
      await submit(1);
      if (key === '03-ART-CREATOR') await action('lina', 'APPROVE');
      await action(key === '03-ART-CREATOR' ? 'sara' : 'lina', 'RETURN', {
        comment: 'Correct the pack count on the carton.',
      });
      await submit(2);
      if (key === '03-ART-CREATOR') await action('lina', 'APPROVE');
    } finally {
      await app.close();
    }
    return;
  }
  if (key === '04-CBM-RETURN') {
    await step('sara', 'cbm', {
      action: 'SUBMIT',
      uploads: [await pdf('sara', 'CBM', 'Pallet plan.pdf')],
    });
    await step('rohan', 'cbm', { action: 'RETURN', comment: 'Reduce the pallet height.' });
    return;
  }
  const products = ['ORS Sachets', 'Paracetamol 500mg Tablets'];
  const who = { ...d.TPE, approvers: ['priya', 'arjun'], heads: ['vikram', 'meera'] };
  await d.phase1(o, who, products, {
    rejectPi: key === '06-PI-ANY',
    stop:
      key === '05-PI-ALL'
        ? 'approver'
        : key === '06-PI-ANY'
          ? 'head'
          : key === '07-ADVANCE'
            ? 'advance'
            : undefined,
  });
  if (key === '05-PI-ALL') {
    await step('priya', 'pi_approval', { action: 'APPROVE' });
    return;
  }
  if (key === '06-PI-ANY' || key === '07-ADVANCE') return;
  const phase2Stop =
    key === '08-PARALLEL' || key === '21-PACKAGING-RETURN'
      ? 'loops'
      : key === '09-LAST-DELIVERY'
        ? 'delivery'
        : key === '10-QA-RETURN' || key === '18-QA-DESIGN'
          ? 'qa'
          : key === '11-HANDOVER'
            ? 'handover'
            : 'end';
  await d.phase2(o, d.ROWS, phase2Stop);
  if (key === '21-PACKAGING-RETURN')
    await o.step(
      0,
      'lina',
      'artwork',
      { action: 'RETURN', comment: 'Make the tablet carton batch field legible.' },
      products[1],
    );
  if (key === '18-QA-DESIGN') {
    await step('neha', 'production_qa', {
      action: 'SUBMIT',
      comment: 'Materials replaced the damaged cartons.',
    });
    await step('farhan', 'production_qa', {
      action: 'RETURN',
      toTeam: 'DESIGN',
      comment: 'Revise the printed batch field before release.',
    });
  }
  if (phase2Stop !== 'end') return;
  await step('imran', 'container', { action: 'SUBMIT', comment: 'One 40ft high cube.' });
  if (key === '19-CONTAINER-RETURN') {
    await step('rohan', 'container', {
      action: 'RETURN',
      comment: 'Recalculate pallet capacity for a refrigerated container.',
    });
    return;
  }
  await step('rohan', 'container', { action: 'CONFIRM' });
  await step('imran', 'invoice', {
    action: 'SUBMIT',
    uploads: [await pdf('imran', 'INVOICE', 'Commercial invoice.pdf')],
  });
  if (key === '12-INVOICE-RETURN') {
    await step('rohan', 'invoice', { action: 'RETURN', comment: 'Correct the consignee address.' });
    return;
  }
  await step('rohan', 'invoice', { action: 'CONFIRM' });
  await step('rohan', 'balance_requested', { action: 'LOG' });
  await step('pooja', 'payment_check', { action: 'APPROVE', payment: d.payment('5600000') });
  await step('rohan', 'payment_check', { action: 'APPROVE' });
  if (key === '13-PAY-RESTART') {
    await step('arjun', 'payment_check', {
      action: 'REJECT',
      comment: 'Bank charges leave a short payment.',
    });
    return;
  }
  await step('arjun', 'payment_check', { action: 'APPROVE' });
  await step('meera', 'payment_check', { action: 'APPROVE' });
  if (key === '14-SAILING') return;
  await step('imran', 'sailed', { action: 'LOG' });
  await step('tara', 'tracking', {
    action: 'CHECKPOINT',
    shipmentStatus: 'IN_TRANSIT',
    comment: 'Departed export terminal.',
  });
  await step('imran', 'bol_requested', { action: 'LOG' });
  const draft = async (v: number) =>
    step('imran', 'bol', {
      action: 'COMPLETE',
      uploads: await Promise.all(
        ['Carrier draft', 'Packing list'].map(async (documentName) => ({
          ...(await pdf('imran', 'SHIPPING_DRAFT', `${documentName} v${v}.pdf`)),
          documentName,
        })),
      ),
    });
  await draft(1);
  await step('rohan', 'bol_approval', {
    action: 'REJECT',
    comment: 'Revise the discharge port on the draft.',
  });
  if (key === '15-SHIPPING-RETURN') return;
  await draft(2);
  if (key === '20-DELIVERY') {
    await step('rohan', 'bol_approval', { action: 'APPROVE' });
    await step('imran', 'bol_sent', {
      action: 'LOG',
      comment: 'Sent the corrected carrier draft and packing list.',
    });
    await step('tara', 'tracking', {
      action: 'CHECKPOINT',
      shipmentStatus: 'AT_PORT',
      comment: 'Vessel arrived at the destination port.',
    });
  }
}

export async function seedGallery(
  db: Db,
  storage: StorageService,
  env: Env,
  dbName: string,
  apply: boolean,
) {
  if (env.NODE_ENV !== 'test') throw new Error('Gallery requires test mode.');
  return db.transaction(async (tx) => {
    if (!apply) await tx.execute(sql`set transaction read only`);
    if (
      CURRENT_TEMPLATE.version !== 10 ||
      (await tx.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name !==
        dbName
    )
      throw new Error('Template or connected database differs from the confirmed target.');
    if (dbName === 'postgres') {
      const { rows } = await tx.execute<{ engine: string; foreign_users: boolean }>(
        sql`select version() as engine, exists(select 1 from employees where email not like '%@demo.docflow.test') as foreign_users`,
      );
      if (!/wasm|emscripten|pglite/i.test(rows[0]!.engine) || rows[0]!.foreign_users)
        throw new Error('Refusing non-WASM or non-demo local fixture.');
    }
    if (apply) await tx.execute(sql`select pg_advisory_xact_lock(48573309)`);
    const users: Record<string, AuthUser> = {};
    for (const p of PEOPLE.filter((p) => !['admin', 'nisha', 'rahul'].includes(p.key))) {
      const rows = await tx.execute<{ id: string }>(
        sql`select id from employees where email=${demoEmail(p.key)} and is_active and password_hash is not null`,
      );
      if (rows.rows.length !== 1) throw new Error(`Missing active demo login: ${p.key}`);
      const u = await loadUser(tx, rows.rows[0]!.id);
      if (
        u.capabilities.includes('ADMIN') ||
        (p.teams ?? []).some((t) => !u.teams.includes(t)) ||
        (p.capabilities ?? []).some((c) => !u.capabilities.includes(c))
      )
        throw new Error(`Demo roles differ: ${p.key}`);
      users[p.key] = u;
    }
    const buyer = (
      await tx.execute<{ id: string }>(
        sql`select id from buyers where code='ANM' and name='Al Noor Medical' and is_active`,
      )
    ).rows[0];
    if (!buyer) throw new Error('Missing active demo buyer ANM / Al Noor Medical.');
    const slots = (
      [
        ['MARKETING', ['rohan']],
        ['CREATOR', ['sara']],
        ['PI_APPROVER', ['priya', 'arjun'], 'ALL'],
        ['PI_HEAD', ['vikram', 'meera'], 'ANY'],
        ['PAY_APPROVER', ['arjun']],
        ['PAY_HEAD', ['vikram', 'meera'], 'ANY'],
      ] as [Slot, string[], ('ANY' | 'ALL')?][]
    ).map(([slot, keys, gate]) => ({
      slot,
      employeeIds: keys.map((k) => users[k]!.id),
      gate: gate ?? null,
    }));
    const d = demoDriver(tx, storage, users, { alnoor: buyer.id }, 'gallery');
    const report = [];
    for (const [key, next] of CASES) {
      const ref = prefix + key;
      const original = (
        await tx.execute<{ id: string; ref: string }>(
          sql`select o.id,o.ref from order_events e join orders o on o.id=e.order_id where e.type='ORDER_CREATED' and e.comment=${marker(key)} and e.actor_id=${users.rohan!.id} and o.buyer_id=${buyer.id} and o.template_version in (9, 10)`,
        )
      ).rows;
      if (original.length > 1) throw new Error(`Ambiguous creation marker: ${ref}`);
      if (original[0]) {
        report.push({
          ref: original[0].ref,
          id: original[0].id,
          result: 'kept',
          next: 'Existing order left unchanged.',
        });
        continue;
      }
      if ((await tx.execute(sql`select id from orders where lower(ref)=lower(${ref})`)).rows.length)
        throw new Error(`Unrelated order uses ${ref}; refusing.`);
      if (!apply) {
        report.push({ ref, result: 'would add', next });
        continue;
      }
      const o = await d.order(ref, 'alnoor', marker(key), 0, slots);
      await renameOrder(tx, users.rohan!, o.id, ref);
      await populate(key, d, o, tx, users, env, storage);
      report.push({ ref, id: o.id, result: 'added', next });
    }
    return report;
  });
}
