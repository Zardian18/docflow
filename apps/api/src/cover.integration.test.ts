import type { OrderDetail, OrderEvent, WorkResponse } from '@docflow/shared';
import { sql } from 'drizzle-orm';
import { MemoryStorage } from './storage/memory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createEmployee, resetDb, setupTestDb, TEST_DB_URL, testApp } from './test-db.js';

const people = {
  admin: 'ADMIN',
  marketing: 'MARKETING',
  creator: 'CREATOR',
  approver: 'APPROVER',
  formerHead: 'HEAD_APPROVER',
} as const;

describe.skipIf(!TEST_DB_URL)('D36 optional operational cover', () => {
  let setup: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof testApp>>;
  const clients = {} as Record<keyof typeof people, Client>;
  let buyerId: string;
  const storage = new MemoryStorage();

  beforeAll(async () => {
    setup = await setupTestDb();
    await resetDb(setup.db);
    app = await testApp(setup.db, {}, storage);
    const ids = {} as Record<keyof typeof people, string>;
    for (const key of Object.keys(people) as (keyof typeof people)[]) {
      const email = `${key.toLowerCase()}@cover.test`;
      ids[key] = await createEmployee(setup.db, { name: key, email, capabilities: [people[key]] });
      clients[key] = await new Client(app).login(email);
    }
    const buyer = await clients.admin.post('/v1/buyers', {
      name: 'Cover buyer',
      code: 'COV',
      slots: [
        { slot: 'MARKETING', employeeIds: [ids.marketing] },
        { slot: 'CREATOR', employeeIds: [ids.creator] },
        { slot: 'PI_APPROVER', employeeIds: [ids.approver] },
        { slot: 'PI_HEAD', employeeIds: [ids.formerHead] },
        { slot: 'PAY_APPROVER', employeeIds: [ids.approver] },
        { slot: 'PAY_HEAD', employeeIds: [ids.formerHead] },
      ],
    });
    expect(buyer.statusCode, buyer.body).toBe(201);
    buyerId = buyer.json().id;
  });

  afterAll(async () => {
    await app?.close();
    await setup?.pool.end();
  });

  async function createOrder() {
    const res = await clients.marketing.post('/v1/orders', { buyerId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  }
  const detail = async (who: keyof typeof people, id: string) =>
    (await clients[who].get(`/v1/orders/${id}`)).json<OrderDetail>();
  const cbmFor = async (who: keyof typeof people, id: string) =>
    (await detail(who, id)).tasks.find((t) => t.stepKey === 'cbm')!;
  async function upload(who: keyof typeof people) {
    const contentType = 'application/pdf';
    const body = Buffer.from('%PDF-1.7\noperational-cover');
    const response = await clients[who].post('/v1/uploads/presign', {
      fileName: 'cbm.pdf',
      contentType,
      size: body.length,
    });
    expect(response.statusCode, response.body).toBe(200);
    const { uploadId } = response.json();
    const {
      rows: [file],
    } = await setup.db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id=${uploadId}`,
    );
    storage.upload(file!.object_key, body, contentType);
    return { uploadId, kind: 'CBM' };
  }

  it('covers the assigned Creator with its own audit identity and the original Marketing handoff', async () => {
    const created = await clients.marketing.post('/v1/orders', { buyerId });
    expect(created.statusCode, created.body).toBe(201);
    const url = `/v1/orders/${created.json().id}`;
    const detail = (await clients.approver.get(url)).json<OrderDetail>();
    const cbm = detail.tasks.find((t) => t.stepKey === 'cbm')!;
    expect(cbm.holder).toMatchObject({ slot: 'CREATOR', people: ['creator'] });
    expect(cbm.actions).toEqual(['SUBMIT']);
    const token = cbm.coverToken!;
    expect(token).toBeTruthy();
    const {
      rows: [aged],
    } = await setup.db.execute<{ id: string }>(sql`
      update holder_intervals set started_at=now()-interval '6 days'
      where task_id=${cbm.id} and ended_at is null returning id
    `);
    const cover = (await clients.approver.get('/v1/work?tab=COVER')).json<WorkResponse>();
    expect(
      (await clients.approver.post(`/v1/work/reminders/${aged!.id}/dismiss`, {})).statusCode,
    ).toBe(404);
    expect((await clients.creator.get('/v1/work')).json<WorkResponse>().reminders).toMatchObject([
      { id: aged!.id },
    ]);
    expect(cover.items).toEqual([expect.objectContaining({ taskId: cbm.id, cover: true })]);
    expect(cover.assignmentIds).toEqual([]);
    expect(cover.reminders).toEqual([]);
    const endpoint = `/v1/tasks/${cbm.id}/actions`;
    const attempted = await clients.approver.post(endpoint, { action: 'SUBMIT', comment: 'Cover' });
    expect(attempted.statusCode).toBe(409);
    const denied = await clients.admin.post(endpoint, {
      action: 'SUBMIT',
      comment: 'No',
      coverToken: token,
    });
    expect(denied.statusCode).toBe(403);
    const creatorUpload = await upload('creator');
    const stolen = await clients.approver.post(endpoint, {
      action: 'SUBMIT',
      coverToken: token,
      uploads: [creatorUpload],
    });
    expect(stolen.statusCode).toBe(400);
    const submitted = await clients.approver.post(endpoint, {
      action: 'SUBMIT',
      coverToken: token,
      uploads: [await upload('approver')],
      comment: 'Cover handoff',
    });
    expect(submitted.statusCode, submitted.body).toBe(204);
    expect((await clients.creator.get('/v1/work')).json<WorkResponse>().items).toEqual([]);
    expect(await cbmFor('marketing', detail.id)).toMatchObject({
      holder: { slot: 'MARKETING' },
      actions: ['CONFIRM', 'RETURN'],
      coverToken: null,
      incomingComment: 'Cover handoff',
    });
    const history = (await clients.admin.get(`${url}/timeline`)).json<OrderEvent[]>();
    expect(history).toContainEqual(
      expect.objectContaining({
        taskId: cbm.id,
        actorName: 'approver',
        actingAs: 'CREATOR',
        type: 'SUBMITTED',
      }),
    );
  });
  it('recognizes former Heads as the same role and uses distinct v8 stages without changing v7', async () => {
    const id = await createOrder();
    expect((await detail('approver', id)).templateVersion).toBe(10);
    const me = await clients.formerHead.get('/v1/auth/me');
    expect(me.json().capabilities).toEqual(['APPROVER']);
    const pick = await clients.marketing.get('/v1/lookups/people?capability=APPROVER');
    expect(pick.json()).toContainEqual(expect.objectContaining({ name: 'formerHead' }));
    expect((await cbmFor('formerHead', id)).coverToken).toBeTruthy();
  });

  it('invalidates a cover form when Admin replaces the named assignee in the same slot', async () => {
    const id = await createOrder();
    const url = `/v1/orders/${id}`;
    const cbm = await cbmFor('approver', id);
    const fromEmployeeId = (await detail('admin', id)).slots.find((s) => s.slot === 'CREATOR')!
      .people[0]!.id;
    const toEmployeeId = await createEmployee(setup.db, {
      name: 'Replacement Creator',
      email: 'replacement@cover.test',
      capabilities: ['CREATOR'],
    });
    const replaced = await clients.admin.post(`${url}/replace-person`, {
      slot: 'CREATOR',
      fromEmployeeId,
      toEmployeeId,
      reason: 'Permanent replacement',
    });
    expect(replaced.statusCode, replaced.body).toBe(204);
    const refreshed = await cbmFor('approver', id);
    expect(refreshed).toMatchObject({
      id: cbm.id,
      side: cbm.side,
      run: cbm.run,
      waitingSince: cbm.waitingSince,
    });
    expect(refreshed.coverToken).not.toBe(cbm.coverToken);
    const stale = await clients.approver.post(`/v1/tasks/${cbm.id}/actions`, {
      action: 'SUBMIT',
      coverToken: cbm.coverToken,
    });
    expect(stale.statusCode, stale.body).toBe(409);
  });

  it('rejects same-side stale forms and clears exactly one competing Marketing assignment', async () => {
    const id = await createOrder();
    const creator = await cbmFor('creator', id);
    const endpoint = `/v1/tasks/${creator.id}/actions`;
    const submit = async () => {
      const res = await clients.creator.post(endpoint, {
        action: 'SUBMIT',
        uploads: [await upload('creator')],
      });
      expect(res.statusCode, res.body).toBe(204);
    };
    await submit();
    const initial = (await cbmFor('approver', id)).coverToken!;
    expect(initial).toBeTruthy();
    const returned = await clients.marketing.post(endpoint, {
      action: 'RETURN',
      comment: 'Revise',
    });
    expect(returned.statusCode, returned.body).toBe(204);
    const verifyStale = async () => {
      const stale = await clients.approver.post(endpoint, {
        action: 'CONFIRM',
        coverToken: initial,
      });
      expect(stale.statusCode, stale.body).toBe(409);
    };
    await verifyStale();
    await submit();
    await verifyStale();
    const fresh = (await cbmFor('approver', id)).coverToken!;
    expect(fresh).not.toBe(initial);
    const results = await Promise.all([
      clients.marketing.post(endpoint, { action: 'CONFIRM', comment: 'Marketing' }),
      clients.approver.post(endpoint, { action: 'CONFIRM', comment: 'Cover', coverToken: fresh }),
    ]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([204, 409]);
    const next = (await detail('marketing', id)).tasks.find(
      (t) => t.stepKey === 'cbm_buyer_confirmed',
    );
    expect(next).toMatchObject({ actions: ['LOG'] });
    const history = (await clients.admin.get(`/v1/orders/${id}/timeline`)).json<OrderEvent[]>();
    expect(history.filter((x) => x.taskId === creator.id && x.type === 'CONFIRMED')).toHaveLength(
      1,
    );
  });
});
