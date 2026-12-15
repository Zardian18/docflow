import { expect, test, type Locator, type Page } from '@playwright/test';
import { authFile, expectNoSidewaysScroll, openOrder, ORDERS, type Person } from './helpers';

const width = Number(process.env.DATE12_WIDTH ?? 1440);
const mobile = width === 375;
const proof = process.env.DATE12_PROOF_DIR;
const india = (value: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(value);

// This test advances seeded orders also used by the standard suite. Run on a separate fixture.
test.skip(!proof && !process.env.DATE12_WIDTH, 'Run separately on a freshly seeded fixture');

test(`read-only action dates and factual exceptions at ${width}`, async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const press = (target: Locator) => (mobile ? target.tap() : target.click());
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const signedIn = async (who: Person) => {
    const c = await browser.newContext({
      baseURL,
      storageState: authFile(who),
      viewport: { width, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
      timezoneId: 'America/Los_Angeles',
    });
    contexts.push(c);
    return c.newPage();
  };
  const shot = async (p: Page, c: Locator, name: string) => {
    await expectNoSidewaysScroll(p, name);
    await c.scrollIntoViewIfNeeded();
    expect((await c.boundingBox())!.width).toBeLessThanOrEqual(width);
    const file = `${name}-${width}.png`;
    await p.screenshot({ path: proof ? `${proof}/${file}` : test.info().outputPath(file) });
  };
  const date = (c: Locator) => c.getByText('Action date (India):').locator('time');
  const fixedDay = async (c: Locator) => {
    await expect(c.locator('input[type=date]')).toHaveCount(0);
    await expect(date(c)).toHaveText(india(new Date()));
  };
  try {
    const l = await signedIn('imran');
    await l.clock.install({ time: new Date('2026-12-03T18:29:00Z') });
    await openOrder(l, 'TPE/PI/26-27/0053');
    const request = l.getByRole('region', { name: 'Buyer requested draft shipping documents' });
    await expect(request).toBeVisible();
    await expect(date(request)).toHaveText('2026-12-03');
    await expect(request.locator('input[type=date]')).toHaveCount(0);
    await shot(l, request, '01-request-before-midnight');
    await l.clock.pauseAt(new Date('2026-12-03T18:29:59Z'));
    await l.clock.fastForward(1000);
    await l.clock.resume();
    await expect(date(request)).toHaveText('2026-12-04');
    await shot(l, request, '02-request-after-midnight');
    // Simulate a stale or incorrect device clock. The server clock determines History.
    await l.clock.setSystemTime(new Date('2026-12-02T18:00:00Z'));
    await l.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(date(request)).toHaveText('2026-12-02');
    await request.getByLabel(/Comments/).fill('Date12 request across midnight');
    const action = l.waitForRequest(
      (req) => req.method() === 'POST' && req.url().includes('/actions'),
    );
    await press(request.getByRole('button', { name: 'Log document request' }));
    expect((await action).postDataJSON()).not.toHaveProperty('date');
    await expect(request).toHaveCount(0);
    const update = l.getByRole('region', { name: 'Shipment updates', exact: true });
    await expect(update.locator('input[type=date]')).toHaveCount(0);
    await update.getByLabel(/Comments/).fill('Date12 shipment checkpoint');
    await shot(l, update, '03-checkpoint');
    await press(update.getByRole('button', { name: 'Post update' }));
    await expect(l.getByText('Date12 shipment checkpoint', { exact: true }).first()).toBeVisible();
    await press(l.getByRole('tab', { name: 'History' }));
    const history = l.getByRole('list', { name: 'Order history' });
    const log = history.getByRole('listitem').filter({ hasText: 'Date12 request across midnight' });
    const checkpoint = history
      .getByRole('listitem')
      .filter({ hasText: 'Date12 shipment checkpoint' });
    await expect(log).toContainText(india(new Date()));
    await expect(checkpoint).toContainText(india(new Date()));
    await expect(log.locator('time')).toHaveAttribute('datetime', /Z$/);
    await expect(history.getByText(/Transshipment at Colombo/).first()).toBeVisible();
    await shot(l, log, '04-request-history');

    const accounts = await signedIn('pooja');
    await openOrder(accounts, 'THC/PI/26-27/0042');
    const payment = accounts.getByRole('region', { name: 'Advance payment verified' });
    await fixedDay(payment);
    await payment.getByLabel('Amount').fill('456789');
    await shot(accounts, payment, '05-payment');
    await press(payment.getByRole('button', { name: 'Verify advance' }));
    await expect(payment).toHaveCount(0);
    await press(accounts.getByRole('tab', { name: 'Details' }));
    const paid = accounts.getByRole('region', { name: 'Payments verified by Accounts' });
    await expect(paid).toContainText(india(new Date()));
    await shot(accounts, paid, '06-payment-details');

    const mat = await signedIn('kabir');
    await openOrder(mat, ORDERS.delivery);
    await press(mat.getByRole('tab', { name: 'Materials' }));
    const waiting = mat
      .getByRole('row')
      .filter({ hasText: 'Dispatched' })
      .filter({ visible: true })
      .first();
    await press(waiting.getByRole('button', { name: /^Edit / }));
    const dialog = mat.getByRole('dialog');
    await expect(dialog.locator('input[type=date]')).toHaveCount(1);
    await expect(dialog.getByLabel('PO Date')).toBeEditable();
    await expect(dialog.locator('time').first()).toHaveText(india(new Date()));
    const deliver = dialog.getByRole('checkbox', { name: 'Record delivery' });
    await press(deliver);
    await expect(deliver).toBeChecked();
    await deliver.scrollIntoViewIfNeeded();
    await shot(mat, dialog, '07-materials');
    await press(dialog.getByRole('button', { name: 'Save' }));
    await expect(dialog).toBeHidden();
    await expect(mat.getByRole('button', { name: /^Edit / })).toHaveCount(0);

    const prod = await signedIn('farhan');
    await openOrder(prod, ORDERS.delivery);
    await press(prod.getByRole('button', { name: 'Accept whole order' }));
    const batch = prod.getByRole('region', { name: 'Production batch handover' });
    const expiry = batch.getByLabel('Actual expiry').first();
    await expect(expiry).toBeEditable();
    await expiry.fill('2029-02-28');
    await expect(expiry).toHaveValue('2029-02-28');
    await shot(prod, expiry, '08-editable-expiry');
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
  }
});
