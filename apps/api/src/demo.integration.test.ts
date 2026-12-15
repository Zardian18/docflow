import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASES, seedGallery } from './demo/gallery.js';
import { testEnv } from './test-helpers.js';
import type { Db } from './db/client.js';
import { DEMO_PASSWORD, demoEmail, seedDemo } from './demo/seed.js';
import { MemoryStorage } from './storage/memory.js';
import { Client, createEmployee, resetDb, setupTestDb, TEST_DB_URL, testApp } from './test-db.js';

describe.skipIf(!TEST_DB_URL)('seed:demo (v2)', () => {
  let db: Db;
  let end: () => Promise<void>;
  let app: Awaited<ReturnType<typeof testApp>>;
  const storage = new MemoryStorage();

  beforeAll(async () => {
    const setup = await setupTestDb();
    db = setup.db;
    end = () => setup.pool.end();
    app = await testApp(db, {}, storage);
    await resetDb(db);
  });
  afterAll(async () => {
    await app.close();
    await end();
  });

  it('loads orders parked in every phase through the real engine, spread over real days', async () => {
    const result = await seedDemo(db, storage);
    expect(result.orders).toBe(15);
    const { rows } = await db.execute<{ status: string; n: number }>(
      sql`select status::text, count(*)::int as n from orders group by status order by status`,
    );
    expect(rows).toEqual([
      { status: 'ACTIVE', n: 13 },
      { status: 'DONE', n: 1 },
      { status: 'NO_ACTION_NEEDED', n: 1 },
    ]);
    // Open work exists in every phase
    const phases = await db.execute<{ phase: number }>(
      sql`select distinct phase from tasks where status = 'OPEN' order by phase`,
    );
    expect(phases.rows.map((r) => r.phase)).toEqual([1, 2, 3]);
    // Timestamps were spread out: the oldest order started weeks ago
    const span = await db.execute<{ days: number }>(
      sql`select extract(day from now() - min(created_at))::int as days from orders`,
    );
    expect(span.rows[0]!.days).toBeGreaterThan(60);
    // Every step's "done" moment matches its latest finishing event (the spreading kept the
    // order); a step done twice, like a reworked PI, compares with its second completion
    const drift = await db.execute<{ bad: number }>(sql`
      select count(*)::int as bad from tasks t
       cross join lateral (
         select max(e.created_at) as at from order_events e
          where e.task_id = t.id and e.type in ('COMPLETED', 'CONFIRMED', 'CHAIN_APPROVED', 'LOGGED', 'CLOSED')) last
       where t.done_at is not null and last.at is not null
         and abs(extract(epoch from last.at - t.done_at)) > 60`);
    expect(drift.rows[0]).toEqual({ bad: 0 });
  }, 120_000);

  it('every demo account signs in; Materials has raw-material and packaging work waiting', async () => {
    const kabir = await new Client(app).login(demoEmail('kabir'), DEMO_PASSWORD);
    const work = (await kabir.get('/v1/work?tab=MATERIALS')).json();
    expect(work.items.length).toBeGreaterThan(0);
    const dev = await new Client(app).login(demoEmail('dev'), DEMO_PASSWORD);
    const tabs = (await dev.get('/v1/work')).json().tabs.map((t: { tab: string }) => t.tab);
    expect(tabs).toEqual(expect.arrayContaining(['REGULATION', 'PRODUCTION']));
    for (const who of ['admin', 'rohan', 'sara', 'priya', 'vikram', 'pooja', 'imran']) {
      await new Client(app).login(demoEmail(who), DEMO_PASSWORD);
    }
  });

  it('refuses to run on a database that already has data', async () => {
    await expect(seedDemo(db, storage)).rejects.toThrow(/only runs on an empty database/);
  });

  it('adds indexed v9 orders once and preserves renamed cases and prior history', async () => {
    const name = (await db.execute<{ name: string }>(sql`select current_database() as name`))
      .rows[0]!.name;
    const seed = (apply: boolean) => seedGallery(db, storage, testEnv(), name, apply);
    const snapshot = async () =>
      (
        await db.execute<{ id: string; ref: string; events: number }>(
          sql`select o.id,o.ref,count(e.id)::int as events from orders o join order_events e on e.order_id=o.id group by o.id order by o.id`,
        )
      ).rows;
    const before = await snapshot();
    expect((await seed(false)).map((r) => r.result)).toEqual(CASES.map(() => 'would add'));
    expect(await snapshot()).toEqual(before);
    const added = await seed(true);
    expect(added.map((r) => r.result)).toEqual(CASES.map(() => 'added'));
    const stages = await db.execute<{ ref: string; phase: number }>(
      sql`select o.ref,max(t.phase)::int as phase from orders o join tasks t on t.order_id=o.id where o.ref like 'TEST-V9-%' and t.status='OPEN' group by o.ref order by o.ref`,
    );
    expect(stages.rows.map((r) => r.phase)).toEqual([
      1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 1, 2, 3, 3, 2,
    ]);
    const packaging = await db.execute<{ step_key: string; holder_team: string }>(
      sql`select t.step_key,t.holder_team from tasks t join orders o on o.id=t.order_id where o.ref='TEST-V9-21-PACKAGING-RETURN' and t.status='OPEN' and t.step_key='artwork'`,
    );
    expect(packaging.rows).toEqual([{ step_key: 'artwork', holder_team: 'DESIGN' }]);
    const after = await snapshot();
    expect(after).toHaveLength(before.length + CASES.length);
    expect(after).toEqual(expect.arrayContaining(before));
    const sara = await new Client(app).login(demoEmail('sara'), DEMO_PASSWORD);
    const id = added[0]!.id!;
    const artwork = await sara.get(`/v1/orders/${id}/artwork`);
    expect(artwork.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ state: 'CLARIFY', actions: ['ANSWER'] }),
        expect.objectContaining({ state: 'DESIGN' }),
      ]),
    );
    expect(
      (await sara.put(`/v1/orders/${id}/ref`, { ref: 'User renamed this test order' })).statusCode,
    ).toBe(204);
    const edited = await snapshot();
    const repeat = await seed(true);
    expect(repeat.map((r) => r.result)).toEqual(CASES.map(() => 'kept'));
    expect(repeat[0]).toMatchObject({ id, ref: 'User renamed this test order' });
    expect(await snapshot()).toEqual(edited);
  }, 180_000);

  it('adds the private-message orders next to existing data, as on the live site (D31)', async () => {
    const before = await db.execute<{ n: number; p: number }>(
      sql`select (select count(*)::int from orders) as n, (select count(*)::int from audiences) as p`,
    );
    // Who acts can be chosen per team by first name; the rest fall back to anyone in the team
    const zoe = await createEmployee(db, {
      name: 'Zoe Materials',
      email: 'zoe@t.co',
      teams: ['MATERIALS'],
    });
    const added = await seedDemo(db, storage, {
      mode: 'add-private',
      preferred: { MATERIALS: 'zoe', DESIGN: 'Nobody-By-This-Name' },
    });
    expect(added.orders).toBe(5);
    const after = await db.execute<{ n: number; p: number }>(
      sql`select (select count(*)::int from orders) as n, (select count(*)::int from audiences) as p`,
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n + 5);
    expect(after.rows[0]!.p).toBeGreaterThan(before.rows[0]!.p);
    // Five stages: CBM, PI approval, Phase 2 loops, payment check, at sea
    const { rows } = await db.execute<{ number: number; steps: string }>(sql`
      select o.number, string_agg(t.step_key || ':' || coalesce(t.side, ''), ',' order by t.step_key) as steps
        from orders o join tasks t on t.order_id = o.id and t.status = 'OPEN'
       where o.number > (select max(number) - 5 from orders)
       group by o.number order by o.number`);
    expect(rows.map((r) => r.steps)).toEqual([
      'cbm:REVIEWER',
      'pi_approval:head',
      'annexure:REVIEWER,artwork:SUBMITTER,raw_material:',
      'payment_check:marketing',
      'bol_requested:,tracking:',
    ]);
    // Private messages were written in each, and people got notices
    const { rows: n } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from notices where kind = 'PRIVATE_MESSAGE'`,
    );
    expect(n[0]!.n).toBeGreaterThan(5);
    const { rows: acted } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from order_events where actor_id = ${zoe} and acting_as = 'MATERIALS'`,
    );
    expect(acted[0]!.n).toBeGreaterThan(0);
  }, 180_000);
});
