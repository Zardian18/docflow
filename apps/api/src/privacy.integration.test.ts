import type { OrderDetail } from '@docflow/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from './db/client.js';
import { planReset } from './demo/reset.js';
import { DEMO_PASSWORD, demoEmail, seedDemo } from './demo/seed.js';
import { MemoryStorage } from './storage/memory.js';
import { Client, createEmployee, resetDb, setupTestDb, TEST_DB_URL, testApp } from './test-db.js';

const PDF = 'application/pdf';
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(55, 0x20)]);

/**
 * D29 on the demo data: private messages (who sees them, notices), Phase 2 hidden from
 * Marketing alone, and the payment proof kept to Accounts and the approvers.
 */
describe.skipIf(!TEST_DB_URL)('private messages, Phase 2 privacy, payment proof (D29)', () => {
  let db: Db;
  let end: () => Promise<void>;
  let app: Awaited<ReturnType<typeof testApp>>;
  const storage = new MemoryStorage();
  const as: Record<string, Client> = {};
  const ids: Record<string, string> = {};
  const people = [
    'admin',
    'rohan',
    'nisha',
    'rahul',
    'sara',
    'priya',
    'arjun',
    'vikram',
    'meera',
    'lina',
    'kabir',
    'ananya',
    'farhan',
    'pooja',
    'tara',
  ];

  beforeAll(async () => {
    const setup = await setupTestDb();
    db = setup.db;
    end = () => setup.pool.end();
    app = await testApp(db, {}, storage);
    await resetDb(db);
    await seedDemo(db, storage);
    for (const who of people) as[who] = await new Client(app).login(demoEmail(who), DEMO_PASSWORD);
    const { rows } = await db.execute<{ id: string; email: string }>(
      sql`select id, email from employees`,
    );
    for (const r of rows) ids[r.email.split('@')[0]!] = r.id;
    // Marketing and Design at once: Design is part of Phase 2
    await createEmployee(db, {
      name: 'Mira Both',
      email: 'mira@t.co',
      teams: ['DESIGN'],
      capabilities: ['MARKETING'],
    });
    as.mira = await new Client(app).login('mira@t.co');
    // An Approver by role, not named on any order, and Marketing + Approver at once (D30)
    await createEmployee(db, { name: 'Ravi Role', email: 'ravi@t.co', capabilities: ['APPROVER'] });
    as.ravi = await new Client(app).login('ravi@t.co');
    await createEmployee(db, {
      name: 'Mohan Mix',
      email: 'mohan@t.co',
      capabilities: ['MARKETING', 'HEAD_APPROVER'],
    });
    as.mohan = await new Client(app).login('mohan@t.co');
  }, 180_000);
  afterAll(async () => {
    await app.close();
    await end();
  });

  const orderId = async (ref: string) => {
    const { rows } = await db.execute<{ id: string }>(
      sql`select id from orders where ref = ${ref}`,
    );
    return rows[0]!.id;
  };
  const detail = async (who: string, id: string): Promise<OrderDetail> => {
    const res = await as[who]!.get(`/v1/orders/${id}`);
    expect(res.statusCode, `${who}: ${res.body}`).toBe(200);
    return res.json();
  };
  const timeline = async (who: string, id: string) =>
    (await as[who]!.get(`/v1/orders/${id}/timeline`)).json() as Array<{
      type: string;
      stepKey: string | null;
      taskId: string | null;
      comment: string | null;
      privateTo: string[] | null;
      attachment: { id: string; fileName: string } | null;
    }>;
  const secret = 'Batch format still wrong (private)';

  it('Phase 2 is one line for Marketing alone: no steps, no tables, only "materials complete"', async () => {
    const qa = await orderId('TPE/PI/26-27/0045');
    const rohan = await detail('rohan', qa);
    expect(rohan.hiddenPhases).toEqual([2]);
    expect(rohan.tasks.filter((t) => t.phase === 2)).toEqual([]);
    expect(rohan.rounds.filter((r) => r.channel === 'ANNEXURE')).toEqual([]);
    expect(rohan.canSeeComponents).toBe(false);
    expect((await as.rohan!.get(`/v1/orders/${qa}/components`)).statusCode).toBe(404);
    const events = await timeline('rohan', qa);
    expect(
      events.some((e) => e.type === 'GATE_PASSED' && e.stepKey === 'materials_delivered'),
    ).toBe(true);
    expect(events.some((e) => e.type.startsWith('COMPONENT_'))).toBe(false);
    expect(events.some((e) => e.stepKey === 'raw_material' || e.stepKey === 'annexure')).toBe(
      false,
    );
    // Phase 1 comments are open to everyone (D29 replaces D28)
    expect(
      (await detail('lina', qa)).rounds.some((r) => r.channel === 'CBM' && r.verdictComment),
    ).toBe(true);
    // Marketing who is also in Design, approvers and Admin see Phase 2 in full
    for (const who of ['mira', 'priya', 'admin', 'kabir']) {
      const d = await detail(who, qa);
      expect(d.hiddenPhases, who).toEqual([]);
      expect(
        d.tasks.some((t) => t.phase === 2),
        who,
      ).toBe(true);
    }
  });

  it('a private send-back reaches only its audience, even into a hidden phase', async () => {
    const loops = await orderId('TPE/PI/26-27/0043');
    const annexure = (await detail('lina', loops)).tasks.find(
      (t) => t.stepKey === 'annexure' && t.actions.includes('RETURN'),
    )!;
    const before = await planReset(db, [demoEmail('admin')]);
    const upload = await as.lina!.post('/v1/uploads/presign', {
      fileName: 'private-note.pdf',
      contentType: PDF,
      size: pdf.length,
    });
    const { uploadId } = upload.json();
    const key = await db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id = ${uploadId}`,
    );
    storage.upload(key.rows[0]!.object_key, pdf, PDF);
    const res = await as.lina!.post(`/v1/tasks/${annexure.id}/actions`, {
      action: 'RETURN',
      comment: secret,
      privateTo: { employeeIds: [ids.rohan], teams: [], attachmentUploadId: uploadId },
    });
    expect(res.statusCode, res.body).toBe(204);

    const after = await planReset(db, [demoEmail('admin')]);
    expect(after.files).toBe(before.files + 1);
    expect(after.rows.private_attachments).toBe(1);

    const verdictOf = (d: OrderDetail) =>
      d.rounds.find((r) => r.taskId === annexure.id && r.verdictComment === secret);
    // Shared with: the tagged Marketing person and, by default, the order's approvers (D32)
    const sharedWith = [
      'Arjun Nair',
      'Meera Kulkarni',
      'Priya Shah',
      'Rohan Kapoor',
      'Vikram Malhotra',
    ];
    // In it: the writer, Materials (gets the work back), the tagged Marketing person, the
    // approvers, Admin
    for (const who of ['lina', 'kabir', 'rohan', 'priya', 'vikram', 'admin']) {
      const d = await detail(who, loops);
      // Only the waiting team and eligible cover actors already in the audience see the handoff.
      expect(
        d.tasks.filter((t) => t.incomingComment === secret).map((t) => t.id),
        who,
      ).toEqual(['kabir', 'priya', 'vikram'].includes(who) ? [annexure.id] : []);
      expect([...(verdictOf(d)?.verdictPrivateTo ?? [])].sort(), who).toEqual(sharedWith);
      const e = (await timeline(who, loops)).find((x) => x.comment === secret);
      expect(e?.type, who).toBe('RETURNED');
      expect(e?.attachment, who).toMatchObject({ fileName: 'private-note.pdf' });
      expect(
        (await as[who]!.get(`/v1/private-attachments/${e!.attachment!.id}/file`)).statusCode,
      ).toBe(200);
      expect(d.documents.some((doc) => doc.fileName === 'private-note.pdf')).toBe(false);
      expect([...(e?.privateTo ?? [])].sort(), who).toEqual(sharedWith);
    }
    // Not in it: nothing at all, not even that something was returned
    for (const who of ['ananya', 'farhan', 'mira']) {
      const d = await detail(who, loops);
      expect(verdictOf(d), who).toBeUndefined();
      const attachment = (await timeline('lina', loops)).find(
        (x) => x.comment === secret,
      )!.attachment!;
      expect((await as[who]!.get(`/v1/private-attachments/${attachment.id}/file`)).statusCode).toBe(
        404,
      );
      expect(
        d.rounds.some((r) => r.taskId === annexure.id && r.verdictComment === null && r.verdict),
        who,
      ).toBe(false);
      expect(
        (await timeline(who, loops)).some((x) => x.comment === secret),
        who,
      ).toBe(false);
    }
  });

  it('the tagged people and the approvers get a notice, the writer none', async () => {
    const notices = async (who: string) =>
      (
        (await as[who]!.get('/v1/work')).json().notices as Array<{
          id: string;
          kind: string;
          comment: string | null;
          actorName: string;
        }>
      ).filter((n) => n.comment === secret);
    for (const who of ['rohan', 'priya', 'arjun', 'vikram', 'meera']) {
      expect(await notices(who), who).toMatchObject([
        { kind: 'PRIVATE_MESSAGE', actorName: 'Lina Fernandes' },
      ]);
    }
    for (const who of ['lina', 'ananya', 'farhan']) expect(await notices(who), who).toEqual([]);
    const [mine] = await notices('rohan');
    expect((await as.ananya!.post(`/v1/notices/${mine!.id}/read`)).statusCode).toBe(404);
    expect((await as.rohan!.post(`/v1/notices/${mine!.id}/read`)).statusCode).toBe(204);
    expect(await notices('rohan')).toMatchObject([
      { id: mine!.id, unread: false, attachment: { fileName: 'private-note.pdf' } },
    ]);
  });

  it('the payment proof: Accounts and the approvers only, with a notice for the approvers', async () => {
    const advance = await orderId('THC/PI/26-27/0042');
    const task = (await detail('pooja', advance)).tasks.find(
      (t) => t.stepKey === 'advance_verified',
    )!;
    const presign = await as.pooja!.post('/v1/uploads/presign', {
      fileName: 'receipt.pdf',
      contentType: PDF,
      size: pdf.length,
    });
    const { uploadId } = presign.json();
    const { rows } = await db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id = ${uploadId}`,
    );
    storage.upload(rows[0]!.object_key, pdf, PDF);
    const extra = (
      await as.pooja!.post('/v1/uploads/presign', {
        fileName: 'payment-note.pdf',
        contentType: PDF,
        size: pdf.length,
      })
    ).json().uploadId as string;
    const extraKey = await db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id = ${extra}`,
    );
    storage.upload(extraKey.rows[0]!.object_key, pdf, PDF);
    const res = await as.pooja!.post(`/v1/tasks/${task.id}/actions`, {
      privateTo: { teams: ['DESIGN'], attachmentUploadId: extra },
      comment: 'Design-only payment handoff',
      action: 'COMPLETE',
      payment: {
        amount: '2500000',
        currency: 'INR',
      },
      uploads: [{ uploadId, kind: 'PAYMENT_PROOF' }],
    });
    expect(res.statusCode, res.body).toBe(204);
    // This action opens parallel tasks for both teams, but only Design can read its note.
    for (const [who, permitted] of [
      ['ananya', true],
      ['kabir', false],
    ] as const) {
      const pending = (await detail(who, advance)).tasks.filter((t) => t.actions.length);
      expect(pending.length).toBeGreaterThan(0);
      expect(
        pending.every(
          (t) => t.incomingComment === (permitted ? 'Design-only payment handoff' : null),
        ),
      ).toBe(true);
    }
    const proof = (await detail('pooja', advance)).documents.find(
      (d) => d.kind === 'PAYMENT_PROOF',
    )!;
    const taggedEvent = (await timeline('ananya', advance)).find(
      (e) => e.attachment?.fileName === 'payment-note.pdf',
    )!;
    const privateNote = taggedEvent.attachment!;
    expect(JSON.stringify(taggedEvent)).not.toContain('receipt.pdf');
    expect(
      (await as.ananya!.get(`/v1/private-attachments/${privateNote.id}/file`)).statusCode,
    ).toBe(200);
    expect((await as.ananya!.get(`/v1/documents/${proof.id}/file`)).statusCode).toBe(404);
    expect((await as.ananya!.get(`/v1/private-attachments/${proof.id}/file`)).statusCode).toBe(404);
    const hasProof = async (who: string) =>
      (await detail(who, advance)).documents.some((d) => d.kind === 'PAYMENT_PROOF');
    for (const who of ['pooja', 'tara', 'priya', 'arjun', 'meera', 'admin']) {
      expect(await hasProof(who), who).toBe(true);
    }
    for (const who of ['nisha', 'rahul']) expect(await hasProof(who), who).toBe(false);
    for (const who of ['priya', 'arjun', 'meera', 'vikram']) {
      const n = (await as[who]!.get('/v1/work')).json().notices as Array<{ kind: string }>;
      expect(
        n.some((x) => x.kind === 'PAYMENT_PROOF'),
        who,
      ).toBe(true);
    }
  });

  it('Approvers see everything, by role (D30)', async () => {
    const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from orders`);
    for (const who of ['ravi', 'mohan']) {
      const list = (await as[who]!.get('/v1/orders?pageSize=50')).json();
      expect(list.total, who).toBe(rows[0]!.n);
    }
    const qa = await orderId('TPE/PI/26-27/0045');
    for (const who of ['ravi', 'mohan']) {
      const d = await detail(who, qa);
      expect(d, who).toMatchObject({ hiddenPhases: [], canSeeComponents: true, poAccess: 'VIEW' });
      expect(
        d.tasks.some((t) => t.phase === 2),
        who,
      ).toBe(true);
      const tables = (await as[who]!.get(`/v1/orders/${qa}/components`)).json();
      const po = tables.products[0].components[0].po;
      expect(po, who).toMatchObject({ kind: 'PO' });
      expect((await as[who]!.get(`/v1/documents/${po.id}/file`)).statusCode, who).toBe(200);
    }
    // The secret send-back from earlier: approvers by role read it too
    const loops = await orderId('TPE/PI/26-27/0043');
    expect((await timeline('ravi', loops)).some((e) => e.comment === secret)).toBe(true);
    // Admin sees everything too, POs and the Materials tab included (D31)
    const admin = await detail('admin', qa);
    expect(admin).toMatchObject({ poAccess: 'VIEW', canSeeComponents: true });
    const adminTables = (await as.admin!.get(`/v1/orders/${qa}/components`)).json();
    expect(adminTables.products[0].components[0].po).toMatchObject({ kind: 'PO' });
  });

  it('Materials can attach POs, and nothing goes to Production until every component has one', async () => {
    const delivery = await orderId('THC/PI/26-27/0044');
    expect((await detail('kabir', delivery)).poAccess).toBe('UPLOAD');
    // A component added late, complete in every field but without its PO
    const product = (await detail('kabir', delivery)).products[0]!;
    const today = new Date().toISOString().slice(0, 10);
    const added = await as.kabir!.post(`/v1/orders/${delivery}/products/${product.id}/components`, {
      name: 'Desiccant sachet',
      kind: 'PACKAGING',
      poDate: today,
      markDispatched: true,
      markDelivered: true,
      challanNo: 'CH-1',
      lrDetails: 'LR-1',
    });
    expect(added.statusCode, added.body).toBe(201);
    const late = added.json().id as string;
    // Deliver the one component still on the way
    let tables = (await as.kabir!.get(`/v1/orders/${delivery}/components`)).json();
    const waiting = tables.products
      .flatMap((p: { components: Array<Record<string, unknown>> }) => p.components)
      .find((c: { status: string }) => c.status === 'DISPATCHED');
    const put = await as.kabir!.put(`/v1/components/${waiting.id}`, {
      ...waiting,
      markDelivered: true,
      comment: null,
    });
    expect(put.statusCode, put.body).toBe(204);
    const gate = async () =>
      (await detail('admin', delivery)).tasks.find((t) => t.stepKey === 'materials_delivered')!
        .status;
    expect(await gate()).toBe('OPEN');
    // Only Materials and eligible Approver cover can attach POs
    const presign = async (who: string) => {
      const res = await as[who]!.post('/v1/uploads/presign', {
        fileName: 'po.pdf',
        contentType: PDF,
        size: pdf.length,
      });
      const { uploadId } = res.json();
      const r = await db.execute<{ object_key: string }>(
        sql`select object_key from uploads where id = ${uploadId}`,
      );
      storage.upload(r.rows[0]!.object_key, pdf, PDF);
      return uploadId as string;
    };
    expect(
      (await as.ananya!.post(`/v1/components/${late}/po`, { uploadId: await presign('ananya') }))
        .statusCode,
    ).toBe(403);
    const ok = await as.kabir!.post(`/v1/components/${late}/po`, {
      uploadId: await presign('kabir'),
    });
    expect(ok.statusCode, ok.body).toBe(204);
    expect(await gate()).toBe('DONE');
    tables = (await as.kabir!.get(`/v1/orders/${delivery}/components`)).json();
    expect(tables.products[0].components.find((c: { id: string }) => c.id === late).hasPo).toBe(
      true,
    );
  });

  it('the approvers on an order, in any slot, are tagged in every private message by default (D32)', async () => {
    // Mohan holds Marketing and Approver, and is this order's Marketing person
    const [mohan] = (
      await db.execute<{ id: string }>(sql`select id from employees where email = 'mohan@t.co'`)
    ).rows;
    ids.mohan = mohan!.id;
    const [buyer] = (
      await db.execute<{ id: string }>(sql`select id from buyers order by name limit 1`)
    ).rows;
    // Only a member of the buyer's chain starts its orders (D52)
    const setMarketing = async (employeeId: string) =>
      (
        await db.execute<{ employee_id: string }>(sql`
          with old as (select employee_id from buyer_slot_people where buyer_id = ${buyer!.id} and slot = 'MARKETING')
          update buyer_slot_people set employee_id = ${employeeId}
           where buyer_id = ${buyer!.id} and slot = 'MARKETING' returning (select employee_id from old)`)
      ).rows[0]!.employee_id;
    const usual = await setMarketing(ids.mohan);
    const created = await as.mohan!.post('/v1/orders', { buyerId: buyer!.id });
    await setMarketing(usual);
    expect(created.statusCode, created.body).toBe(201);
    const order = created.json().id as string;
    const chain = (await detail('admin', order)).slots;
    const approverNames = chain
      .filter((s) => s.slot.endsWith('_APPROVER') || s.slot.endsWith('_HEAD'))
      .flatMap((s) => s.people.map((p) => p.name));
    const creatorSlot = chain.find((s) => s.slot === 'CREATOR')!.people[0]!;
    const creator = creatorSlot.name;
    const writer = Object.keys(ids).find((k) => ids[k] === creatorSlot.id)!;
    const cbm = (await detail(writer, order)).tasks.find((t) => t.stepKey === 'cbm')!;
    const presign = await as[writer]!.post('/v1/uploads/presign', {
      fileName: 'cbm.pdf',
      contentType: PDF,
      size: pdf.length,
    });
    const { uploadId } = presign.json();
    const key = await db.execute<{ object_key: string }>(
      sql`select object_key from uploads where id = ${uploadId}`,
    );
    storage.upload(key.rows[0]!.object_key, pdf, PDF);
    const duplicate = await as[writer]!.post(`/v1/tasks/${cbm.id}/actions`, {
      action: 'SUBMIT',
      uploads: [{ uploadId, kind: 'CBM' }],
      privateTo: { attachmentUploadId: uploadId },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.body).toContain('UPLOAD_REPEATED');
    const missing = await as[writer]!.post(`/v1/tasks/${cbm.id}/actions`, {
      action: 'SUBMIT',
      privateTo: { attachmentUploadId: uploadId },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.body).toContain('DOCUMENT_REQUIRED');
    const note = 'Carton count is a guess (private, D32)';
    const res = await as[writer]!.post(`/v1/tasks/${cbm.id}/actions`, {
      action: 'SUBMIT',
      comment: note,
      uploads: [{ uploadId, kind: 'CBM' }],
      privateTo: { employeeIds: [], teams: ['ACCOUNTS'] },
    });
    expect(res.statusCode, res.body).toBe(204);

    // Shared with: the tagged team, every approver on the order and Mohan, not the writer
    const expected = [...new Set([...approverNames, 'Mohan Mix'])].sort();
    const e = (await timeline('mohan', order)).find((x) => x.comment === note)!;
    expect(e.privateTo!.filter((l) => l !== 'Accounts').sort()).toEqual(expected);
    expect(e.privateTo).toContain('Accounts');
    expect(e.privateTo).not.toContain(creator);
    // Each of them gets a notice; an Approver by role who isn't on the order reads it, no notice
    const noticed = async (who: string) =>
      ((await as[who]!.get('/v1/work')).json().notices as Array<{ comment: string | null }>).some(
        (n) => n.comment === note,
      );
    expect(await noticed('mohan')).toBe(true);
    const approverKeys = chain
      .filter((s) => s.slot.endsWith('_APPROVER') || s.slot.endsWith('_HEAD'))
      .flatMap((s) => s.people.map((p) => Object.keys(ids).find((k) => ids[k] === p.id)!));
    for (const who of new Set(approverKeys)) expect(await noticed(who), who).toBe(true);
    expect(await noticed('ravi')).toBe(false);
    expect((await timeline('ravi', order)).some((x) => x.comment === note)).toBe(true);
  });

  it('Marketing alone reads no Phase 2 message, private or not, unless tagged in it (D32)', async () => {
    const list = (await as.rohan!.get('/v1/orders?pageSize=100')).json().items as Array<{
      id: string;
    }>;
    let phase2Comments = 0;
    for (const { id } of list) {
      const phase2 = new Set(
        (await detail('admin', id)).tasks.filter((t) => t.phase === 2).map((t) => t.id),
      );
      const all = await timeline('admin', id);
      phase2Comments += all.filter(
        (e) => e.comment && e.stepKey && phase2.has(e.taskId ?? ''),
      ).length;
      for (const e of await timeline('rohan', id)) {
        const inPhase2 = phase2.has(e.taskId ?? '');
        if (inPhase2 && e.comment) expect(e.privateTo, e.comment).toContain('Rohan Kapoor');
      }
      for (const r of (await detail('rohan', id)).rounds) {
        if (!phase2.has(r.taskId)) continue;
        if (r.submitComment) expect(r.submitPrivateTo).toContain('Rohan Kapoor');
        if (r.verdictComment) expect(r.verdictPrivateTo).toContain('Rohan Kapoor');
      }
      for (const v of (await detail('rohan', id)).votes) {
        if (phase2.has(v.taskId) && v.comment) expect(v.privateTo).toContain('Rohan Kapoor');
      }
    }
    // The demo data has plenty of Phase 2 comments for this to mean something
    expect(phase2Comments).toBeGreaterThan(5);
  });

  it('a private message can be shared with team members and this order’s Marketing and Creator only (D31)', async () => {
    const loops = await orderId('TPE/PI/26-27/0043');
    const names = async (q = '') =>
      (
        (await as.lina!.get(`/v1/orders/${loops}/share-candidates?q=${q}`)).json() as Array<{
          name: string;
        }>
      ).map((p) => p.name);
    const all = [...(await names('a')), ...(await names('e')), ...(await names('i'))];
    // In: this order's Marketing and Creator, and anyone in a team (Marketing + Design too)
    for (const n of ['Rohan Kapoor', 'Sara Khan', 'Kabir Singh', 'Ananya Rao', 'Mira Both']) {
      expect(all, n).toContain(n);
    }
    // Out: approvers (always included anyway), other orders' Marketing and Creator, Admin
    for (const n of [
      'Priya Shah',
      'Vikram Malhotra',
      'Ravi Role',
      'Mohan Mix',
      'Nisha Verma',
      'Rahul Mehra',
      'Anita Mehta',
    ]) {
      expect(all, n).not.toContain(n);
    }
    // The server refuses the same people
    const task = (await detail('lina', loops)).tasks.find(
      (t) => t.stepKey === 'artwork' && t.actions.includes('RETURN'),
    )!;
    for (const who of ['nisha', 'priya']) {
      const res = await as.lina!.post(`/v1/tasks/${task.id}/actions`, {
        action: 'RETURN',
        comment: 'x',
        privateTo: { employeeIds: [ids[who]], teams: [] },
      });
      expect(res.json().error, who).toBe('NOT_SHAREABLE');
    }
  });
  it('Marketing posts an order update without changing the active Phase 2 work', async () => {
    const id = await orderId('TPE/PI/26-27/0045');
    const url = `/v1/orders/${id}/marketing-updates`;
    const snapshot = async () =>
      (
        await db.execute(sql`select
      (select jsonb_agg(t order by id) from tasks t where order_id=${id}) tasks,
      (select jsonb_agg(h order by id) from holder_intervals h where order_id=${id}) holders,
      (select jsonb_agg(v order by v.id) from approval_votes v join tasks t on t.id=v.task_id where t.order_id=${id}) votes`)
      ).rows;
    const before = await snapshot();
    const beforeHistory = await timeline('rohan', id);
    const comment = 'Buyer confirms the packing note';
    const res = await as.rohan!.post(url, { comment });
    expect(res.statusCode, res.body).toBe(204);
    for (const who of ['rohan', 'mira', 'priya', 'lina'])
      expect((await timeline(who, id))[0]?.comment, who).toBe(comment);
    expect(await snapshot()).toEqual(before);
    expect((await timeline('rohan', id)).slice(1)).toEqual(beforeHistory);
    for (const who of ['mira', 'admin', 'priya', 'lina'])
      expect((await as[who]!.post(url, { comment })).statusCode, who).toBe(403);
    expect((await as.nisha!.post(url, { comment })).statusCode).toBe(404);
    expect((await as.rohan!.post(url, { comment: '   ' })).statusCode).toBe(400);
  });

  it('Marketing update PDFs follow their message, not the rest of Phase 2', async () => {
    const id = await orderId('TPE/PI/26-27/0045');
    const url = `/v1/orders/${id}/marketing-updates`;
    const upload = async (fileName: string, bytes: Buffer, contentType: string) => {
      const { uploadId } = (
        await as.rohan!.post('/v1/uploads/presign', { fileName, contentType, size: bytes.length })
      ).json();
      const { rows } = await db.execute<{ object_key: string }>(
        sql`select object_key from uploads where id=${uploadId}`,
      );
      storage.upload(rows[0]!.object_key, bytes, contentType);
      return uploadId as string;
    };
    const publicPdf = await upload('public-label.pdf', pdf, PDF);
    expect(
      (await as.rohan!.post(url, { comment: 'Public label', attachmentUploadId: publicPdf }))
        .statusCode,
    ).toBe(204);
    const publicId = (await timeline('lina', id))[0]?.attachment?.id;
    expect(publicId).toBeTruthy();
    for (const who of ['lina', 'rohan', 'sara', 'priya'])
      expect((await as[who]!.get(`/v1/private-attachments/${publicId}/file`)).statusCode, who).toBe(
        200,
      );
    expect((await as.nisha!.get(`/v1/private-attachments/${publicId}/file`)).statusCode).toBe(404);
    const comment = 'Restricted buyer instructions';
    const attachmentUploadId = await upload('buyer-instructions.pdf', pdf, PDF);
    const res = await as.rohan!.post(url, {
      comment,
      attachmentUploadId,
      privateTo: { employeeIds: [ids.sara], teams: ['DESIGN'] },
    });
    expect(res.statusCode, res.body).toBe(204);
    const [event] = await timeline('rohan', id);
    expect(event?.attachment?.fileName).toBe('buyer-instructions.pdf');
    const link = `/v1/private-attachments/${event!.attachment!.id}/file`;
    for (const who of ['rohan', 'sara', 'ananya', 'priya', 'ravi', 'admin']) {
      expect((await timeline(who, id))[0]?.comment, who).toBe(comment);
      expect((await as[who]!.get(link)).statusCode, who).toBe(200);
    }
    for (const who of ['sara', 'ananya', 'priya'])
      expect((await as[who]!.get('/v1/work')).body, who).toContain('buyer-instructions.pdf');
    for (const who of ['lina', 'nisha']) {
      for (const path of [
        url.replace('marketing-updates', 'timeline'),
        `/v1/orders/${id}`,
        '/v1/work',
      ]) {
        const data = (await as[who]!.get(path)).body;
        expect(data).not.toContain(comment);
        expect(data).not.toContain('buyer-instructions.pdf');
      }
      expect((await as[who]!.get(link)).statusCode, who).toBe(404);
    }
    const wrong = await upload('image.jpg', Buffer.from([255, 216, 255, 0]), 'image/jpeg');
    for (const privateTo of [undefined, {}])
      expect(
        (await as.rohan!.post(url, { comment, privateTo, attachmentUploadId: wrong })).statusCode,
      ).toBe(400);
    expect(
      (
        await as.rohan!.post(url, {
          comment,
          attachmentUploadId: await upload('fake.pdf', Buffer.from('not a PDF'), PDF),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await as.rohan!.post(url, {
          comment,
          attachmentUploadId,
          privateTo: { attachmentUploadId },
        })
      ).statusCode,
    ).toBe(400);
    // PI references are stable; the initial ORD number depends on the test DB sequence.
    for (const ref of ['TPE/PI/26-27/0041', 'TPE/PI/26-27/0046'])
      expect(
        (await as.rohan!.post(`/v1/orders/${await orderId(ref)}/marketing-updates`, { comment }))
          .statusCode,
      ).toBe(409);
  });

  it.each(['closure', 'phase transition'] as const)(
    'a concurrent %s prevents a stale Marketing post after the order lock is released',
    async (change) => {
      const id = await orderId(change === 'closure' ? 'THC/PI/26-27/0044' : 'THC/PI/26-27/0047');
      // For the phase-transition fixture, leave one Phase 2 task open alongside the existing Phase 3 work.
      const lastTask =
        change === 'phase transition'
          ? (
              await db.execute<{ id: string }>(
                sql`update tasks set status='OPEN' where id=(select id from tasks where order_id=${id} and phase=2 and status='DONE' order by opened_at desc limit 1) returning id`,
              )
            ).rows[0]!.id
          : null;
      expect((await detail('nisha', id)).canPostMarketingUpdate).toBe(true);
      const comment = `Must not appear after ${change}`;
      let pending: ReturnType<Client['post']> | undefined;
      await db.transaction(async (tx) => {
        const { rows } = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid from orders where id=${id} for update`,
        );
        // An ordinary preflight sees ACTIVE until this transaction commits. The writer must wait.
        if (lastTask) await tx.execute(sql`update tasks set status='DONE' where id=${lastTask}`);
        else await tx.execute(sql`update orders set status='CANCELLED' where id=${id}`);
        pending = as.nisha!.post(`/v1/orders/${id}/marketing-updates`, {
          comment,
          privateTo: { teams: ['DESIGN'] },
        });
        await vi.waitFor(
          async () => {
            const waits = await db.execute(
              sql`select 1 from pg_stat_activity where ${rows[0]!.pid} = any(pg_blocking_pids(pid)) and datname=current_database() and query ilike '%for update%'`,
            );
            expect(waits.rows.length).toBeGreaterThan(0);
          },
          { timeout: 5000 },
        );
      });
      expect((await pending!)?.statusCode).toBe(409);
      expect((await timeline('admin', id)).some((e) => e.comment === comment)).toBe(false);
      expect((await as.ananya!.get('/v1/work')).body).not.toContain(comment);
    },
  );
});
