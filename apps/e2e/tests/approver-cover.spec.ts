import { expect, test, type Locator, type Page } from '@playwright/test';
import { authFile, expectAccessible, expectNoSidewaysScroll, pdf, type Person } from './helpers';

for (const width of [1440, 375]) {
  test(`optional Approver cover advances the original task at ${width}px`, async ({
    browser,
    baseURL,
  }, info) => {
    const touch = width === 375;
    const press = (l: Locator) => (touch ? l.tap() : l.click());
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    const pageFor = async (who: Person) => {
      const context = await browser.newContext({
        baseURL,
        storageState: authFile(who),
        viewport: { width, height: 900 },
        isMobile: touch,
        hasTouch: touch,
      });
      contexts.push(context);
      return context.newPage();
    };
    const fits = async (p: Page, target: Locator, label: string) => {
      await expect(target).toBeVisible();
      await expectNoSidewaysScroll(p, label);
      const box = (await target.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(p.viewportSize()!.width + 1);
    };
    const shot = async (p: Page, target: Locator, label: string) => {
      await target.scrollIntoViewIfNeeded();
      await fits(p, target, label);
      const path = info.outputPath(`${label}-${width}.png`);
      await p.screenshot({ path, animations: 'disabled' });
      await info.attach(`${label}-${width}`, { path, contentType: 'image/png' });
    };
    try {
      const marketing = await pageFor('rohan');
      await marketing.goto('/orders/new');
      await press(marketing.getByRole('combobox', { name: /^Buyer:/ }));
      await marketing.getByPlaceholder('Search buyers').fill('Andes');
      await press(marketing.getByRole('option', { name: /Andes Pharma/ }));
      await expect(marketing.getByRole('combobox', { name: 'Creator: Sara Khan' })).toBeVisible();
      await press(marketing.getByRole('button', { name: 'Create order' }));
      await marketing.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
      const orderUrl = marketing.url();
      const orderId = orderUrl.split('/').at(-1)!;
      const workLink = (p: Page) => p.locator(`main a[href^="/orders/${orderId}#task-"]:visible`);
      const creator = await pageFor('sara');
      await creator.goto('/work');
      await expect(workLink(creator)).toBeVisible();
      await expect(creator.getByRole('tab', { name: /Optional cover/ })).toHaveCount(0);

      const approver = await pageFor('vikram');
      await approver.goto('/work');
      const coverTab = approver.getByRole('tab', { name: /^Optional cover/ });
      await expect(coverTab).toBeVisible();
      await expect(workLink(approver)).toHaveCount(0);
      await press(coverTab);
      await expect(workLink(approver)).toBeVisible();
      await shot(approver, coverTab, '01-cover-tab');
      if (!touch) {
        for (const checkWidth of [768, 1280]) {
          await approver.setViewportSize({ width: checkWidth, height: 900 });
          await fits(approver, coverTab, `cover tab at ${checkWidth}`);
          await fits(approver, workLink(approver), `cover row at ${checkWidth}`);
          const path = info.outputPath(`layout-cover-${checkWidth}.png`);
          await approver.screenshot({ path, animations: 'disabled' });
        }
        await approver.setViewportSize({ width, height: 900 });
        await expectAccessible(approver, 'optional cover');
      }
      await press(workLink(approver));
      const cbm = approver.getByRole('region', { name: 'CBM', exact: true });
      await expect(cbm.getByText('Optional cover for Creator')).toBeVisible();
      await cbm
        .locator('input[type=file]')
        .first()
        .setInputFiles({
          name: 'CBM-cover.pdf',
          mimeType: 'application/pdf',
          buffer: pdf('Approver cover CBM'),
        });
      await expect(cbm.getByText('Uploaded')).toBeVisible();
      await cbm.getByLabel(/Comments/).fill('Cover sent CBM to Marketing');
      await shot(approver, cbm, '02-cover-action');
      await press(cbm.getByRole('button', { name: 'Send CBM to Marketing' }));
      await expect(cbm.getByText('Optional cover for Marketing')).toBeVisible();
      await expect(cbm.getByText('Cover sent CBM to Marketing')).toBeVisible();
      await creator.reload();
      await expect(workLink(creator)).toHaveCount(0);
      await marketing.reload();
      const review = marketing.getByRole('region', { name: 'CBM', exact: true });
      await expect(review.getByText('Incoming handoff')).toBeVisible();
      await expect(review.getByText('Cover sent CBM to Marketing')).toBeVisible();
      await expect(review.getByText(/Optional cover/)).toHaveCount(0);
      await shot(marketing, review, '03-original-recipient');

      await cbm.getByLabel(/Comments/).fill('Cover confirmed on behalf of Marketing');
      await press(cbm.getByRole('button', { name: 'Confirm CBM' }));
      await expect(cbm).toHaveCount(0);
      await press(approver.getByRole('tab', { name: 'History' }));
      const history = approver.getByRole('list', { name: 'Order history' });
      const event = history
        .getByRole('listitem')
        .filter({ hasText: 'Cover confirmed on behalf of Marketing' });
      await expect(event).toContainText('Vikram Malhotra');
      await expect(event).toContainText('Marketing');
      await shot(approver, event, '04-cover-history');
    } finally {
      await Promise.allSettled(contexts.map((context) => context.close()));
    }
  });
}
