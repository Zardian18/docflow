import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  expectAccessible,
  expectNoSidewaysScroll,
  openOrder,
  ORDERS,
  pdf,
  signedIn,
  watchConsole,
  type Person,
} from './helpers';

async function as(browser: import('@playwright/test').Browser, who: Person, url: string) {
  const s = await signedIn(browser, who);
  await s.page.goto(url);
  return s;
}

/** The action card for a step on the order page */
const card = (page: Page, title: string | RegExp) =>
  page
    .getByRole('region', { name: title })
    .filter({ has: page.getByRole('button') })
    .first();

async function upload(page: Page, scope: ReturnType<Page['locator']>, name: string) {
  await scope
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/pdf', buffer: pdf(name) });
  await expect(scope.getByText('Uploaded').first()).toBeVisible({ timeout: 30_000 });
}

test('Phase 1 in the browser: order, CBM loop, PI with rates, approvals, PI without rates, advance', async ({
  browser,
}) => {
  // Marketing creates the order; the buyer's default chain is filled in (D27)
  const rohan = await as(browser, 'rohan', '/orders/new');
  const consoleWatch = watchConsole(rohan.page);
  await rohan.page.getByRole('combobox', { name: /^Buyer:/ }).click();
  await rohan.page.getByPlaceholder('Search buyers').fill('Andes');
  await rohan.page.getByRole('option', { name: /Andes Pharma/ }).click();
  await expect(rohan.page.getByRole('combobox', { name: 'Creator: Sara Khan' })).toBeVisible();
  // An optional document and note for the Creator (D48)
  const brief = rohan.page.getByRole('region', { name: 'For the Creator (optional)' });
  await upload(rohan.page, brief, 'Buyer_request.pdf');
  await brief.getByLabel('Note').fill('Two pallets, urgent');
  await expectAccessible(rohan.page, 'new order');
  await rohan.page.getByRole('button', { name: 'Create order' }).click();
  await rohan.page.waitForURL(/\/orders\/[0-9a-f-]{36}/);
  const orderUrl = rohan.page.url();
  await expect(rohan.page.getByText('With Creator: Sara Khan')).toBeVisible();
  consoleWatch.assertClean();

  // The Creator sends the CBM; Marketing returns it once, then confirms
  const sara = await as(browser, 'sara', orderUrl);
  let c = card(sara.page, /^CBM/);
  await expect(c.getByText('Two pallets, urgent')).toBeVisible();
  await expect(c.getByText('Buyer_request.pdf')).toBeVisible();
  await expect(c.getByRole('button', { name: 'View Document from Marketing' })).toBeVisible();
  await upload(sara.page, c, 'CBM_v1.pdf');
  await expectAccessible(sara.page, 'CBM action');
  await c.getByRole('button', { name: 'Send CBM to Marketing' }).click();
  await expect(sara.page.getByText('With Marketing: Rohan Kapoor')).toBeVisible();

  await rohan.page.reload();
  c = card(rohan.page, /^CBM/);
  // The latest CBM is right on the step, and each button acts straight away (D27)
  await expect(c.getByRole('button', { name: 'View CBM' })).toBeVisible();
  await expect(c.getByRole('button', { name: 'Download CBM' })).toBeVisible();
  await expect(c.getByRole('button', { name: 'Confirm CBM' })).toHaveCount(1);
  await c.getByRole('button', { name: 'Send back with comments' }).click();
  await expect(c.getByRole('alert')).toContainText('Say what needs changing');
  await c.getByLabel(/Comments/).fill('Use 40ft containers');
  await c.getByRole('button', { name: 'Send back with comments' }).click();
  await expect(rohan.page.getByText(/Returned by .*Rohan Kapoor/)).toBeVisible();

  await sara.page.reload();
  c = card(sara.page, /^CBM/);
  const observer = await as(browser, 'admin', orderUrl);
  await expect(observer.page.getByText(/Use 40ft containers/)).toBeVisible();
  await expect(observer.page.getByText('Incoming handoff')).toHaveCount(0);
  await observer.context.close();
  await sara.page.setViewportSize({ width: 375, height: 812 });
  await c.scrollIntoViewIfNeeded();
  await sara.page.screenshot({ path: test.info().outputPath('recipient-phone.png') });
  await expect(c.getByText('Use 40ft containers', { exact: true })).toBeVisible();
  await expect(sara.page.getByText(/Use 40ft containers/)).toHaveCount(2);
  await expectNoSidewaysScroll(sara.page, 'incoming handoff');
  await sara.page.setViewportSize({ width: 1280, height: 800 });
  await c.scrollIntoViewIfNeeded();
  await sara.page.screenshot({ path: test.info().outputPath('recipient-desktop.png') });
  await upload(sara.page, c, 'CBM_v2.pdf');
  await c.getByRole('button', { name: 'Send CBM to Marketing' }).click();
  await expect(sara.page.getByText('Incoming handoff')).toHaveCount(0);
  await expect(sara.page.getByText(/Use 40ft containers/)).toHaveCount(1);
  await sara.page.getByRole('tab', { name: 'History' }).click();
  await expect(
    sara.page.getByRole('list', { name: 'Order history' }).getByText(/Use 40ft containers/),
  ).toBeVisible();
  await sara.page.screenshot({ path: test.info().outputPath('completed-history.png') });
  await sara.page.getByRole('tab', { name: 'Chain' }).click();
  // Wait for the send to land before Marketing reloads
  await expect(sara.page.getByText('With Marketing: Rohan Kapoor')).toBeVisible();
  await rohan.page.reload();
  await card(rohan.page, /^CBM/).getByRole('button', { name: 'Confirm CBM' }).click();
  await expect(card(rohan.page, /Buyer confirmed the CBM/)).toBeVisible();
  const accounts = await as(browser, 'pooja', `${orderUrl}?tab=details`);
  const docs = accounts.page.getByRole('region', { name: 'Documents you can open' });
  await expect(docs.getByText('None yet.')).toBeVisible();
  await docs.screenshot({ path: test.info().outputPath('accounts-before-confirmation.png') });
  await card(rohan.page, /Buyer confirmed the CBM/)
    .getByRole('button', { name: 'Buyer confirmed CBM' })
    .click();
  await expect(rohan.page.getByText(/0 days · since/).first()).toBeVisible();

  await accounts.page.reload();
  await expect(docs).toBeVisible();
  await docs.screenshot({ path: test.info().outputPath('accounts-after-confirmation.png') });
  await expect(docs.getByText('Final CBM', { exact: true })).toBeVisible();
  await expect(docs.getByText('CBM_v1.pdf')).toHaveCount(0);
  const popup = accounts.context.waitForEvent('page');
  const navigating = accounts.context.waitForEvent(
    'request',
    (r) => r.isNavigationRequest() && r.url().includes('/local-storage?'),
  );
  await docs.getByRole('button', { name: 'View Final CBM' }).click();
  const viewer = await popup;
  const inline = await accounts.context.request.get((await navigating).url());
  expect(inline.headers()['content-disposition']).toMatch(/^inline/);
  expect(await inline.body()).toEqual(pdf('CBM_v2.pdf'));
  await viewer.close();
  const downloading = accounts.page.waitForEvent('download');
  await docs.getByRole('button', { name: 'Download Final CBM' }).click();
  expect(await readFile((await (await downloading).path())!)).toEqual(pdf('CBM_v2.pdf'));
  await accounts.context.close();

  // The PI with rates and the products; the version without rates comes after approval (D32)
  await sara.page.reload();
  c = card(sara.page, /^Proforma Invoice/);
  await c.getByRole('button', { name: 'Submit PI for approval' }).click();
  await expect(c.getByRole('alert')).toContainText('Attach the PI (full)');
  await expect(c.locator('input[type=file]')).toHaveCount(1);
  await c
    .locator('input[type=file]')
    .setInputFiles({ name: 'PI.pdf', mimeType: 'application/pdf', buffer: pdf('PI') });
  await expect(c.getByText('Uploaded')).toHaveCount(1, { timeout: 30_000 });
  await c
    .getByLabel('Products on this order, one per line')
    .fill('Paracetamol 500mg Tablets\nORS Sachets');
  // The Creator is asked to change the order number to the PI's
  await expect(c.getByText(/match the PI number/)).toBeVisible();
  await c.getByLabel('Order number').fill('TPE/PI/26-27/0100');
  await c.getByRole('button', { name: 'Submit PI for approval' }).click();
  await expect(sara.page.getByText('With Marketing: Rohan Kapoor')).toBeVisible();
  await expect(sara.page.getByRole('heading', { name: /TPE\/PI\/26-27\/0100/ })).toBeVisible();

  // Marketing → Approver 1 → Approver 2
  const approvers = [
    ['rohan', 'Rohan Kapoor'],
    ['priya', 'Priya Shah'],
    ['vikram', 'Vikram Malhotra'],
  ] as const;
  for (const [who, name] of approvers) {
    const s = who === 'rohan' ? rohan : await as(browser, who, orderUrl);
    await s.page.reload();
    await card(s.page, /^PI approval/)
      .getByRole('button', { name: 'Approve', exact: true })
      .click();
    // This person's own vote, not an earlier one, before the next person looks
    await expect(s.page.getByText(`approved by ${name}`).first()).toBeVisible();
  }
  // Approved: now the Creator uploads the PI without rates, with no approval of its own
  await sara.page.reload();
  c = card(sara.page, /^PI without rates/);
  await c.locator('input[type=file]').setInputFiles({
    name: 'PI_no_rates.pdf',
    mimeType: 'application/pdf',
    buffer: pdf('PI no rates'),
  });
  await expect(c.getByText('Uploaded')).toHaveCount(1, { timeout: 30_000 });
  await c.getByRole('button', { name: 'Upload PI without rates' }).click();
  await expect(sara.page.getByText('With Marketing: Rohan Kapoor')).toBeVisible();
  await rohan.page.reload();
  await card(rohan.page, /PI sent, advance requested/)
    .getByRole('button', { name: 'Advance requested' })
    .click();

  // Accounts verifies the advance: production starts
  const pooja = await as(browser, 'pooja', orderUrl);
  c = card(pooja.page, /Advance payment verified/);
  await c.getByLabel('Amount').fill('30000');
  await expectAccessible(pooja.page, 'payment form');
  await c.getByRole('button', { name: 'Verify advance' }).click();
  await expect(pooja.page.getByText(/Since production started/)).toBeVisible();
  await expect(pooja.page.getByText('Order raw material').first()).toBeVisible();

  // Regulation sees the version without rates only (enforced by the server)
  const lina = await as(browser, 'lina', `${orderUrl}?tab=details`);
  await expect(lina.page.getByText('PI (without rates)')).toBeVisible();
  const laterDocs = lina.page.getByRole('region', { name: 'Documents you can open' });
  await expect(laterDocs.getByText('Final CBM')).toBeVisible();
  const laterDownload = lina.page.waitForEvent('download');
  await laterDocs.getByRole('button', { name: 'Download Final CBM' }).click();
  expect(await readFile((await (await laterDownload).path())!)).toEqual(pdf('CBM_v2.pdf'));
  await laterDocs.screenshot({ path: test.info().outputPath('regulation-after-joining.png') });
  await expect(lina.page.getByText('PI (full)')).toHaveCount(0);
  for (const s of [rohan, sara, pooja, lina]) await s.context.close();
});

// The seed uses the actual QA route for the first order-wide return, to Materials.
test('whole-order QA revisions preserve both rounds and the original table', async ({
  browser,
}, info) => {
  const materials = await signedIn(browser, 'neha');
  const page = materials.page;
  await openOrder(page, ORDERS.qa);
  const url = page.url();
  const table = async (p: Page) => p.getByRole('tab', { name: 'Materials', exact: true }).click();
  const snap = async (p: Page, name: string) => {
    const path = info.outputPath(name + '.png');
    await p.getByRole('region', { name: 'Materials record' }).screenshot({ path });
    await info.attach(name, { path, contentType: 'image/png' });
  };
  await table(page);
  const record = page.getByRole('region', { name: 'Materials record' });
  await expect(record.getByRole('button', { name: 'Original', exact: true })).toBeVisible();
  const originalRows = (p: Page) =>
    p
      .getByRole('region', { name: 'Materials record' })
      .locator('tbody tr')
      .evaluateAll((rows) =>
        rows.map((row) =>
          Array.from(row.querySelectorAll('td'), (c) => c.textContent).filter(
            (_, i) => i !== 4 && i !== 17,
          ),
        ),
      );
  const baseline = await originalRows(page);
  await snap(page, '01-original');
  const select = async (p: Page, n: number) =>
    p.getByRole('button', { name: `Revision ${n}`, exact: true }).click();
  const correct = async (p: Page, n: number, name: string, reason: string) => {
    await select(p, n);
    await expect(p.getByRole('row').filter({ hasText: 'Shipping label' })).toHaveCount(1);
    const row = p.getByRole('row').filter({ hasText: name });
    await row.getByRole('button', { name: `Edit ${name}` }).click();
    const dialog = p.getByRole('dialog');
    await dialog.getByLabel('Prod Name').fill(reason);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(p.getByRole('row').filter({ hasText: reason })).toBeVisible();
  };
  await correct(page, 1, 'Carton 10×10', 'Carton reinforced');
  const act = async (p: Page, action: string, comment: string, team?: string) => {
    await p.goto(url);
    const c = card(p, /^Production QA/);
    if (team) {
      await c.getByRole('combobox', { name: /Who gets it back/ }).click();
      await p.getByRole('option', { name: team, exact: true }).click();
    }
    await c.getByLabel(/Comments/).fill(comment);
    const ok = p.waitForResponse(
      (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
    );
    await c.getByRole('button', { name: action, exact: true }).click();
    expect((await ok).status()).toBe(204);
  };
  await act(page, 'Send back to Production', 'Reinforced damaged cartons');
  const production = await signedIn(browser, 'farhan');
  await act(production.page, 'Send back with comments', 'Carton print misaligned', 'Design');
  const design = await signedIn(browser, 'ananya');
  await design.page.goto(url);
  await table(design.page);
  await correct(design.page, 2, 'Carton reinforced', 'Carton print corrected');
  await act(design.page, 'Send back to Production', 'Carton artwork aligned');
  await act(production.page, 'Accept whole order', 'Whole order accepted');
  const p = production.page;
  await p.goto(url);
  await table(p);
  await expect.poll(() => originalRows(p)).toEqual(baseline);
  for (const [n, name] of [
    [1, 'Carton reinforced'],
    [2, 'Carton print corrected'],
  ] as const) {
    await select(p, n);
    await expect(p.getByRole('row').filter({ hasText: name })).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Shipping label' })).toBeVisible();
    await expect(
      p.getByText(n === 1 ? 'Returned again' : 'Accepted', { exact: true }),
    ).toBeVisible();
    await snap(p, `0${n + 1}-revision-${n}`);
  }
  for (const width of [375, 768, 1280, 1440]) {
    await p.setViewportSize({ width, height: 900 });
    await expectNoSidewaysScroll(p, 'QA revisions');
  }
  await expectAccessible(p, 'QA revisions');
  await p.goto(url);
  const handover = card(p, 'Production batch handover');
  await handover.getByRole('button', { name: 'Add batch' }).click();
  const submit = handover.getByRole('button', { name: 'Share production details' });
  const records = handover.getByRole('group', { name: /Batch [12]$/ });
  await expect(records).toHaveCount(2);
  for (const i of [0, 1]) {
    const row = records.nth(i);
    for (const [label, value] of Object.entries({
      'Batch number': `QA-${i}`,
      Manufacturer: `Plant ${i}`,
      'Actual expiry': '2029-02-28',
      'Packed weight (kg)': `${i + 12}.5`,
      Quantity: `${i + 100}`,
      Unit: 'boxes',
      'COA text': i ? '' : `Released ${i}`,
    }))
      await row.getByLabel(label, { exact: true }).fill(value);
    await upload(p, row, `QA-${i}.pdf`);
  }
  await submit.click();
  await expect(handover.getByRole('alert')).toContainText('batch');
  await records.nth(1).getByLabel('COA text').fill('Released 1');
  await expect(handover.getByRole('alert')).toHaveCount(0);
  await expect(handover.getByText(/Privacy applies only to the comment/)).toBeVisible();
  await p.setViewportSize({ width: 1280, height: 900 });
  await handover.screenshot({ path: info.outputPath('04-production-form.png') });
  await submit.click();
  await expect(handover).toHaveCount(0);
  for (const who of ['rohan', 'imran'] as const) {
    const recipient = await as(browser, who, '/work');
    const screen = recipient.page;
    await screen.setViewportSize({ width: who === 'rohan' ? 375 : 1280, height: 900 });
    const panel = screen
      .locator('details')
      .filter({ has: screen.locator('summary').filter({ hasText: ORDERS.qa }) });
    await panel.locator('summary').click();
    for (const i of [0, 1]) {
      const batch = panel.getByRole('article', { name: `Batch QA-${i}` });
      await expect(batch).toContainText(`Released ${i}`);
      await expect(
        batch.getByRole('button', { name: 'View Certificate of analysis' }),
      ).toBeVisible();
      const receiving = screen.waitForEvent('download');
      await batch.getByRole('button', { name: 'Download Certificate of analysis' }).click();
      const downloaded = await receiving;
      expect(await readFile((await downloaded.path())!)).toEqual(pdf(`QA-${i}.pdf`));
    }
    await expectNoSidewaysScroll(screen, 'Production details');
    await panel.screenshot({ path: info.outputPath(`05-${who}-details.png`) });
    await recipient.context.close();
  }

  await Promise.all([
    materials.context.close(),
    production.context.close(),
    design.context.close(),
  ]);
});

test('delivered orders retain the read-only handover and inline COA for both recipients', async ({
  browser,
}, info) => {
  for (const who of ['rohan', 'imran'] as const) {
    const { context, page } = await as(browser, who, '/work');
    await page.setViewportSize({ width: who === 'rohan' ? 375 : 1280, height: 900 });
    const panel = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: 'TPE/PI/26-27/0049' }) });
    await panel.locator('summary').click();
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    const row = panel.getByRole('article', { name: 'Batch DEMO-1' });
    // Headless Chromium can hand PDFs to its viewer before a page URL is committed.
    const popup = context.waitForEvent('page');
    const navigation = context.waitForEvent(
      'request',
      (r) => r.isNavigationRequest() && r.url().includes('/local-storage?'),
    );
    await row.getByRole('button', { name: 'View Certificate of analysis' }).click();
    const viewer = await popup;
    const viewed = await context.request.get((await navigation).url());
    expect(viewed.headers()['content-disposition']).toMatch(/^inline/);
    expect((await viewed.body()).toString()).toContain('(COA DEMO-1)');
    await viewer.close();
    const downloading = page.waitForEvent('download');
    await row.getByRole('button', { name: 'Download Certificate of analysis' }).click();
    expect(await readFile((await (await downloading).path())!)).toEqual(await viewed.body());
    await panel.screenshot({ path: info.outputPath(`06-delivered-${who}.png`) });
    await context.close();
  }
});
