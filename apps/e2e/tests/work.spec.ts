import { expect, test } from '@playwright/test';
import { expectAccessible, signedIn } from './helpers';

test('My Work: tabs per team, oldest first, the Materials task-type filter', async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser, 'neha');
  await page.goto('/work');
  // Neha is in Materials and Design (D24): both tabs, and everything together
  const tabs = page.getByRole('tablist', { name: 'Work by team' }).getByRole('tab');
  await expect(tabs.nth(0)).toContainText('All my work');
  await expect(page.getByRole('tab', { name: /Materials/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Design/ })).toBeVisible();
  await expectAccessible(page, 'my work');

  await page.getByRole('tab', { name: /Materials/ }).click();
  await expect(page).toHaveURL(/tab=MATERIALS/);
  await page.getByRole('combobox', { name: 'Task type' }).click();
  await page.getByRole('option', { name: 'Raw material', exact: true }).click();
  await expect(page).toHaveURL(/tag=RAW_MATERIAL/);
  const rows = page.getByRole('main').getByText('Order raw material').filter({ visible: true });
  await expect(rows.first()).toBeVisible();
  await expect(
    page.getByRole('main').getByText('Packaging annexure').filter({ visible: true }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page).not.toHaveURL(/tag=/);

  // A row opens the order at that step
  await page
    .getByRole('main')
    // Order numbers are ORD-0001 or the PI number the Creator gave (D27)
    .getByRole('link', { name: /^(ORD-\d{4}|\w+\/PI\/)/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}#task-/);
  await expect(page.getByRole('heading', { name: 'Waiting for you' })).toBeVisible();
  await context.close();
});

test('named people see their approvals under "Named on orders"', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'vikram');
  await page.goto('/work');
  await expect(page.getByRole('tab', { name: /Named on orders/ })).toBeVisible();
  await expect(
    page
      .getByRole('main')
      .getByText(/PI approval · Approver 2/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  // The PI being approved opens straight from the dashboard (D27)
  await expect(
    page
      .getByRole('main')
      .getByRole('button', { name: 'View PI (full)' })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await context.close();
});

for (const width of [375, 768])
  test(`My Work: every tab is fully visible at ${width}px, nothing hidden by sideways scroll`, async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, 'priya');
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/work');
    const tabs = page.getByRole('tablist', { name: 'Work by team' });
    await expect(tabs.getByRole('tab', { name: /Shared with you/ })).toBeVisible();
    const fits = await tabs.evaluate((strip) => {
      const box = strip.getBoundingClientRect();
      return (
        strip.scrollWidth <= strip.clientWidth &&
        Array.from(strip.children).every((t) => {
          const r = t.getBoundingClientRect();
          return r.left >= box.left - 1 && r.right <= box.right + 1;
        })
      );
    });
    expect(fits, 'all tabs inside the strip, no hidden overflow').toBe(true);
    await context.close();
  });

test('Order page and Masters tab strips never hide a tab behind sideways scroll (375px)', async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser, 'admin');
  await page.setViewportSize({ width: 375, height: 900 });
  const link = await (async () => {
    await page.goto('/orders');
    return page
      .locator('main a[href*="/orders/"]:not([href$="/new"])')
      .first()
      .getAttribute('href');
  })();
  for (const url of [link!, '/admin/employees']) {
    await page.goto(url);
    const strip = page.locator('[role=tablist], nav[aria-label=Masters] ul').first();
    await expect(strip).toBeVisible();
    expect(await strip.evaluate((e) => e.scrollWidth <= e.clientWidth), url).toBe(true);
  }
  await context.close();
});
