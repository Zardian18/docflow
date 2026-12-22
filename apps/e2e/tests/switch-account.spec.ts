import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { authFile, openOrder, ORDERS, signedIn } from './helpers';

test('signing in as someone else in another tab clears what the last person had open', async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser, 'rohan');
  await openOrder(page, ORDERS.cbm);
  const heading = page.getByRole('heading', { name: new RegExp(ORDERS.cbm) });
  await expect(heading).toBeVisible();
  // Another tab signs in as Design, which can't open this Phase 1 order
  const design = JSON.parse(await readFile(authFile('ananya'), 'utf8'));
  await context.clearCookies();
  await context.addCookies(design.cookies);
  // Coming back to the first tab
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Ananya Rao').first()).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(page.getByText('Order not found')).toBeVisible();
  await context.close();
});
