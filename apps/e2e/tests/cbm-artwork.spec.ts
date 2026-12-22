import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { authFile, pdf, expectNoSidewaysScroll, type Person } from './helpers';
for (const width of [1440, 375])
  test(`new-product artwork delivery at ${width}`, async ({ browser, baseURL }, info) => {
    const mobile = width === 375;
    const press = (b: Locator) => (mobile ? b.tap() : b.click());
    const contexts = await Promise.all(
      (['rohan', 'sara', 'ananya', 'lina'] as Person[]).map((w) =>
        browser.newContext({
          baseURL,
          storageState: authFile(w),
          viewport: { width, height: mobile ? 812 : 900 },
          hasTouch: mobile,
          isMobile: mobile,
        }),
      ),
    );
    try {
      const [marketing, creator, design, review] = (await Promise.all(
        contexts.map((c) => c.newPage()),
      )) as [Page, Page, Page, Page];
      const product = `New bottle ${width}`;
      await marketing.goto('/orders/new');
      await marketing.getByRole('combobox', { name: /^Buyer:/ }).click();
      await marketing.getByPlaceholder('Search buyers').fill('Andes');
      await marketing.getByRole('option', { name: /Andes Pharma/ }).click();
      await marketing.getByRole('button', { name: 'Create order' }).click();
      await marketing.waitForURL(/orders\/[0-9a-f-]{36}/);
      await creator.goto(marketing.url());
      await creator.getByLabel('Title', { exact: true }).fill(product);
      // Optional reference documents for Design (D49)
      const refs = creator.getByRole('group', { name: 'Documents for Design' });
      for (const [i, file] of ['reference-1.ai', 'reference-2.pdf'].entries()) {
        if (i) await refs.getByRole('button', { name: 'Add another document' }).click();
        await refs
          .locator('input[type=file]')
          .nth(i)
          .setInputFiles({ name: file, mimeType: 'application/octet-stream', buffer: pdf(file) });
        await expect(refs.getByText('Uploaded', { exact: true })).toHaveCount(i + 1);
      }
      await creator.getByRole('button', { name: 'Request artwork' }).click();
      const card = (p: Page) => p.getByRole('article', { name: product, exact: true });
      await expect(card(creator)).toContainText('With Design');
      // Everyone tracking the order sees that Design has it, not the Creator (D51)
      await marketing.reload();
      await expect(
        marketing.getByText('Artwork requested · With Design team').first(),
      ).toBeVisible();
      await expect(marketing.getByText('With Creator: Sara Khan')).toHaveCount(0);
      await expectNoSidewaysScroll(marketing, 'artwork tracking');
      const open = async (p: Page) => {
        await p.goto('/work');
        await p.locator('summary').filter({ hasText: product }).click();
      };
      const proof = async (p: Page, state: string) => {
        await card(p).scrollIntoViewIfNeeded();
        await p.screenshot({
          path: process.env.ARTWORK_PROOF
            ? `${process.env.ARTWORK_PROOF}/${state}-${width}.png`
            : info.outputPath(`${state}.png`),
        });
        await p.setViewportSize({ width: mobile ? 768 : 1280, height: 900 });
        await expectNoSidewaysScroll(p, state);
        expect(
          await card(p)
            .locator('button,input:not([type=file]),textarea')
            .evaluateAll((nodes) =>
              nodes
                .filter((n) => n.getClientRects().length)
                .every((n) => {
                  const rect = n.getBoundingClientRect();
                  return rect.left >= 0 && rect.right <= innerWidth + 1;
                }),
            ),
        ).toBe(true);
        await p.setViewportSize({ width, height: mobile ? 812 : 900 });
      };
      await open(design);
      const field = card(design);
      await expect(
        design
          .locator('summary')
          .filter({ hasText: product })
          .getByText(/2 documents from the Creator/),
      ).toBeVisible();
      await expect(
        field.getByText('Sent by the Creator, Sara Khan, with this request'),
      ).toBeVisible();
      // Any type can be sent (D50); one a browser can't show is offered as a download only
      await expect(field.getByRole('button', { name: 'Download reference-1.ai' })).toBeVisible();
      await expect(field.getByRole('button', { name: 'View reference-1.ai' })).toHaveCount(0);
      const reference = design.waitForEvent('download');
      await field.getByRole('button', { name: 'Download reference-2.pdf' }).click();
      expect(await readFile((await (await reference).path())!)).toEqual(pdf('reference-2.pdf'));
      await field.getByLabel('Comment or reason').fill('Which ink color?');
      await press(field.getByRole('button', { name: 'Ask Creator for clarification' }));
      await expect(field).toHaveCount(0);
      await creator.reload();
      await card(creator).getByLabel('Comment or reason').fill('Use blue ink');
      await press(card(creator).getByRole('button', { name: 'Reply to Design' }));
      await expect(card(creator)).toContainText('With Design');
      await open(design);
      for (const [i, name] of ['Front panel', 'Back panel'].entries()) {
        if (i) await field.getByRole('button', { name: 'Add another file' }).click();
        await field.getByLabel(`Document name ${i + 1}`).fill(name);
        await field
          .locator('input[type=file]')
          .nth(i)
          .setInputFiles({
            name: `panel-${i}.pdf`,
            mimeType: 'application/pdf',
            buffer: pdf(name),
          });
        await expect(field.getByText('Uploaded', { exact: true })).toHaveCount(i + 1);
      }
      await proof(design, 'design');
      await press(field.getByRole('button', { name: 'Send set to Regulation' }));
      await expect(field).toHaveCount(0);
      await open(review);
      await proof(review, 'review');
      for (const name of ['Front panel', 'Back panel']) {
        const dl = review.waitForEvent('download');
        await card(review)
          .getByRole('button', { name: `Download ${name}` })
          .click();
        expect(await readFile((await (await dl).path())!)).toEqual(pdf(name));
      }
      // The same PDFs also sit in the order's Documents panel with their own names
      // (Regulation has no early order page, D44; the Creator and Approvers do)
      // (a second page, so the Creator's own page keeps showing the artwork card)
      const details = await contexts[1]!.newPage();
      await details.goto(marketing.url());
      await details.getByRole('tab', { name: 'Details' }).click();
      const panel = details.getByRole('region', { name: 'Documents you can open' });
      await expect(panel.getByRole('button', { name: 'View Front panel' })).toBeVisible();
      const again = details.waitForEvent('download');
      await panel.getByRole('button', { name: 'Download Back panel' }).click();
      expect(await readFile((await (await again).path())!)).toEqual(pdf('Back panel'));
      await details.close();
      await card(review).getByLabel('Comment or reason').fill('Include the warning text');
      await press(card(review).getByRole('button', { name: 'Return to Design' }));
      await expect(card(review)).toHaveCount(0);
      const revise = async (label: string) => {
        await open(design);
        await field.getByLabel('Document name 1').fill(label);
        await field
          .locator('input[type=file]')
          .first()
          .setInputFiles({ name: 'revision.pdf', mimeType: 'application/pdf', buffer: pdf(label) });
        await expect(field.getByText('Uploaded', { exact: true })).toBeVisible();
        await press(field.getByRole('button', { name: 'Send set to Regulation' }));
        await expect(field).toHaveCount(0);
        await open(review);
        await press(card(review).getByRole('button', { name: 'Approve set for Creator' }));
        await expect(card(review)).toHaveCount(0);
      };
      await revise('Revised warning');
      await creator.reload();
      await card(creator).getByLabel('Comment or reason').fill('Larger text');
      await press(card(creator).getByRole('button', { name: 'Return to Design' }));
      await expect(card(creator)).toContainText('With Design');
      await revise('Final large print');
      await expect(card(review)).toHaveCount(0);
      await creator.reload();
      await card(creator).getByRole('button', { name: 'Accept artwork set' }).click();
      await expect(card(creator)).toContainText('Accepted');
      const cbm = creator.getByRole('region', { name: /^CBM/ }).first();
      await cbm
        .locator('input[type=file]')
        .first()
        .setInputFiles({ name: 'cbm.pdf', mimeType: 'application/pdf', buffer: pdf('Single CBM') });
      await expect(cbm.getByText('Uploaded').first()).toBeVisible();
      await cbm.getByRole('button', { name: 'Send CBM to Marketing' }).click();
      await expect(creator.getByText('With Marketing: Rohan Kapoor')).toBeVisible();
      await marketing.reload();
      await expect(marketing.getByText(product)).toHaveCount(0);
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
    }
  });
