import type { DocKind, OrderDetail, TaskActionRequest } from '@docflow/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from './db/client.js';
import { EXPORT_ORDER_V4 } from '@docflow/shared';
import { canEditComponents } from './engine/access.js';
import { localDay } from './engine/clock.js';
import { loadCtx } from './engine/engine.js';
import { MemoryStorage } from './storage/memory.js';
import { Client, createEmployee, resetDb, setupTestDb, TEST_DB_URL, testApp } from './test-db.js';

const PDF = 'application/pdf';
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(55, 0x20)]);

/**
 * One export order end to end through the real API (docs/v2-workflow.md), checking along the
 * way who can see and do what. Each `it` continues the same order, in sequence.
 */
describe.skipIf(!TEST_DB_URL)('v2 order engine, end to end', () => {
  let db: Db;
  let end: () => Promise<void>;
  let app: Awaited<ReturnType<typeof testApp>>;
  const storage = new MemoryStorage();
  const ids: Record<string, string> = {};
  const as: Record<string, Client> = {};
  let orderId: string;

  const people = {
    admin: { capabilities: ['ADMIN'] },
    mkt: { capabilities: ['MARKETING'] },
    creator: { capabilities: ['CREATOR'] },
    // Sees the order via Regulation, but is not this order’s named Marketing recipient.
    otherMarketing: { capabilities: ['MARKETING'], teams: ['REGULATION'] },
    piAppr: { capabilities: ['APPROVER'] },
    head1: { capabilities: ['HEAD_APPROVER'] },
    head2: { capabilities: ['HEAD_APPROVER'] },
    payAppr: { capabilities: ['APPROVER'] },
    bolAppr: { capabilities: ['APPROVER'] },
    reg: { teams: ['REGULATION'] },
    mat: { teams: ['MATERIALS'] },
    mat2: { teams: ['MATERIALS'] },
    design: { teams: ['DESIGN'] },
    prod: { teams: ['PRODUCTION'] },
    acc: { teams: ['ACCOUNTS'] },
    logi: { teams: ['LOGISTICS'] },
    logiMarketing: { teams: ['LOGISTICS'], capabilities: ['MARKETING'] },
    // In two teams at once, with no exclusion (D24)
    multi: { teams: ['REGULATION', 'PRODUCTION'] },
    // Regulation plus a named role elsewhere: sees Phase 1 comments (D28)
    regAppr: { teams: ['REGULATION'], capabilities: ['APPROVER'] },
    outsider: { teams: [] as string[], capabilities: ['APPROVER'] },
  } as const;

  beforeAll(async () => {
    const setup = await setupTestDb();
    db = setup.db;
    end = () => setup.pool.end();
    app = await testApp(db, {}, storage);
    await resetDb(db);
    for (const [key, p] of Object.entries(people)) {
      ids[key] = await createEmployee(db, {
        name: key,
        email: `${key.toLowerCase()}@t.co`,
        teams: ('teams' in p ? [...p.teams] : []) as never,
        capabilities: ('capabilities' in p ? [...p.capabilities] : []) as never,
      });
      as[key] = await new Client(app).login(`${key.toLowerCase()}@t.co`);
    }
  });
  afterAll(async () => {
    await app.close();
    await end();
  });

  // Same UTC day on both sides of India midnight; keep the fixture's sessions valid.
  const utcDay = new Date().toISOString().slice(0, 10);
  const beforeMidnight = new Date(`${utcDay}T18:29:59.999Z`);
  const afterMidnight = new Date(`${utcDay}T18:30:00.000Z`);
  const onClock = async (at: Date, run: () => Promise<unknown>) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  };
  const orderTimeline = async () => (await as.admin!.get(`/v1/orders/${orderId}/timeline`)).json();
  const detail = async (who = 'admin'): Promise<OrderDetail> => {
    const res = await as[who]!.get(`/v1/orders/${orderId}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const coverAction = async (who: string, taskId: string, input: TaskActionRequest) => {
    const t = (await detail(who)).tasks.find((item) => item.id === taskId);
    expect(t?.coverToken).toBeTruthy();
    return ok(who, taskId, { ...input, coverToken: t!.coverToken! });
  };
  const ageAssignment = async (taskId: string) => {
    const {
      rows: [row],
    } = await db.execute<{ id: string }>(
      sql`update holder_intervals set started_at=now()-interval '6 days' where task_id=${taskId} and ended_at is null returning id`,
    );
    return row!.id;
  };
  const reminders = async (who: string) => (await as[who]!.get('/v1/work')).json().reminders;
  const dismiss = async (who: string, id: string) =>
    (await as[who]!.post(`/v1/work/reminders/${id}/dismiss`, {})).statusCode;
  const incoming = async (who: string, taskId: string) =>
    (await detail(who)).tasks.find((t) => t.id === taskId)?.incomingComment;
  const task = async (stepKey: string, product?: string) => {
    const d = await detail();
    const t = d.tasks.find(
      (x) => x.stepKey === stepKey && (product === undefined || x.productName === product),
    );
    if (!t) throw new Error(`no task ${stepKey} ${product ?? ''}`);
    return t;
  };
  async function upload(who: string, kind: DocKind, name = `${kind}.pdf`) {
    const res = await as[who]!.post('/v1/uploads/presign', {
      fileName: name,
      contentType: PDF,
      size: pdf.length,
    });
    expect(res.statusCode, res.body).toBe(200);
    const { uploadId } = res.json();
    const { rows } = await db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id = ${uploadId}`,
    );
    storage.upload(rows[0]!.object_key, pdf, PDF);
    return { uploadId, kind };
  }
  const act = (who: string, taskId: string, body: TaskActionRequest) =>
    as[who]!.post(`/v1/tasks/${taskId}/actions`, body);
  const ok = async (who: string, taskId: string, body: TaskActionRequest) => {
    const res = await act(who, taskId, body);
    expect(res.statusCode, res.body).toBe(204);
  };

  it('Admin sets up a buyer with its default chain and ALL/ANY gates; slot rules are enforced', async () => {
    const slots = [
      { slot: 'MARKETING', employeeIds: [ids.mkt] },
      { slot: 'CREATOR', employeeIds: [ids.creator] },
      { slot: 'PI_APPROVER', employeeIds: [ids.piAppr] },
      { slot: 'PI_HEAD', employeeIds: [ids.head1, ids.head2], gate: 'ALL' },
      { slot: 'PAY_APPROVER', employeeIds: [ids.payAppr] },
      { slot: 'PAY_HEAD', employeeIds: [ids.head1, ids.head2], gate: 'ANY' },
      { slot: 'BOL_APPROVER', employeeIds: [ids.bolAppr] },
      { slot: 'BOL_HEAD', employeeIds: [ids.head1, ids.head2], gate: 'ALL' },
    ];
    // Each named person must hold the slot's capability (several roles are fine, D26)
    const bad = await as.admin!.post('/v1/buyers', {
      name: 'Bad Co',
      slots: slots.map((s) =>
        s.slot === 'PI_APPROVER' ? { ...s, employeeIds: [ids.creator] } : s,
      ),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details.slots.PI_APPROVER).toMatch(/able to be PI Approver/);
    const buyer = await as.admin!.post('/v1/buyers', {
      name: 'Acme Imports',
      code: 'acm',
      country: 'UAE',
      slots,
    });
    expect(buyer.statusCode, buyer.body).toBe(201);
    expect(buyer.json()).toMatchObject({ code: 'ACM' });
    ids.buyer = buyer.json().id;
    // Marketing keeps buyer details up to date but can't set the default chain (D27)
    expect(
      (await as.mkt!.put(`/v1/buyers/${ids.buyer}`, { name: 'Acme Imports', slots })).statusCode,
    ).toBe(403);
    const renamed = await as.mkt!.put(`/v1/buyers/${ids.buyer}`, {
      name: 'Acme Imports',
      code: 'ACM',
      country: 'United Arab Emirates',
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    // Saved without `slots`, the chain stays as Admin set it
    expect(renamed.json().slots.find((s: { slot: string }) => s.slot === 'PAY_HEAD')).toMatchObject(
      { gate: 'ANY', people: [{ id: ids.head1 }, { id: ids.head2 }] },
    );
  });

  it('only Marketing creates orders; the order starts with the CBM loop at the Creator', async () => {
    expect((await as.admin!.post('/v1/orders', { buyerId: ids.buyer })).statusCode).toBe(403);
    const res = await as.mkt!.post('/v1/orders', {
      buyerId: ids.buyer,
      notes: '2 products',
    });
    expect(res.statusCode, res.body).toBe(201);
    orderId = res.json().id;
    expect((await detail()).slots.map((s) => s.slot)).not.toContain('BOL_HEAD');
    const cbm = await task('cbm');
    expect(cbm).toMatchObject({ status: 'OPEN', side: 'SUBMITTER', holder: { slot: 'CREATOR' } });
    expect(cbm.actions).toEqual([]); // Admin never acts (Q9)
    // Teams don't see an order before their phase; the Creator does
    expect((await as.reg!.get(`/v1/orders/${orderId}`)).statusCode).toBe(404);
    expect((await detail('creator')).tasks.find((t) => t.stepKey === 'cbm')!.actions).toEqual([
      'SUBMIT',
    ]);
  });

  it('runs the CBM loop with every round recorded, then the buyer confirmation starts Tracker B', async () => {
    const cbm = await task('cbm');
    const dashboard = async (who: 'creator' | 'reg') =>
      (await as[who]!.get('/v1/work?q=not-a-real-buyer')).json();
    const original = await ageAssignment(cbm.id);
    const first = await dashboard('creator');
    expect(first.reminders).toMatchObject([{ id: original, taskId: cbm.id }]);
    expect(await dismiss('reg', original)).toBe(404);
    expect(await dismiss('creator', original)).toBe(204);
    expect(first).toMatchObject({ viewerId: ids.creator, items: [] });
    expect(first.assignmentIds).toHaveLength(1);
    expect((await dashboard('reg')).assignmentIds).toEqual([]);
    expect((await act('creator', cbm.id, { action: 'SUBMIT' })).json().error).toBe(
      'DOCUMENT_REQUIRED',
    );
    await ok('creator', cbm.id, { action: 'SUBMIT', uploads: [await upload('creator', 'CBM')] });
    expect((await act('mkt', cbm.id, { action: 'RETURN' })).json().error).toBe('COMMENT_REQUIRED');
    await ok('mkt', cbm.id, { action: 'RETURN', comment: 'Use 40ft containers' });
    const reopened = await dashboard('creator');
    expect(reopened.reminders).toEqual([]);
    expect(await dismiss('creator', original)).toBe(404);
    const next = await ageAssignment(cbm.id);
    expect((await dashboard('creator')).reminders).toMatchObject([{ id: next, taskId: cbm.id }]);
    expect(reopened.assignmentIds).toHaveLength(1);
    expect(reopened.assignmentIds).not.toEqual(first.assignmentIds);
    expect((await detail('creator')).tasks.find((t) => t.id === cbm.id)).toMatchObject({
      incomingComment: 'Use 40ft containers',
    });
    expect((await detail('admin')).tasks.find((t) => t.id === cbm.id)).toMatchObject({
      incomingComment: null,
    });
    await ok('creator', cbm.id, {
      action: 'SUBMIT',
      uploads: [await upload('creator', 'CBM', 'cbm-v2.pdf')],
    });
    await ok('mkt', cbm.id, { action: 'CONFIRM' });
    expect(await incoming('mkt', (await task('cbm_buyer_confirmed')).id)).toBeNull();
    const d = await detail();
    expect(d.rounds.filter((r) => r.channel === 'CBM').map((r) => r.verdict)).toEqual([
      'RETURNED',
      'CONFIRMED',
    ]);
    expect(d.trackerB).toBeNull();
    const draft = d.documents.find((doc) => doc.fileName === 'CBM.pdf')!;
    const final = d.documents.find((doc) => doc.fileName === 'cbm-v2.pdf')!;
    const file = async (who: string, id: string) =>
      (await as[who]!.get(`/v1/documents/${id}/file`)).statusCode;
    expect((await detail('acc')).documents).toEqual([]);
    expect(await file('acc', final.id)).toBe(404);
    const confirmed = await task('cbm_buyer_confirmed');
    await onClock(beforeMidnight, async () => {
      await ok('mkt', confirmed.id, { action: 'LOG', ...{ date: '2020-01-01' } });
      expect((await detail()).trackerB).toMatchObject({
        since: beforeMidnight.toISOString(),
        days: 0,
      });
      expect(await orderTimeline()).toContainEqual(
        expect.objectContaining({
          stepKey: 'cbm_buyer_confirmed',
          type: 'LOGGED',
          at: beforeMidnight.toISOString(),
          details: expect.objectContaining({ date: localDay(beforeMidnight) }),
        }),
      );
    });
    expect((await detail('acc')).documents.map((doc) => doc.id)).toEqual([final.id]);
    expect(await file('acc', final.id)).toBe(200);
    expect(await file('acc', draft.id)).toBe(404);
    expect(await file('reg', final.id)).toBe(404); // later team isn't an order viewer yet
    await createEmployee(db, {
      name: 'Unassigned Creator',
      email: 'unassigned@t.co',
      capabilities: ['CREATOR'],
    });
    const unrelated = await new Client(app).login('unassigned@t.co');
    expect((await unrelated.get(`/v1/orders/${orderId}`)).statusCode).toBe(404);
    expect((await unrelated.get(`/v1/documents/${final.id}/file`)).statusCode).toBe(404);
    expect(await file('creator', draft.id)).toBe(200);
    expect((await detail('acc')).tasks.find((t) => t.id === cbm.id)?.reviewDocs).toEqual([]);
    const timeline = await as.acc!.get(`/v1/orders/${orderId}/timeline`);
    expect(JSON.stringify(timeline.json())).not.toContain(final.id); // publication is not a review-thread grant
  });

  it('the PI with rates goes for approval first; a rejection returns it to the Creator and restarts the chain (D32)', async () => {
    const pi = await task('pi');
    expect(pi.holder?.slot).toBe('CREATOR');
    const missing = await act('creator', pi.id, { action: 'COMPLETE', products: ['Prod A'] });
    expect(missing.json().error).toBe('DOCUMENT_REQUIRED');
    // The version without rates isn't asked for (or accepted) yet
    const early = await act('creator', pi.id, {
      action: 'COMPLETE',
      products: ['Prod A'],
      uploads: [await upload('creator', 'PI_FULL'), await upload('creator', 'PI_NO_RATES')],
    });
    expect(early.statusCode).toBe(400);
    await ok('creator', pi.id, {
      action: 'COMPLETE',
      products: ['Prod A', 'Prod B'],
      uploads: [await upload('creator', 'PI_FULL')],
    });
    let chain = await task('pi_approval');
    expect(chain).toMatchObject({ side: 'marketing', run: 1 });
    expect(chain.reviewDocs.map((d) => d.kind)).toEqual(['PI_FULL']);
    // The version without rates isn't asked for until the PI is approved
    expect((await detail()).tasks.some((t) => t.stepKey === 'pi_no_rates')).toBe(false);
    await ok('mkt', chain.id, { action: 'APPROVE', comment: 'Check rates' });
    chain = await task('pi_approval');
    expect(chain.side).toBe('approver');
    const replace = async (from: string, to: string) => {
      const res = await as.admin!.post(`/v1/orders/${orderId}/replace-person`, {
        slot: 'PI_APPROVER',
        fromEmployeeId: ids[from],
        toEmployeeId: ids[to],
        reason: 'Cover this assignment',
      });
      expect(res.statusCode, res.body).toBe(204);
    };
    expect(await incoming('piAppr', chain.id)).toBe('Check rates');
    const replaced = await ageAssignment(chain.id);
    await replace('piAppr', 'payAppr');
    expect(await reminders('piAppr')).toEqual([]);
    expect(await dismiss('piAppr', replaced)).toBe(404);
    expect(await incoming('piAppr', chain.id)).toBeNull();
    expect(await incoming('payAppr', chain.id)).toBe('Check rates');
    await replace('payAppr', 'piAppr');
    expect((await act('piAppr', chain.id, { action: 'REJECT' })).json().error).toBe(
      'COMMENT_REQUIRED',
    );
    await ok('piAppr', chain.id, { action: 'REJECT', comment: 'Rates for Prod B are wrong' });
    expect((await task('pi_approval')).status).toBe('WAITING');
    const again = await task('pi');
    expect(await incoming('creator', again.id)).toBe('Rates for Prod B are wrong');
    expect(again).toMatchObject({ status: 'OPEN', holder: { slot: 'CREATOR' } });
    // Earlier files are kept; the Creator can resubmit without uploading again
    await coverAction('piAppr', again.id, {
      action: 'COMPLETE',
      products: ['Prod A', 'Prod B'],
      comment: 'Fixed rates',
    });
    chain = await task('pi_approval');
    expect(chain).toMatchObject({ status: 'OPEN', side: 'marketing', run: 2 });
    expect(await incoming('mkt', chain.id)).toBe('Fixed rates');
    // A pre-migration active task has no link. Don't borrow even the latest visible comment.
    await db.execute(sql`update tasks set incoming_event_id=null where id=${chain.id}`);
    expect(await incoming('mkt', chain.id)).toBeNull();
    expect((await as.mkt!.get(`/v1/orders/${orderId}/timeline`)).body).toContain('Fixed rates');
    const unassigned = (await detail('piAppr')).tasks.find((t) => t.id === chain.id);
    expect(unassigned).toMatchObject({ actions: [], coverToken: null });
    expect((await act('piAppr', chain.id, { action: 'APPROVE' })).statusCode).toBe(409);
    expect(
      (await act('outsider', chain.id, { action: 'APPROVE', coverToken: 'other' })).statusCode,
    ).toBe(403);
    await ok('mkt', chain.id, { action: 'APPROVE' });
    await ok('piAppr', chain.id, { action: 'APPROVE', comment: 'Review fixed rates' });
    const headInterval = await ageAssignment(chain.id);
    await ok('head1', chain.id, { action: 'APPROVE', comment: 'First vote' });
    expect(await reminders('head1')).toEqual([]);
    expect(await dismiss('head1', headInterval)).toBe(404);
    expect(await reminders('head2')).toMatchObject([{ id: headInterval }]);
    expect(await incoming('head1', chain.id)).toBeNull();
    expect(await incoming('head2', chain.id)).toBe('Review fixed rates');
    await ok('head2', chain.id, { action: 'APPROVE', comment: 'Release the copy' });
    expect(await dismiss('head2', headInterval)).toBe(404);
    expect(await reminders('head2')).toEqual([]);
    expect(await incoming('creator', (await task('pi_no_rates')).id)).toBe('Release the copy');
    expect((await task('pi_approval')).status).toBe('DONE');
  });

  it('once the PI is approved, the Creator uploads the version without rates, with no approval of its own (D32)', async () => {
    const noRates = await task('pi_no_rates');
    expect(noRates).toMatchObject({ status: 'OPEN', holder: { slot: 'CREATOR' } });
    expect((await detail('mkt')).tasks.find((t) => t.stepKey === 'pi_no_rates')!.actions).toEqual(
      [],
    );
    expect((await detail()).tasks.some((t) => t.stepKey === 'advance_requested')).toBe(false);
    expect((await act('creator', noRates.id, { action: 'COMPLETE' })).json().error).toBe(
      'DOCUMENT_REQUIRED',
    );
    expect(
      (
        await act('creator', noRates.id, {
          action: 'COMPLETE',
          uploads: [await upload('creator', 'PI_FULL')],
        })
      ).statusCode,
    ).toBe(400);
    await ok('creator', noRates.id, {
      action: 'COMPLETE',
      uploads: [await upload('creator', 'PI_NO_RATES')],
    });
    expect((await task('pi_no_rates')).status).toBe('DONE');
    expect((await task('advance_requested')).status).toBe('OPEN');
  });

  it('Accounts verifies the advance: production starts (Tracker A) with three tracks per product', async () => {
    await ok('mkt', (await task('advance_requested')).id, { action: 'LOG' });
    const adv = await task('advance_verified');
    expect(adv.holder?.team).toBe('ACCOUNTS');
    expect((await act('acc', adv.id, { action: 'COMPLETE' })).json().error).toBe(
      'PAYMENT_REQUIRED',
    );
    await onClock(afterMidnight, async () => {
      await ok('acc', adv.id, {
        action: 'COMPLETE',
        payment: { ...{ receivedOn: utcDay }, amount: '50000', currency: 'usd' },
      });
      const recorded = await detail();
      expect(recorded.trackerA).toMatchObject({ days: 0 });
      expect(recorded.payments[0]).toMatchObject({
        receivedOn: localDay(afterMidnight),
        verifiedAt: afterMidnight.toISOString(),
      });
      expect(await orderTimeline()).toContainEqual(
        expect.objectContaining({
          stepKey: 'advance_verified',
          type: 'COMPLETED',
          at: afterMidnight.toISOString(),
          details: expect.objectContaining({
            payment: expect.objectContaining({ receivedOn: localDay(afterMidnight) }),
          }),
        }),
      );
    });
    const d = await detail();
    expect(d.payments[0]).toMatchObject({ kind: 'ADVANCE', amount: '50000.00', currency: 'USD' });
    const open = d.tasks
      .filter((t) => t.status === 'OPEN')
      .map((t) => `${t.stepKey}:${t.productName}`);
    expect(open.sort()).toEqual([
      'annexure:Prod A',
      'annexure:Prod B',
      'artwork:Prod A',
      'artwork:Prod B',
      'raw_material:Prod A',
      'raw_material:Prod B',
    ]);
    expect(d.tasks.find((t) => t.stepKey === 'raw_material')!.tag).toBe('RAW_MATERIAL');
    expect(d.tasks.find((t) => t.stepKey === 'annexure')!.tag).toBe('PACKAGING');
  });

  it('keeps the two PI versions apart (the server, not just the screen)', async () => {
    const reg = await detail('reg');
    expect(reg.documents.map((x) => x.kind)).toContain('PI_NO_RATES');
    expect(reg.documents.map((x) => x.kind)).not.toContain('PI_FULL');
    expect(reg.payments).toEqual([]);
    const full = (await detail()).documents.find((x) => x.kind === 'PI_FULL')!;
    expect((await as.reg!.get(`/v1/documents/${full.id}/file`)).statusCode).toBe(404);
    expect((await as.acc!.get(`/v1/documents/${full.id}/file`)).statusCode).toBe(200);
    const timeline = (await as.reg!.get(`/v1/orders/${orderId}/timeline`)).json();
    const docKinds = timeline
      .flatMap((e: { details: { documents?: { kind: string }[] } }) => e.details.documents ?? [])
      .map((x: { kind: string }) => x.kind);
    expect(docKinds).not.toContain('PI_FULL');
  });

  it('Phase 1 comments are visible to everyone who sees the order, unless private (D29)', async () => {
    for (const who of ['reg', 'mat', 'design', 'logi', 'acc', 'creator', 'admin']) {
      const d = await detail(who);
      const ret = d.rounds.find((r) => r.channel === 'CBM' && r.verdict === 'RETURNED')!;
      expect(ret).toMatchObject({ verdictComment: 'Use 40ft containers', verdictPrivateTo: null });
      expect(d.votes.find((v) => v.vote === 'REJECT')).toMatchObject({
        comment: 'Rates for Prod B are wrong',
        privateTo: null,
      });
    }
  });

  it('the dashboard lists team work oldest first, with tags to filter Materials work', async () => {
    const work = (await as.mat!.get('/v1/work')).json();
    expect(
      work.items.map((i: { title: string; productName: string }) => `${i.title}:${i.productName}`),
    ).toEqual(
      [
        'Order raw material:Prod A',
        'Packaging annexure:Prod A',
        'Order raw material:Prod B',
        'Packaging annexure:Prod B',
      ].sort(
        (a, b) =>
          work.items.findIndex(
            (i: { title: string; productName: string }) => `${i.title}:${i.productName}` === a,
          ) -
          work.items.findIndex(
            (i: { title: string; productName: string }) => `${i.title}:${i.productName}` === b,
          ),
      ),
    );
    expect(work.items).toHaveLength(4);
    const raw = (await as.mat!.get('/v1/work?tag=RAW_MATERIAL')).json();
    expect(raw.items.every((i: { tag: string }) => i.tag === 'RAW_MATERIAL')).toBe(true);
    expect(raw.items).toHaveLength(2);
    // Oldest first by default
    const times = work.items.map((i: { waitingSince: string }) => i.waitingSince);
    expect([...times].sort()).toEqual(times);
  });

  it('reminds each holder only after 120 elapsed hours on this open assignment', async () => {
    const work = async (who: string) => (await as[who]!.get('/v1/work')).json();
    const dismiss = (who: string, id: string) =>
      as[who]!.post(`/v1/work/reminders/${id}/dismiss`, {});
    const current = await work('mat');
    const [a, b] = current.assignmentIds as [string, string];
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      for (const delta of [-1, 0, 1]) {
        const start = new Date(now - 120 * 3600000 - delta).toISOString();
        await db.execute(
          sql`update holder_intervals set started_at=${start} where id in (${a},${b})`,
        );
        const reminders = (await work('mat')).reminders;
        expect(reminders).toHaveLength(delta > 0 ? 2 : 0);
        if (delta <= 0) expect((await dismiss('mat', a)).statusCode).toBe(404);
      }
      expect((await work('mkt')).reminders).toEqual([]);
      const hidden = await dismiss('mkt', a);
      const unknown = await dismiss('mkt', 'e893768c-30b0-4092-9180-054450697878');
      expect(hidden.statusCode).toBe(404);
      expect(unknown.statusCode).toBe(404);
      expect(hidden.json()).toEqual(unknown.json());
      for (let n = 0; n < 2; n++) expect((await dismiss('mat', a)).statusCode).toBe(204);
      expect((await work('mat')).reminders.map((r: { id: string }) => r.id)).toEqual([b]);
      expect((await work('mat2')).reminders).toHaveLength(2);
      expect((await work('mat')).assignmentIds.sort()).toEqual(current.assignmentIds.sort());
    } finally {
      clock.mockRestore();
    }
  });

  it('annexure and artwork loops run independently; packaging ordering opens only after both', async () => {
    const annexA = await task('annexure', 'Prod A');
    await ok('mat', annexA.id, { action: 'SUBMIT', uploads: [await upload('mat', 'ANNEXURE')] });
    // A second Materials member acting at once finds it has moved on: 409, not 403
    const late = await act('mat2', annexA.id, {
      action: 'SUBMIT',
      uploads: [await upload('mat2', 'ANNEXURE')],
    });
    expect(late.statusCode).toBe(409);
    expect((await act('design', annexA.id, { action: 'CONFIRM' })).statusCode).toBe(403);
    await ok('reg', annexA.id, { action: 'RETURN', comment: 'Batch number missing' });
    const post = await as.mkt!.post(`/v1/orders/${orderId}/marketing-updates`, {
      comment: 'Newer unrelated update',
    });
    expect(post.statusCode).toBe(204);
    for (const who of ['mat', 'mat2']) {
      expect(await incoming(who, annexA.id)).toBe('Batch number missing');
      expect(await incoming(who, (await task('annexure', 'Prod B')).id)).not.toBe(
        'Batch number missing',
      );
    }
    await ok('mat', annexA.id, { action: 'SUBMIT', uploads: [await upload('mat', 'ANNEXURE')] });
    // Someone in two teams acts as Regulation here
    await ok('multi', annexA.id, { action: 'CONFIRM' });
    expect((await detail()).tasks.some((t) => t.stepKey === 'packaging')).toBe(false);
    const artA = await task('artwork', 'Prod A');
    await ok('design', artA.id, { action: 'SUBMIT', uploads: [await upload('design', 'ARTWORK')] });
    await ok('reg', artA.id, { action: 'CONFIRM' });
    const packA = await task('packaging', 'Prod A');
    expect(packA).toMatchObject({
      status: 'OPEN',
      holder: { team: 'MATERIALS' },
      tag: 'PACKAGING',
    });
    // Product B
    for (const [step, who, kind] of [
      ['annexure', 'mat', 'ANNEXURE'],
      ['artwork', 'design', 'ARTWORK'],
    ] as const) {
      const t = await task(step, 'Prod B');
      await ok(who, t.id, { action: 'SUBMIT', uploads: [await upload(who, kind)] });
      await ok('reg', t.id, { action: 'CONFIRM' });
    }
    const d = await detail();
    expect(d.rounds.filter((r) => r.channel === 'ANNEXURE').length).toBe(3);
  });

  it('Materials lists components first, orders only what is listed, and hands over only when complete (D27)', async () => {
    const d = await detail();
    const [a, b] = d.products;
    // Only Materials edits
    const denied = await as.reg!.post(`/v1/orders/${orderId}/products/${a!.id}/components`, {
      name: 'x',
      kind: 'PACKAGING',
    });
    expect(denied.statusCode).toBe(403);
    // Components can be listed with nothing but a name and a type, before anything is ordered
    const add = async (productId: string, name: string, kind: string) => {
      const res = await as.mat!.post(`/v1/orders/${orderId}/products/${productId}/components`, {
        name,
        kind,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const c1 = await add(a!.id, 'Carton', 'PACKAGING');
    const c2 = await add(a!.id, 'API', 'RAW_MATERIAL');
    const c3 = await add(b!.id, 'Label', 'PACKAGING');
    let tables = (await as.mat!.get(`/v1/orders/${orderId}/components`)).json();
    expect(tables.products[0].components[0]).toMatchObject({
      name: 'Carton',
      status: 'NOT_ORDERED',
      orderingDays: { days: 0, running: true },
      deliveryDays: null,
      missing: ['poDate', 'dispatchDate', 'deliverDate', 'challanNo', 'lrDetails'],
    });

    // Each component's purchase order (D29)
    expect((await detail('outsider')).poAccess).toBe('UPLOAD');
    const po = async (componentId: string, who = 'mat') => {
      const res = await as[who]!.post(`/v1/components/${componentId}/po`, {
        uploadId: (await upload(who, 'PO', 'po.pdf')).uploadId,
      });
      expect(res.statusCode, res.body).toBe(204);
    };
    // "Ordered" needs at least one component of that type, and every one of them its PO
    const noPo = await act('mat', (await task('raw_material', 'Prod A')).id, {
      action: 'COMPLETE',
    });
    expect(noPo.json()).toMatchObject({
      error: 'COMPONENT_DOC_REQUIRED',
      details: { components: ['API'] },
    });
    expect(
      (await as.reg!.post(`/v1/components/${c2}/po`, { uploadId: crypto.randomUUID() })).statusCode,
    ).toBe(403);
    await po(c2, 'outsider');
    await coverAction('outsider', (await task('raw_material', 'Prod A')).id, {
      action: 'COMPLETE',
    });
    const refused = await act('mat', (await task('raw_material', 'Prod B')).id, {
      action: 'COMPLETE',
    });
    expect(refused.json()).toMatchObject({
      error: 'COMPONENTS_REQUIRED',
      details: { kind: 'RAW_MATERIAL' },
    });
    const c4 = await add(b!.id, 'Starch', 'RAW_MATERIAL');
    await po(c4);
    await ok('mat', (await task('raw_material', 'Prod B')).id, { action: 'COMPLETE' });
    await po(c1);
    await po(c3);
    // A PO opens only for Materials, approvers, Head Approvers and Admin (D29)
    const poTables = (await as.mat!.get(`/v1/orders/${orderId}/components`)).json();
    const poDoc = poTables.products[0].components.find((c: { id: string }) => c.id === c2).po;
    expect(poDoc).toMatchObject({ kind: 'PO', fileName: 'po.pdf' });
    const regTables = (await as.reg!.get(`/v1/orders/${orderId}/components`)).json();
    expect(regTables.products[0].components.find((c: { id: string }) => c.id === c2)).toMatchObject(
      { po: null, hasPo: true },
    );
    for (const [who, code] of [
      ['mat', 200],
      ['head1', 200],
      // Approvers by role see every PO, even on orders they aren't named on (D30)
      ['outsider', 200],
      // Admin sees everything, POs included (D31)
      ['admin', 200],
      ['reg', 404],
      ['mkt', 404],
      ['creator', 404],
    ] as const) {
      expect((await as[who]!.get(`/v1/documents/${poDoc.id}/file`)).statusCode, who).toBe(code);
    }
    for (const product of ['Prod A', 'Prod B']) {
      await ok('mat', (await task('packaging', product)).id, { action: 'COMPLETE' });
    }
    const gate = await task('materials_delivered');
    expect(gate).toMatchObject({ status: 'OPEN', holder: null, title: 'Materials complete' });

    // A note-only edit is still recorded before the original freezes (D28).
    expect(
      (
        await as.mat!.put(`/v1/components/${c2}`, {
          name: 'API',
          kind: 'RAW_MATERIAL',
          comment: 'Supplier confirmed by phone',
        })
      ).statusCode,
    ).toBe(204);
    expect((await as.mat!.get(`/v1/components/${c2}/history`)).json()[0]).toMatchObject({
      field: 'note',
      comment: 'Supplier confirmed by phone',
    });
    const today = localDay(afterMidnight);
    const parts: Array<[string, string, string]> = [
      [c1, 'Carton', 'PACKAGING'],
      [c2, 'API', 'RAW_MATERIAL'],
      [c3, 'Label', 'PACKAGING'],
      [c4, 'Starch', 'RAW_MATERIAL'],
    ];
    // Delivered but without the dispatch date, Challan No. and LR Details: no hand-over yet
    for (const [id, name, kind] of parts) {
      await onClock(afterMidnight, async () => {
        const res = await as.mat!.put(`/v1/components/${id}`, {
          name,
          kind,
          poDate: utcDay,
          markDelivered: true,
          deliverDate: '2020-01-01',
          tnsRemark: '2% extra',
        });
        expect(res.statusCode, res.body).toBe(204);
      });
    }
    expect((await task('materials_delivered')).status).toBe('OPEN');
    tables = (await as.mat!.get(`/v1/orders/${orderId}/components`)).json();
    expect(tables.products[0].components[0]).toMatchObject({
      status: 'DELIVERED',
      poDate: utcDay,
      deliverDate: today,
      orderingDays: { days: 0, running: false },
      deliveryDays: { days: 1, running: false },
      missing: ['dispatchDate', 'challanNo', 'lrDetails'],
    });
    // Everything filled in on the last one hands the order to Production; remarks stay optional
    for (const [index, [id, name, kind]] of parts.entries()) {
      const save = await as[index === parts.length - 1 ? 'outsider' : 'mat']!.put(
        `/v1/components/${id}`,
        {
          name,
          kind,
          poDate: utcDay,
          markDispatched: true,
          deliverDate: null,
          challanNo: `CH-${index}`,
          lrDetails: `LR-${index}`,
          comment: index === parts.length - 1 ? 'Arrived today' : null,
        },
      );
      expect(save.statusCode, save.body).toBe(204);
      expect((await task('materials_delivered')).status).toBe(
        index === parts.length - 1 ? 'DONE' : 'OPEN',
      );
    }
    expect((await task('production_qa')).holder?.team).toBe('PRODUCTION');
    const ctx = await loadCtx(db, orderId);
    // At exactly the same point the v4 policy still allows original edits. Do not repin an order.
    expect(canEditComponents({ teams: ['MATERIALS'] }, { ...ctx, template: EXPORT_ORDER_V4 })).toBe(
      true,
    );
    expect(canEditComponents({ teams: ['MATERIALS'] }, ctx)).toBe(false);
    const history = (await as.reg!.get(`/v1/components/${c4}/history`)).json();
    expect(history[0]).toMatchObject({ comment: 'Arrived today', actorName: 'outsider' });
    // The latest reason is shown in the table itself, to everyone who sees it (D28)
    tables = (await as.reg!.get(`/v1/orders/${orderId}/components`)).json();
    const starch = tables.products[1].components.find((c: { name: string }) => c.name === 'Starch');
    expect(starch.note).toMatchObject({ text: 'Arrived today', byName: 'outsider' });
    expect(tables.products[0].components[0].note).toBeNull();
    const original = tables.products;
    const carton = original[0].components[0];
    expect(
      (
        await as.mat!.put(`/v1/components/${carton.id}`, {
          name: carton.name,
          kind: carton.kind,
          comment: 'Late edit',
        })
      ).statusCode,
    ).toBe(403);
    tables = (await as.prod!.get(`/v1/orders/${orderId}/components`)).json();
    expect(
      tables.products.map((p: { delivered: number; total: number }) => `${p.delivered}/${p.total}`),
    ).toEqual(['2/2', '2/2']);
  });

  it('Production returns the whole order twice, freezes originals, and retains both dated working copies (D35)', async () => {
    const qa = await task('production_qa');
    expect(
      (await act('prod', qa.id, { action: 'RETURN', comment: 'Cartons damaged' })).json().error,
    ).toBe('TARGET_REQUIRED');
    const decisions = await Promise.all(
      ['prod', 'multi'].map((who) =>
        act(who, qa.id, {
          action: 'RETURN',
          comment: 'Cartons damaged',
          toTeam: 'MATERIALS',
          privateTo: { teams: ['MATERIALS'], employeeIds: [] },
        }),
      ),
    );
    expect(decisions.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect((await task('production_qa')).holder?.team).toBe('MATERIALS');
    const read = async (who = 'mat') =>
      (await as[who]!.get(`/v1/orders/${orderId}/components`)).json();
    const baseline = await read();
    expect((await read('outsider')).revisions[0]).toMatchObject({ editable: true });
    expect((await detail('outsider')).poAccess).toBe('VIEW');
    expect((await read('reg')).revisions).toEqual([]);
    const original = baseline.products;
    const carton = original[0].components[0];
    const first = baseline.revisions[0];
    expect(first).toMatchObject({
      number: 1,
      team: 'MATERIALS',
      reason: 'Cartons damaged',
      editable: true,
      products: original,
    });
    const change = (who: string, round: string, remark: string) =>
      as[who]!.put(`/v1/components/${carton.id}/revisions/${round}`, {
        name: carton.name,
        kind: carton.kind,
        tridentRemark: remark,
        comment: `QA change: ${remark}`,
      });
    expect((await change('design', first.id, 'wrong team')).statusCode).toBe(403);
    expect((await change('outsider', first.id, 'Reinforced')).statusCode).toBe(204);
    for (const suffix of [
      `/v1/orders/${orderId}/timeline`,
      `/v1/components/${carton.id}/history`,
    ]) {
      const visible = await as.reg!.get(suffix);
      expect(visible.statusCode).toBe(200);
      expect(visible.body).not.toContain('QA change: Reinforced');
    }
    await coverAction('outsider', qa.id, { action: 'SUBMIT', comment: 'Reinforced cartons' });
    expect((await change('outsider', first.id, 'late')).statusCode).toBe(409);
    await ok('prod', qa.id, { action: 'RETURN', comment: 'Print is off-centre', toTeam: 'DESIGN' });
    const designView = await read('design');
    const second = designView.revisions.at(-1);
    expect(second.products[0].components[0]).toMatchObject({ po: null, hasPo: true });
    expect(second.products[0].components[0].tridentRemark).toBe('Reinforced');
    expect(JSON.stringify((await read('reg')).revisions)).not.toContain('QA change: Reinforced');
    expect((await change('design', second.id, 'Print aligned')).statusCode).toBe(204);
    await ok('design', qa.id, { action: 'SUBMIT', comment: 'Print corrected' });
    await coverAction('outsider', qa.id, { action: 'CONFIRM' });
    const end = await read();
    expect(end.products).toEqual(original);
    expect(end.trackerA).toEqual(baseline.trackerA);
    expect(end.trackerB).toEqual(baseline.trackerB);
    expect(end.revisions[0].decidedAt).toBe(end.revisions[1].rejectedAt);
    expect(end.revisions[0].acceptedAt).toBe(end.revisions[1].decidedAt);
    expect(end.revisions.map((r: { decision: string }) => r.decision)).toEqual([
      'RETURNED',
      'CONFIRMED',
    ]);
    for (const [i, r] of end.revisions.entries()) {
      expect(r.products[1]).toEqual(original[1]);
      expect(r.products[0].components[0].tridentRemark).toBe(i ? 'Print aligned' : 'Reinforced');
      expect(r).toMatchObject({
        editable: false,
        fixDays: 0,
        totalDays: 0,
        acceptedAt: expect.any(String),
        rejectedAt: expect.any(String),
        submittedAt: expect.any(String),
        decidedAt: expect.any(String),
      });
    }
    expect((await as.mkt!.get(`/v1/orders/${orderId}/components`)).statusCode).toBe(404);
    // Recheck a historical run across India midnight: fixes stop at resubmission,
    // both totals stop at acceptance (not at the second rejection).
    await db.execute(
      sql`update channel_rounds set submitted_at=case round when 2 then '2026-10-03T18:31:00Z'::timestamptz when 3 then '2026-10-08T18:29:00Z'::timestamptz end, verdict_at=case round when 1 then '2026-10-01T18:29:00Z'::timestamptz when 2 then '2026-10-05T18:31:00Z'::timestamptz when 3 then '2026-10-10T18:31:00Z'::timestamptz end where task_id=${qa.id}`,
    );
    const historical = await read();
    expect(
      historical.revisions.map((r: { fixDays: number; totalDays: number }) => [
        r.fixDays,
        r.totalDays,
      ]),
    ).toEqual([
      [3, 10],
      [2, 5],
    ]);
    expect(historical.reworkDays).toBe(10);
    // A viewer excluded from a private acceptance must not see its date or a fictitious running total.
    await db.execute(
      sql`update channel_rounds set verdict_audience_id=(select verdict_audience_id from channel_rounds where task_id=${qa.id} and round=1) where task_id=${qa.id} and round=3`,
    );
    const restricted = (await read('reg')).revisions.at(-1);
    expect(restricted).toMatchObject({
      acceptedAt: null,
      totalDays: null,
      decision: null,
      decidedAt: null,
    });
    expect((await detail()).tasks.some((t) => t.stepKey === 'container')).toBe(false);
  });

  it('requires every product and batch before releasing the order and retains each restricted COA', async () => {
    const h = await task('production_handover');
    const products = (await detail()).products;
    const batches = await Promise.all(
      [products[0]!, ...products].map(async (p, i) => ({
        productId: p.id,
        batchNo: `B-${i}`,
        manufacturer: 'Factory',
        expiry: '2029-02-28',
        packedKg: '12.5',
        quantity: '16',
        unit: 'boxes',
        coaText: `Release ${i}`,
        uploadId: (await upload('prod', 'COA', `batch-${i}.pdf`)).uploadId,
      })),
    );
    const submit = (rows: typeof batches) =>
      act('prod', h.id, { action: 'COMPLETE', batches: rows, comment: 'Phase 2 release note' });
    expect((await submit(batches.slice(0, 1))).statusCode).toBe(400);
    for (const field of Object.keys(batches[0]!) as (keyof (typeof batches)[number])[]) {
      const incomplete = batches.map((b, i) => (i === 1 ? { ...b, [field]: undefined } : b));
      expect((await submit(incomplete)).statusCode, field).toBe(400);
    }
    expect((await act('logi', h.id, { action: 'COMPLETE', batches })).statusCode).toBe(403);
    expect(
      (await submit(batches.map((b, i) => (i === 1 ? { ...b, batchNo: batches[0]!.batchNo } : b))))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await submit(
          batches.map((b, i) => (i === 1 ? { ...b, uploadId: batches[0]!.uploadId } : b)),
        )
      ).statusCode,
    ).toBe(400);

    expect((await submit(batches.map((b, i) => (i ? b : { ...b, coaText: '' })))).statusCode).toBe(
      400,
    );
    expect((await detail()).tasks.some((t) => t.stepKey === 'container')).toBe(false);
    const results = await Promise.all([submit(batches), submit(batches)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    const container = await task('container');
    expect(await incoming('logi', container.id)).toBe('Phase 2 release note');
    const hidden = await detail('logiMarketing');
    expect(hidden.tasks.find((t) => t.id === container.id)).toMatchObject({
      actions: ['SUBMIT'],
      incomingComment: null,
    });
    expect((await as.logiMarketing!.get(`/v1/orders/${orderId}/timeline`)).body).not.toContain(
      'Phase 2 release note',
    );
    for (const who of [
      'mkt',
      'logi',
      'admin',
      'head1',
      'piAppr',
      'reg',
      'creator',
      'otherMarketing',
    ]) {
      const response = await as[who]!.get('/v1/production-details');
      expect(response.statusCode).toBe(200);
      const rows = response.json();
      const allowed = ['mkt', 'logi'].includes(who);
      expect(rows).toHaveLength(allowed ? batches.length : 0);
      for (const batch of batches)
        if (allowed)
          expect(rows.find((r: { batchNo: string }) => r.batchNo === batch.batchNo)).toMatchObject({
            productId: batch.productId,
            coaText: batch.coaText,
            fileName: `batch-${batch.batchNo.slice(2)}.pdf`,
          });
    }
    const id = (await as.mkt!.get('/v1/production-details')).json()[0].documentId;
    expect((await as.reg!.get(`/v1/documents/${id}/file`)).statusCode).toBe(404);
    for (const who of ['mkt', 'logi', 'admin', 'head1', 'piAppr', 'prod'])
      expect((await as[who]!.get(`/v1/documents/${id}/file`)).statusCode).toBe(200);
    for (const who of ['creator', 'otherMarketing', 'acc', 'design'])
      expect((await as[who]!.get(`/v1/documents/${id}/file`)).statusCode).toBe(404);
    expect((await detail('mkt')).tasks.some((t) => t.stepKey === 'production_qa')).toBe(false);
    expect((await task('container')).holder?.team).toBe('LOGISTICS');
  });

  it('Phase 3: two separate loops, the payment check (restart on rejection, ANY gate), then sailing', async () => {
    const container = await task('container');
    expect((await act('logi', container.id, { action: 'SUBMIT' })).json().error).toBe(
      'COMMENT_REQUIRED',
    );
    await ok('logi', container.id, { action: 'SUBMIT', comment: '2 × 40ft HC' });
    await ok('mkt', container.id, { action: 'CONFIRM' });
    const invoice = await task('invoice');
    await ok('logi', invoice.id, { action: 'SUBMIT', uploads: [await upload('logi', 'INVOICE')] });
    await ok('mkt', invoice.id, { action: 'RETURN', comment: 'Wrong HS code' });
    expect((await detail()).phase3Tracker).toBeNull();
    await ok('logi', invoice.id, { action: 'SUBMIT', uploads: [await upload('logi', 'INVOICE')] });
    await ok('mkt', invoice.id, { action: 'CONFIRM' });
    const running = (await detail()).phase3Tracker;
    expect(running).toEqual({
      confirmedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      sailedOn: null,
    });
    for (const who of Object.keys(people)) {
      expect((await detail(who)).phase3Tracker).toEqual(running);
      expect((await as[who]!.get('/v1/orders')).json().items).toContainEqual(
        expect.objectContaining({ id: orderId, phase3Tracker: running }),
      );
    }
    const unrelated = new Client(app);
    await createEmployee(db, {
      name: 'Unrelated',
      email: 'unrelated@t.co',
      capabilities: ['MARKETING'],
    });
    await unrelated.login('unrelated@t.co');
    expect((await unrelated.get(`/v1/orders/${orderId}`)).statusCode).toBe(404);
    expect((await unrelated.get('/v1/orders')).json().items).not.toContainEqual(
      expect.objectContaining({ id: orderId }),
    );
    expect((await as.mkt!.get('/v1/work?tab=NAMED')).json().items).toContainEqual(
      expect.objectContaining({ orderId, phase3Tracker: running }),
    );
    await ok('mkt', (await task('balance_requested')).id, { action: 'LOG' });
    let pay = await task('payment_check');
    expect(pay.holder?.team).toBe('ACCOUNTS');
    const payment = {
      amount: '150000',
      currency: 'USD',
    };
    await ok('acc', pay.id, { action: 'APPROVE', payment });
    await ok('mkt', pay.id, { action: 'APPROVE' });
    await ok('payAppr', pay.id, { action: 'REJECT', comment: 'Short by 2,000' });
    pay = await task('payment_check');
    expect(pay).toMatchObject({ side: 'accounts', run: 2, holder: { team: 'ACCOUNTS' } });
    expect(await incoming('acc', pay.id)).toBe('Short by 2,000');
    await ok('acc', pay.id, { action: 'APPROVE', payment: { ...payment, amount: '2000' } });
    await ok('mkt', pay.id, { action: 'APPROVE' });
    await ok('payAppr', pay.id, { action: 'APPROVE' });
    // ANY: two Head Approvers approving at the same instant advance the chain exactly once
    const results = await Promise.all([
      act('head1', pay.id, { action: 'APPROVE' }),
      act('head2', pay.id, { action: 'APPROVE' }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect((await task('payment_check')).status).toBe('DONE');
    for (const who of ['head1', 'head2']) expect(await incoming(who, pay.id)).toBeNull();
    const chainEvents = (await as.admin!.get(`/v1/orders/${orderId}/timeline`))
      .json()
      .filter(
        (e: { type: string; stepKey: string }) =>
          e.type === 'CHAIN_APPROVED' && e.stepKey === 'payment_check',
      );
    expect(chainEvents).toHaveLength(1);
    expect((await task('sailed')).holder?.team).toBe('LOGISTICS');
    expect(await task('bol_requested').catch(() => null)).toBeNull();
  });

  it('a pinned v6 shipping order still takes a BL and all four historical approval stages', async () => {
    const { id } = (
      await db.execute<{ id: string }>(
        sql`insert into orders(ref,buyer_id,template_key,template_version,created_by) select 'LEGACY-BL',buyer_id,template_key,6,created_by from orders where id=${orderId} returning id`,
      )
    ).rows[0]!;
    await db.execute(
      sql`insert into order_slot_people(order_id,slot,employee_id,ordinal) select ${id},slot,employee_id,ordinal from buyer_slot_people where buyer_id=${ids.buyer}`,
    );
    const { id: taskId } = (
      await db.execute<{ id: string }>(
        sql`insert into tasks(order_id,step_key,phase,status,holder_team,opened_at) values (${id},'bol',3,'OPEN','LOGISTICS',now()) returning id`,
      )
    ).rows[0]!;
    await ok('logi', taskId, {
      action: 'COMPLETE',
      uploads: [await upload('logi', 'BOL', 'original.pdf')],
    });
    const legacy = async () => (await as.admin!.get(`/v1/orders/${id}`)).json() as OrderDetail;
    const approval = (await legacy()).tasks.find((t) => t.stepKey === 'bol_approval')!;
    expect(approval.holder?.team).toBe('ACCOUNTS');
    expect((await act('mkt', approval.id, { action: 'APPROVE' })).statusCode).toBe(409);
    for (const who of ['acc', 'mkt', 'bolAppr']) await ok(who, approval.id, { action: 'APPROVE' });
    expect(
      (
        await Promise.all(['head1', 'head2'].map((w) => act(w, approval.id, { action: 'APPROVE' })))
      ).map((r) => r.statusCode),
    ).toEqual([204, 204]);
    expect((await legacy()).tasks.find((t) => t.stepKey === 'bol_sent')?.status).toBe('OPEN');
  });

  it('after sailing: named draft sets, Marketing review, revision, send and delivery', async () => {
    await ok('logi', (await task('sailed')).id, { action: 'LOG' });
    const final = (await detail('mat')).phase3Tracker;
    expect(final?.sailedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as.logi!.get('/v1/work?tab=LOGISTICS')).json().items).toContainEqual(
      expect.objectContaining({ orderId, phase3Tracker: final }),
    );
    const tracking = await task('tracking');
    await ok('logi', tracking.id, {
      action: 'CHECKPOINT',
      shipmentStatus: 'IN_TRANSIT',
      comment: 'Left Nhava Sheva',
    });
    await onClock(afterMidnight, async () => {
      await coverAction('outsider', tracking.id, {
        action: 'CHECKPOINT',
        ...{ date: utcDay },
        shipmentStatus: 'DELAYED',
        comment: 'Port congestion, 3 days',
      });
      expect((await detail()).checkpoints).toContainEqual(
        expect.objectContaining({
          status: 'DELAYED',
          happenedOn: localDay(afterMidnight),
          loggedAt: afterMidnight.toISOString(),
        }),
      );
    });
    const request = await task('bol_requested');
    expect((await act('mkt', request.id, { action: 'LOG' })).statusCode).toBe(403);
    await onClock(afterMidnight, async () => {
      await ok('logi', request.id, { action: 'LOG', ...{ date: utcDay } });
      expect(await orderTimeline()).toContainEqual(
        expect.objectContaining({
          stepKey: 'bol_requested',
          type: 'LOGGED',
          at: afterMidnight.toISOString(),
          details: expect.objectContaining({ date: localDay(afterMidnight) }),
        }),
      );
    });
    const bol = await task('bol');
    const named = async (name: string, filename: string) => ({
      ...(await upload('logi', 'SHIPPING_DRAFT', filename)),
      documentName: name,
    });
    const empty = () => act('logi', bol.id, { action: 'COMPLETE', uploads: [] });
    expect((await empty()).statusCode).toBe(400);
    expect(
      (
        await act('logi', bol.id, {
          action: 'COMPLETE',
          uploads: [await upload('logi', 'SHIPPING_DRAFT')],
        })
      ).statusCode,
    ).toBe(400);
    const coverDraft = (await detail('piAppr')).tasks.find(
      (item) => item.id === bol.id,
    )!.coverToken!;
    expect(coverDraft).toBeTruthy();
    await coverAction('piAppr', bol.id, {
      action: 'COMPLETE',
      uploads: [
        {
          ...(await upload('piAppr', 'SHIPPING_DRAFT', 'scan-a.pdf')),
          documentName: 'Ocean manifest',
        },
        {
          ...(await upload('piAppr', 'SHIPPING_DRAFT', 'scan-b.pdf')),
          documentName: 'Packing declaration',
        },
      ],
    });
    let approval = await task('bol_approval');
    expect(approval.reviewDocs.map((d) => d.documentName).sort()).toEqual([
      'Ocean manifest',
      'Packing declaration',
    ]);
    for (const who of ['acc', 'bolAppr', 'head1', 'logi', 'logiMarketing', 'admin'])
      expect((await act(who, approval.id, { action: 'APPROVE' })).statusCode).toBe(403);
    await ok('mkt', approval.id, { action: 'REJECT', comment: 'Correct consignee' });
    expect(
      (await act('piAppr', bol.id, { action: 'COMPLETE', coverToken: coverDraft })).statusCode,
    ).toBe(409);
    expect((await empty()).statusCode).toBe(400);
    expect(
      (
        await act('logi', bol.id, {
          action: 'COMPLETE',
          uploads: [await named('Confidential manifest', 'draft.pdf')],
          privateTo: { teams: [], employeeIds: [ids.creator!] },
        })
      ).statusCode,
    ).toBe(400);
    await ok('logi', bol.id, {
      action: 'COMPLETE',
      uploads: [await named('Corrected manifest', 'scan-c.pdf')],
      privateTo: { teams: [], employeeIds: [ids.mkt!] },
    });
    approval = await task('bol_approval');
    const currentId = approval.reviewDocs[0]!.id;
    expect((await as.acc!.get(`/v1/documents/${currentId}/file`)).statusCode).toBe(404);
    expect((await as.mkt!.get(`/v1/documents/${currentId}/file`)).statusCode).toBe(200);
    expect((await detail('acc')).tasks.find((t) => t.id === approval.id)?.reviewDocs).toEqual([]);
    expect(approval.reviewDocs.map((d) => d.documentName)).toEqual(['Corrected manifest']);
    expect((await detail()).documents.filter((d) => d.kind === 'SHIPPING_DRAFT')).toHaveLength(3);
    await ok('mkt', approval.id, { action: 'APPROVE' });
    expect((await task('bol_approval')).status).toBe('DONE');
    await ok('logi', (await task('bol_sent')).id, { action: 'LOG' });
    expect((await detail()).status).toBe('NO_ACTION_NEEDED');
    // Updates still allowed while waiting for delivery
    await ok('logi', tracking.id, { action: 'CHECKPOINT', shipmentStatus: 'OUT_FOR_DELIVERY' });
    expect((await act('mkt', (await task('delivered')).id, { action: 'CLOSE' })).statusCode).toBe(
      403,
    );
    await ok('logi', (await task('delivered')).id, { action: 'CLOSE' });
    const d = await detail();
    expect(d.status).toBe('DONE');
    expect(d.tasks.find((t) => t.stepKey === 'tracking')!.status).toBe('DONE');
    expect(d.checkpoints.map((c) => c.status).sort()).toEqual([
      'DELAYED',
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
    ]);
    expect(d.tasks.filter((t) => t.status === 'OPEN')).toEqual([]);
    for (const who of ['mkt', 'logi']) {
      const rows = (await as[who]!.get('/v1/production-details')).json();
      expect(rows.map((r: { batchNo: string }) => r.batchNo).sort()).toEqual(['B-0', 'B-1', 'B-2']);
      expect((await as[who]!.get(`/v1/documents/${rows[0].documentId}/file`)).statusCode).toBe(200);
    }
  });

  it('returns visible history newest first for every dashboard role', async () => {
    for (const who of Object.keys(people)) {
      const response = await as[who]!.get(`/v1/orders/${orderId}/timeline`);
      expect(response.statusCode, who).toBe(200);
      const times = response.json<Array<{ at: string }>>().map((e) => Date.parse(e.at));
      expect(new Set(times).size, who).toBeGreaterThan(1);
      expect(
        times.every((at, i) => i === 0 || times[i - 1]! >= at),
        who,
      ).toBe(true);
    }
  });

  it('the timeline records everything with actor, role and comment, and is append-only', async () => {
    const events = (await as.admin!.get(`/v1/orders/${orderId}/timeline`)).json();
    const returned = events.filter((e: { type: string }) => e.type === 'RETURNED');
    expect(returned.length).toBe(5);
    expect(returned).toContainEqual(
      expect.objectContaining({
        actorName: 'mkt',
        actingAs: 'MARKETING',
        comment: 'Use 40ft containers',
      }),
    );
    await expect(
      db.execute(sql`delete from order_events where order_id = ${orderId}`),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });
    // Closed orders take no more actions
    const anyTask = (await detail()).tasks[0]!;
    expect((await act('creator', anyTask.id, { action: 'SUBMIT' })).statusCode).toBe(409);
  });
  it('refuses an ambiguous new CBM submission; legacy publication follows the accepted round, never latest upload', async () => {
    const res = await as.mkt!.post('/v1/orders', { buyerId: ids.buyer });
    expect(res.statusCode).toBe(201);
    const id = res.json().id as string;
    // Simulate an older pinned order before its first submission. No migration/backfill.
    await db.execute(sql`update orders set template_version=4 where id=${id}`);
    const view = async (who: string): Promise<OrderDetail> =>
      (await as[who]!.get(`/v1/orders/${id}`)).json();
    const loop = (await view('creator')).tasks.find((t) => t.stepKey === 'cbm')!;
    const a = await upload('creator', 'CBM', 'old.pdf');
    const b = await upload('creator', 'CBM', 'accepted.pdf');
    expect((await act('creator', loop.id, { action: 'SUBMIT', uploads: [a, b] })).statusCode).toBe(
      400,
    );
    await ok('creator', loop.id, { action: 'SUBMIT', uploads: [a] });
    await ok('mkt', loop.id, { action: 'RETURN', comment: 'Revise' });
    await ok('creator', loop.id, {
      action: 'SUBMIT',
      uploads: [b],
      comment: 'Private revision note',
      privateTo: { teams: ['DESIGN'], employeeIds: [] },
    });
    await ok('mkt', loop.id, { action: 'CONFIRM' });
    const confirmation = (await view('mkt')).tasks.find(
      (t) => t.stepKey === 'cbm_buyer_confirmed',
    )!;
    await ok('mkt', confirmation.id, { action: 'LOG' });
    const privileged = await view('creator');
    const accepted = privileged.documents.find((d) => d.fileName === 'accepted.pdf')!;
    const other = privileged.documents.find((d) => d.fileName === 'old.pdf')!;
    await db.execute(
      sql`update documents set uploaded_at=now()+interval '1 day' where id=${other.id}`,
    );
    const restricted = await view('acc');
    expect(restricted.templateVersion).toBe(4);
    expect(restricted.documents).toMatchObject([
      { id: accepted.id, isFinalCbm: true, privateTo: null, roundId: null, taskId: null },
    ]);
    expect((await as.acc!.get(`/v1/documents/${accepted.id}/file?mode=view`)).statusCode).toBe(200);
    expect(JSON.stringify(restricted)).not.toContain('Private revision note');
    expect((await as.acc!.get(`/v1/orders/${id}/timeline`)).body).not.toContain(
      'Private revision note',
    );
    // Simulate two legacy files linked to one accepted round: neither gets published.
    await db.execute(sql`update documents set round_id=${accepted.roundId} where id=${other.id}`);
    expect((await view('acc')).documents).toEqual([]);
    expect((await as.acc!.get(`/v1/documents/${accepted.id}/file`)).statusCode).toBe(404);
    expect((await view('creator')).documents).toHaveLength(2);
    await db.execute(sql`update documents set round_id=null where round_id=${accepted.roundId}`);
    expect((await view('acc')).documents).toEqual([]);
    expect((await as.acc!.get(`/v1/documents/${accepted.id}/file`)).statusCode).toBe(404);
  });
});

/** D26: one person in several roles on the same order acts separately in each role. */
describe.skipIf(!TEST_DB_URL)('one person, several roles on one order', () => {
  let db: Db;
  let end: () => Promise<void>;
  let app: Awaited<ReturnType<typeof testApp>>;
  const storage = new MemoryStorage();
  let solo: Client;
  let soloId: string;

  beforeAll(async () => {
    const setup = await setupTestDb();
    db = setup.db;
    end = () => setup.pool.end();
    app = await testApp(db, {}, storage);
    await resetDb(db);
    await createEmployee(db, { name: 'admin', email: 'admin@t.co', capabilities: ['ADMIN'] });
    soloId = await createEmployee(db, {
      name: 'solo',
      email: 'solo@t.co',
      capabilities: ['MARKETING', 'CREATOR', 'APPROVER', 'HEAD_APPROVER'],
    });
    solo = await new Client(app).login('solo@t.co');
  });
  afterAll(async () => {
    await app.close();
    await end();
  });

  it('Marketing, Creator, Approver and Head Approver: each stage needs its own action', async () => {
    const admin = await new Client(app).login('admin@t.co');
    const all = [soloId];
    const buyer = await admin.post('/v1/buyers', {
      name: 'Solo Co',
      slots: [
        'MARKETING',
        'CREATOR',
        'PI_APPROVER',
        'PI_HEAD',
        'PAY_APPROVER',
        'PAY_HEAD',
        'BOL_APPROVER',
        'BOL_HEAD',
      ].map((slot) => ({ slot, employeeIds: all })),
    });
    expect(buyer.statusCode, buyer.body).toBe(201);
    const created = await solo.post('/v1/orders', { buyerId: buyer.json().id });
    expect(created.statusCode, created.body).toBe(201);
    const orderId = created.json().id as string;
    const task = async (stepKey: string) =>
      ((await solo.get(`/v1/orders/${orderId}`)).json() as OrderDetail).tasks.find(
        (t) => t.stepKey === stepKey,
      )!;
    const ok = async (taskId: string, body: TaskActionRequest) => {
      const res = await solo.post(`/v1/tasks/${taskId}/actions`, body);
      expect(res.statusCode, res.body).toBe(204);
    };
    async function upload(kind: DocKind) {
      const res = await solo.post('/v1/uploads/presign', {
        fileName: `${kind}.pdf`,
        contentType: PDF,
        size: pdf.length,
      });
      const { uploadId } = res.json();
      const { rows } = await db.execute<{ object_key: string }>(
        sql`select object_key from uploads where id = ${uploadId}`,
      );
      storage.upload(rows[0]!.object_key, pdf, PDF);
      return { uploadId, kind };
    }

    // As Creator, then as Marketing, on the same loop
    let cbm = await task('cbm');
    expect(cbm.actions).toEqual(['SUBMIT']);
    await ok(cbm.id, { action: 'SUBMIT', uploads: [await upload('CBM')] });
    cbm = await task('cbm');
    expect(cbm.actions).toEqual(['CONFIRM', 'RETURN']);
    await ok(cbm.id, { action: 'CONFIRM' });
    await ok((await task('cbm_buyer_confirmed')).id, {
      action: 'LOG',
    });
    await ok((await task('pi')).id, {
      action: 'COMPLETE',
      products: ['Prod A'],
      uploads: [await upload('PI_FULL')],
    });

    // The PI chain: one approval per stage, never one click for several
    for (const stage of ['marketing', 'approver', 'head']) {
      const chain = await task('pi_approval');
      expect(chain).toMatchObject({ status: 'OPEN', side: stage });
      expect(chain.actions).toEqual(['APPROVE', 'REJECT']);
      await ok(chain.id, { action: 'APPROVE' });
    }
    expect((await task('pi_approval')).status).toBe('DONE');

    const events = (await solo.get(`/v1/orders/${orderId}/timeline`)).json() as Array<{
      type: string;
      actingAs: string;
    }>;
    expect(events.filter((e) => e.type === 'APPROVED').map((e) => e.actingAs)).toEqual([
      'PI_HEAD',
      'PI_APPROVER',
      'MARKETING',
    ]);
  });
});
