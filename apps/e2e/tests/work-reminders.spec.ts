import pg from 'pg';
import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, emailOf, expectNoSidewaysScroll, signedIn } from './helpers';

const fixtureDb = () =>
  new pg.Client({
    connectionString:
      process.env.E2E_DATABASE_URL ?? 'postgres://docflow:docflow@localhost:5432/docflow_e2e',
  });

test('opening an overdue notification opens its chain but keeps the underlying task', async ({
  browser,
}, info) => {
  const sender = await signedIn(browser, 'rohan');
  await sender.page.goto('/orders/new');
  await sender.page.getByRole('combobox', { name: /^Buyer:/ }).click();
  await sender.page.getByPlaceholder('Search buyers').fill('Andes');
  await sender.page.getByRole('option', { name: /Andes Pharma/ }).click();
  await sender.page.getByRole('button', { name: 'Create order' }).click();
  await expect(sender.page.getByText('With Creator: Sara Khan')).toBeVisible();
  const order = new URL(sender.page.url()).pathname.split('/').pop()!;
  const db = fixtureDb();
  await db.connect();
  let taskId: string;
  let ref: string;
  try {
    const aged = await db.query(
      `update holder_intervals hi set started_at=now()-interval '6 days' from tasks t,orders o where t.order_id=$1 and t.order_id=o.id and hi.task_id=t.id and hi.ended_at is null returning t.id,o.ref`,
      [order],
    );
    expect(aged.rowCount).toBe(1);
    ({ id: taskId, ref } = aged.rows[0]);
  } finally {
    await db.end();
    await sender.context.close();
  }
  const { context, page } = await signedIn(browser, 'sara');
  await page.goto('/work');
  await page.getByRole('tab', { name: /Notifications/ }).click();
  const reminder = page.getByRole('button', { name: new RegExp(ref) });
  await expect(reminder).toContainText(/6 days/);
  for (const width of [1440, 1280, 768, 375]) {
    await page.setViewportSize({ width, height: 850 });
    await expectNoSidewaysScroll(page, `Notifications ${width}`);
    const tab = await page.getByRole('tab', { name: /Notifications/ }).boundingBox();
    expect(tab!.x + tab!.width).toBeLessThanOrEqual(width);
    if (width === 375 || width === 1440)
      await page.screenshot({ path: info.outputPath(`notifications-${width}.png`) });
  }
  await reminder.click();
  await expect(page).toHaveURL(new RegExp(`/orders/${order}#task-${taskId}$`));
  await expect(page.locator(`[id="task-${taskId}"]`)).toBeVisible();
  await page.goBack();
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/work' && r.ok());
  await page.reload();
  await refreshed;
  await expect(page.getByRole('tab', { name: /Notifications/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(reminder).toHaveCount(0);
  await page.getByRole('tab', { name: /All my work/ }).click();
  await expect(
    page
      .getByRole('link', { name: new RegExp(ref) })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await context.close();
  // A new cookie, not just a new tab with the same stored session.
  const fresh = await browser.newContext();
  try {
    const login = await fresh.newPage();
    await login.goto('/login');
    await login.getByLabel('Email').fill(emailOf('sara'));
    await login.getByLabel('Password', { exact: true }).fill(DEMO_PASSWORD);
    await login.getByRole('button', { name: 'Sign in' }).click();
    await login.getByRole('tab', { name: /Notifications/ }).click();
    await expect(login.getByRole('button', { name: new RegExp(ref) })).toHaveCount(0);
    await login.getByRole('tab', { name: /All my work/ }).click();
    await expect(
      login
        .getByRole('link', { name: new RegExp(ref) })
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test('two Materials teammates have independent reminders, and a stale click stays on My Work', async ({
  browser,
}) => {
  const db = fixtureDb();
  await db.connect();
  const first = await signedIn(browser, 'kabir');
  const second = await signedIn(browser, 'neha');
  // Use a live Materials assignment from this test DB, not a hard-coded order ID.
  const {
    rows: [r],
  } = await db.query(
    `select hi.id,hi.started_at::text as original,t.id as task,o.id as order_id,o.ref,p.name as product from holder_intervals hi join tasks t on t.id=hi.task_id join orders o on o.id=t.order_id join order_products p on p.id=t.product_id where hi.ended_at is null and t.holder_team='MATERIALS' and t.step_key='raw_material' order by hi.id limit 1`,
  );
  try {
    expect(r).toBeDefined();
    await db.query(`update holder_intervals set started_at=now()-interval '7 days' where id=$1`, [
      r.id,
    ]);
    for (const { page } of [first, second]) await page.goto('/work?tab=notifications');
    const card = (p: typeof first.page) =>
      p
        .getByRole('button')
        .filter({ hasText: r.ref })
        .filter({ hasText: r.product })
        .filter({ hasText: 'Order raw material' });
    await expect(card(second.page)).toBeVisible();
    await card(first.page).click();
    await expect(first.page).toHaveURL(new RegExp(`/orders/${r.order_id}#task-${r.task}$`));
    await second.page.reload();
    await expect(card(second.page)).toBeVisible();
    // The other browser still shows the old snapshot. The server must check eligibility again.
    await db.query(`update holder_intervals set started_at=now() where id=$1`, [r.id]);
    const refused = second.page.waitForResponse((res) =>
      res.url().endsWith(`/reminders/${r.id}/dismiss`),
    );
    await card(second.page).click();
    expect((await refused).status()).toBe(404);
    await expect(second.page.getByText('This reminder is no longer available.')).toBeVisible();
    await expect(card(second.page)).toHaveCount(0);
    await expect(second.page).toHaveURL(/\/work\?tab=notifications$/);
    expect(
      (
        await db.query('select count(*)::int as n from reminder_dismissals where interval_id=$1', [
          r.id,
        ])
      ).rows[0].n,
    ).toBe(1);
  } finally {
    if (r)
      await db.query('update holder_intervals set started_at=$1 where id=$2', [r.original, r.id]);
    await db.end();
    await first.context.close();
    await second.context.close();
  }
});
