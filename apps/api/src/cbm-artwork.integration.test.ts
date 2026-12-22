import type { OrderDetail } from '@docflow/shared';
import { sql } from 'drizzle-orm';
import { MemoryStorage } from './storage/memory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createEmployee, resetDb, setupTestDb, TEST_DB_URL, testApp } from './test-db.js';

const people = {
  admin: 'ADMIN',
  other: 'CREATOR',
  design: 'DESIGN',
  regulation: 'REGULATION',
  marketing: 'MARKETING',
  creator: 'CREATOR',
  approver: 'APPROVER',
  formerHead: 'HEAD_APPROVER',
} as const;

describe.skipIf(!TEST_DB_URL)('Phase 1 artwork', () => {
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
      ids[key] = await createEmployee(setup.db, {
        name: key,
        email,
        ...(key === 'design' || key === 'regulation'
          ? { teams: [key === 'design' ? 'DESIGN' : 'REGULATION'] }
          : { capabilities: [people[key] as 'CREATOR'] }),
      });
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

  it('rejects a stale preparation form after Marketing returns CBM and refuses invalid submissions atomically', async () => {
    const id = await createOrder(),
      url = `/v1/orders/${id}/artwork`;
    const task = await cbmFor('creator', id);
    const action = `/v1/tasks/${task.id}/actions`;
    expect(
      (
        await clients.creator.post(action, {
          action: 'SUBMIT',
          uploads: [await upload('creator'), await upload('creator')],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await clients.creator.post(action, { action: 'SUBMIT', uploads: [await upload('creator')] }))
        .statusCode,
    ).toBe(204);
    expect(
      (await clients.marketing.post(action, { action: 'RETURN', comment: 'Revise CBM' }))
        .statusCode,
    ).toBe(204);
    const req = { productName: 'Draft', brief: 'Confidential', preparation: task.waitingSince };
    expect((await clients.creator.post(url, req)).statusCode).toBe(409);
    const current = await cbmFor('creator', id);
    const created = await clients.creator.post(url, { ...req, preparation: current.waitingSince });
    expect(created.statusCode).toBe(201);
    const submit = `${url}/${created.json().id}/actions`;
    const pdf = await upload('design');
    for (const files of [
      [],
      [{ uploadId: pdf.uploadId, documentName: ' ' }],
      [{ uploadId: (await upload('creator')).uploadId, documentName: 'Wrong uploader' }],
    ])
      expect(
        (await clients.design.post(submit, { action: 'SUBMIT', revision: 1, files })).statusCode,
      ).toBe(400);
    expect((await clients.creator.get(url)).json()[0].revision).toBe(1);
    const body = {
      action: 'SUBMIT',
      revision: 1,
      files: [{ uploadId: pdf.uploadId, documentName: 'Verified label' }],
    };
    const statuses = await Promise.all([
      clients.design.post(submit, body),
      clients.design.post(submit, body),
    ]);
    expect(statuses.map((r) => r.statusCode).sort()).toEqual([204, 409]);
  });
  it('takes any file type for artwork, download-only when unusual; v8 orders cannot acquire artwork', async () => {
    const id = await createOrder(),
      url = `/v1/orders/${id}/artwork`;
    const req = {
      preparation: (await cbmFor('creator', id)).waitingSince,
      productName: 'Bottle',
      brief: 'New brand',
    };
    const r = await clients.creator.post(url, req);
    expect(r.statusCode).toBe(201);
    const OTHER = 'application/octet-stream';
    const files = [];
    const wanted = [
      ['image.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'],
      ['label.ai', OTHER, Buffer.from('%!PS-Adobe'), OTHER],
      ['page.html', OTHER, Buffer.from('<script>alert(1)</script>'), OTHER],
      // Named PDF but isn't one: kept, but never opened as a PDF
      ['fake.pdf', 'application/pdf', Buffer.from('not a document'), OTHER],
    ] as const;
    for (const [fileName, contentType, bytes] of wanted) {
      const ticket = await clients.design.post('/v1/uploads/presign', {
        fileName,
        contentType,
        size: bytes.length,
      });
      expect(ticket.statusCode, ticket.body).toBe(200);
      const { uploadId } = ticket.json();
      const {
        rows: [f],
      } = await setup.db.execute<{ object_key: string }>(
        sql`select object_key from uploads where id=${uploadId}`,
      );
      storage.upload(f!.object_key, bytes, contentType);
      files.push({ uploadId, documentName: fileName });
    }
    const sent = await clients.design.post(`${url}/${r.json().id}/actions`, {
      action: 'SUBMIT',
      revision: 1,
      files,
    });
    expect(sent.statusCode, sent.body).toBe(204);
    const saved = (await clients.creator.get(url)).json()[0].files as {
      id: string;
      fileName: string;
      fileMime: string;
    }[];
    for (const [fileName, , , mime] of wanted) {
      const f = saved.find((x) => x.fileName === fileName)!;
      expect(f.fileMime).toBe(mime);
      const link = await clients.creator.get(`${url}/${r.json().id}/files/${f.id}?mode=view`);
      expect(new URL(link.json().url).searchParams.get('disposition')).toBe(
        mime === OTHER ? 'attachment' : 'inline',
      );
    }
    const listed = (await detail('creator', id)).artworkFiles;
    expect(listed.find((f) => f.fileName === 'label.ai')?.fileMime).toBe(OTHER);

    // Other documents keep to the known types
    const strict = await createOrder();
    const odd = await clients.creator.post('/v1/uploads/presign', {
      fileName: 'cbm.ai',
      contentType: OTHER,
      size: 3,
    });
    const refused = await clients.creator.post(
      `/v1/tasks/${(await cbmFor('creator', strict)).id}/actions`,
      { action: 'SUBMIT', uploads: [{ uploadId: odd.json().uploadId, kind: 'CBM' }] },
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('FILE_TYPE_NOT_ALLOWED');
    const legacy = await createOrder();
    await setup.db.execute(sql`update orders set template_version=8 where id=${legacy}`);
    expect(
      (
        await clients.creator.post(`/v1/orders/${legacy}/artwork`, {
          ...req,
          preparation: (await cbmFor('creator', legacy)).waitingSince,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await clients.creator.post(`/v1/tasks/${(await cbmFor('creator', legacy)).id}/actions`, {
          action: 'SUBMIT',
          uploads: [await upload('creator')],
        })
      ).statusCode,
    ).toBe(204);
  });
  it('keeps regulation out and separates optional operational cover from oversight', async () => {
    const id = await createOrder(),
      url = `/v1/orders/${id}/artwork`;
    const r = (
      await clients.creator.post(url, {
        preparation: (await cbmFor('creator', id)).waitingSince,
        productName: 'Pre-release sample',
        brief: 'unreleased',
      })
    ).json();
    expect((await clients.regulation.get(url)).statusCode).toBe(404);
    const action = `${url}/${r.id}/actions`;
    const approver = (await clients.approver.get(url)).json()[0];
    expect(approver.actions).toEqual([]);
    expect(approver.coverActions).toContain('ASK');
    expect(
      (await clients.approver.post(action, { action: 'ASK', revision: 1, comment: 'Clarify' }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await clients.approver.post(action, {
          action: 'ASK',
          revision: 1,
          coverToken: approver.coverToken,
          comment: 'Clarify',
        })
      ).statusCode,
    ).toBe(204);
    const event = (await clients.creator.get(`${url}`)).json()[0].history.at(-1);
    expect(event.actor).toBe('approver');
    expect(event.details.action).toBe('ASK');
  });
  it('lists only the current artwork assignment and races creation against CBM handoff', async () => {
    const id = await createOrder();
    const url = `/v1/orders/${id}/artwork`;
    const task = await cbmFor('creator', id);
    const input = { action: 'SUBMIT', uploads: [await upload('creator')] };
    const [created, sent] = await Promise.all([
      clients.creator.post(url, {
        preparation: task.waitingSince,
        productName: 'Race bottle',
        brief: 'Secret ink',
      }),
      clients.creator.post(`/v1/tasks/${task.id}/actions`, input),
    ]);
    expect([
      [201, 409],
      [409, 204],
    ]).toContainEqual([created.statusCode, sent.statusCode]);
    const next = await createOrder();
    await clients.creator.post(`/v1/orders/${next}/artwork`, {
      preparation: (await cbmFor('creator', next)).waitingSince,
      productName: 'Dashboard bottle',
      brief: 'Task only',
    });
    const queue = '/v1/work';
    const view = await clients.design.get(queue);
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json().items.find((w: { orderId: string }) => w.orderId === next)).toMatchObject({
      title: 'Artwork requested',
      productName: 'Dashboard bottle',
      as: { team: 'DESIGN' },
      // The order is still closed to them, its buyer included
      buyerName: '',
      documents: [],
    });
    expect(view.body).not.toContain('Cover buyer');
    expect(view.json().tabs.find((t: { tab: string }) => t.tab === 'DESIGN').count).toBeGreaterThan(
      0,
    );
    const cover = (await clients.approver.get('/v1/work?tab=COVER')).json().items;
    expect(
      cover.find(
        (w: { orderId: string; title: string }) =>
          w.orderId === next && w.title === 'Artwork requested',
      ),
    ).toMatchObject({ cover: true, buyerName: 'Cover buyer' });
    for (const role of ['admin', 'marketing', 'other', 'regulation'] as const)
      expect((await clients[role].get(queue)).body).not.toContain(next);
    expect((await clients.design.get(`/v1/orders/${next}`)).statusCode).toBe(404);
  });
  it('routes clarification and two independent revisions, and rejects stale reviews', async () => {
    const id = await createOrder();
    const url = `/v1/orders/${id}/artwork`;
    const request = async (productName: string) =>
      (
        await clients.creator.post(url, {
          preparation: (await cbmFor('creator', id)).waitingSince,
          productName,
          brief: 'Make a label',
        })
      ).json().id as string;
    const a = await request('Bottle'),
      b = await request('Carton');
    const step = async (
      who: keyof typeof people,
      rid: string,
      revision: number,
      action: string,
      extra: Record<string, unknown> = {},
      code = 204,
    ) => {
      const r = await clients[who].post(`${url}/${rid}/actions`, { revision, action, ...extra });
      expect(r.statusCode, r.body).toBe(code);
    };
    const file = async (documentName: string) => ({
      uploadId: (await upload('design')).uploadId,
      documentName,
    });
    await step('design', a, 1, 'ASK', { comment: 'Which color?' });
    await step('creator', a, 2, 'ANSWER', { comment: 'Blue' });
    await step('design', a, 3, 'SUBMIT', { files: [await file('Front'), await file('Back')] });
    // Straight back to the Creator: Regulation has no part in Phase 1, before or after (D53)
    await step('regulation', a, 4, 'RETURN', { comment: 'Missing warning' }, 404);
    expect((await clients.regulation.get(url)).statusCode).toBe(404);
    expect((await clients.regulation.get('/v1/work')).body).not.toContain(id);
    await step('creator', a, 4, 'RETURN', { comment: 'Missing warning' });
    await step('design', a, 5, 'SUBMIT', { files: [await file('Corrected label')] });
    await step('creator', a, 4, 'RETURN', { comment: 'Old page' }, 409);
    await step('creator', a, 6, 'RETURN', { comment: 'Larger type' });
    await step('design', a, 7, 'SUBMIT', { files: [await file('Large label')] });
    const task = await cbmFor('creator', id);
    const submit = async () =>
      clients.creator.post(`/v1/tasks/${task.id}/actions`, {
        action: 'SUBMIT',
        uploads: [await upload('creator')],
      });
    expect((await submit()).statusCode).toBe(409);
    await step('design', b, 1, 'SUBMIT', { files: [await file('Carton')] });
    const rows = (await clients.creator.get(url)).json();
    expect(
      rows
        .find((r: { id: string }) => r.id === a)
        .files.map((f: { version: number }) => f.version)
        .sort(),
    ).toEqual([1, 1, 2, 3]);
    const fileId = rows.find((r: { id: string }) => r.id === a).files[0].id;
    const fileUrl = `${url}/${a}/files/${fileId}`;
    expect((await clients.approver.get(fileUrl)).statusCode).toBe(200);
    // Plain link, viewable or saved, like other documents; no special header needed (D44)
    const view = (await clients.creator.get(`${fileUrl}?mode=view`)).json();
    expect(view.url).toMatch(/^https?:/);
    expect(view.headers).toBeUndefined();
    // The order's Documents panel lists every submitted PDF, by name and set, for the same people
    for (const who of ['creator', 'approver'] as const) {
      const listed = (await clients[who].get(`/v1/orders/${id}`)).json().artworkFiles;
      expect(listed.map((f: { id: string }) => f.id)).toContain(fileId);
      expect(listed.length).toBe(4 + 1);
      expect(listed[0]).toMatchObject({ requestId: a, setNumber: 1 });
      expect(typeof listed[0].documentName).toBe('string');
    }
    for (const who of ['admin', 'marketing', 'other'] as const)
      expect((await clients[who].get(`/v1/orders/${id}`)).json().artworkFiles ?? []).toEqual([]);
    for (const who of ['admin', 'marketing', 'other'] as const)
      expect((await clients[who].get(fileUrl)).statusCode).toBe(404);
    expect((await clients.creator.get(`${url}/${b}/files/${fileId}`)).statusCode).toBe(404);
    expect((await submit()).statusCode).toBe(204);
    const settled = (await clients.creator.get(url)).json();
    expect(settled.map((r: { state: string }) => r.state)).toEqual(['ACCEPTED', 'ACCEPTED']);
    expect(settled.flatMap((r: { actions: string[] }) => r.actions)).toEqual([]);
  });
  it('gives Design the Creator’s documents with the request, and nothing else of the order (D49)', async () => {
    const brief = await clients.marketing.post('/v1/orders', {
      buyerId,
      notes: 'Marketing note',
      uploadId: (await upload('marketing')).uploadId,
    });
    const id = brief.json().id as string;
    const url = `/v1/orders/${id}/artwork`;
    const body = {
      preparation: (await cbmFor('creator', id)).waitingSince,
      productName: 'Referenced bottle',
      brief: 'See the attached files',
    };
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ticket = await clients.creator.post('/v1/uploads/presign', {
      fileName: 'photo.png',
      contentType: 'image/png',
      size: png.length,
    });
    const image = ticket.json().uploadId as string;
    const { rows } = await setup.db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id=${image}`,
    );
    storage.upload(rows[0]!.object_key, png, 'image/png');
    // Someone else's upload is refused, and nothing is created
    const foreign = [(await upload('design')).uploadId];
    expect((await clients.creator.post(url, { ...body, uploadIds: foreign })).statusCode).toBe(400);
    expect((await clients.creator.get(url)).json()).toEqual([]);
    const created = await clients.creator.post(url, {
      ...body,
      uploadIds: [(await upload('creator')).uploadId, image],
    });
    expect(created.statusCode, created.body).toBe(201);
    const requestId = created.json().id as string;

    const [seen] = (await clients.design.get(url)).json();
    expect(
      seen.files.map((f: { fileName: string; version: number }) => [f.fileName, f.version]).sort(),
    ).toEqual([
      ['cbm.pdf', 0],
      ['photo.png', 0],
    ]);
    for (const f of seen.files)
      expect((await clients.design.get(`${url}/${requestId}/files/${f.id}`)).statusCode).toBe(200);
    const fileUrl = `${url}/${requestId}/files/${seen.files[0].id}`;
    for (const who of ['admin', 'marketing', 'other', 'regulation'] as const)
      expect((await clients[who].get(fileUrl)).statusCode).toBe(404);

    // Marketing's document and note, the order and its history stay closed to Design
    const marketingDoc = (await detail('creator', id)).documents.find(
      (d) => d.kind === 'ORDER_BRIEF',
    )!;
    expect((await clients.design.get(`/v1/documents/${marketingDoc.id}/file`)).statusCode).toBe(
      404,
    );
    expect((await clients.design.get(`/v1/orders/${id}`)).statusCode).toBe(404);
    expect((await clients.design.get(`/v1/orders/${id}/timeline`)).statusCode).toBe(404);
    expect((await clients.design.get(url)).body).not.toContain('Marketing note');
    // Nor through any list, search or dashboard
    for (const path of ['/v1/work', '/v1/work?tab=COVER', '/v1/orders'])
      for (const secret of [marketingDoc.id, 'Marketing note'])
        expect((await clients.design.get(path)).body).not.toContain(secret);
    expect((await clients.design.get('/v1/orders')).json().total).toBe(0);

    // Design answers with several documents; the set is numbered from 1 as before
    const files = [
      { uploadId: (await upload('design')).uploadId, documentName: 'Front' },
      { uploadId: (await upload('design')).uploadId, documentName: 'Back' },
    ];
    expect(
      (
        await clients.design.post(`${url}/${requestId}/actions`, {
          action: 'SUBMIT',
          revision: 1,
          files,
        })
      ).statusCode,
    ).toBe(204);
    expect((await clients.regulation.get(fileUrl)).statusCode).toBe(404);
    const listed = (await detail('creator', id)).artworkFiles;
    expect(listed.map((f) => [f.documentName, f.setNumber])).toEqual([
      ['Back', 1],
      ['Front', 1],
    ]);
  });
  it('tracks who has the artwork, for everyone who sees the order, without its content (D51)', async () => {
    const id = await createOrder();
    const url = `/v1/orders/${id}/artwork`;
    const preparation = (await cbmFor('creator', id)).waitingSince;
    // Only the title is needed
    expect((await clients.creator.post(url, { preparation, productName: ' ' })).statusCode).toBe(
      400,
    );
    const created = await clients.creator.post(url, { preparation, productName: 'Hidden title' });
    expect(created.statusCode, created.body).toBe(201);
    const rid = created.json().id as string;
    let revision = 1;
    const step = async (who: keyof typeof people, action: string, extra: object = {}) => {
      const r = await clients[who].post(`${url}/${rid}/actions`, {
        action,
        revision: revision++,
        ...extra,
      });
      expect(r.statusCode, r.body).toBe(204);
    };
    const seen = async (state: string) => {
      for (const who of ['admin', 'marketing', 'creator', 'approver'] as const) {
        const d = await detail(who, id);
        const task = d.tasks.find((t) => t.stepKey === 'cbm')!;
        expect(task.artwork).toMatchObject([{ state, count: 1 }]);
        expect(d.artwork).toEqual(task.artwork);
        expect(d.current).toEqual([]);
        const list = (await clients[who].get('/v1/orders?pageSize=100')).json().items;
        const row = list.find((o: { id: string }) => o.id === id);
        expect(row.artwork).toEqual(task.artwork);
        expect(row.current).toEqual([]);
      }
      expect((await clients.marketing.get(`/v1/orders/${id}`)).body).not.toContain('Hidden title');
      return (await cbmFor('marketing', id)).artwork[0]!.since;
    };
    const first = await seen('DESIGN');
    const mine = (await clients.creator.get('/v1/work')).json().items;
    expect(mine.find((w: { orderId: string }) => w.orderId === id).artwork).toMatchObject([
      { state: 'DESIGN' },
    ]);
    await step('design', 'ASK', { comment: 'Which size?' });
    await seen('CLARIFY');
    await step('creator', 'ANSWER', { comment: '3x10' });
    // Design's clock starts again when it comes back to them
    expect((await seen('DESIGN')) > first).toBe(true);
    const file = { uploadId: (await upload('design')).uploadId, documentName: 'Label' };
    await step('design', 'SUBMIT', { files: [file] });
    const back = await cbmFor('marketing', id);
    expect(back.artwork).toEqual([]);
    expect(back.holder?.slot).toBe('CREATOR');
    expect(back.backSince! > first).toBe(true);
    // The form token for further requests is still the Creator's own assignment
    expect(back.waitingSince).toBe(preparation);
    expect((await detail('marketing', id)).current).toEqual(['CBM']);
    // Tracking gives Design nothing it didn't have
    expect((await clients.design.get(`/v1/orders/${id}`)).statusCode).toBe(404);
  });
  it('blocks CBM submission for an explicit request without granting early order access', async () => {
    const id = await createOrder();
    const url = `/v1/orders/${id}/artwork`;
    const create = await clients.creator.post(url, {
      preparation: (await cbmFor('creator', id)).waitingSince,
      productName: 'New bottle',
      brief: 'Blue glass',
    });
    expect(create.statusCode, create.body).toBe(201);
    for (const role of ['admin', 'marketing', 'other'] as const) {
      expect((await clients[role].get(url)).statusCode).toBe(404);
      expect((await clients[role].get(`/v1/orders/${id}/timeline`)).body).not.toContain(
        'Blue glass',
      );
    }
    expect((await clients.design.get(`/v1/orders/${id}`)).statusCode).toBe(404);
    expect((await clients.approver.get(url)).body).toContain('Blue glass');
    const task = await cbmFor('creator', id);
    const response = await clients.creator.post(`/v1/tasks/${task.id}/actions`, {
      action: 'SUBMIT',
      uploads: [await upload('creator')],
    });
    expect(response.statusCode, response.body).toBe(409);
  });
});
