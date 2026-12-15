import { readFile } from 'node:fs/promises';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { authFile, openOrder, ORDERS, pdf, expectNoSidewaysScroll } from './helpers';
for (const width of [1440, 375])
  test(`named shipping draft submission and return at ${width}`, async ({
    browser,
    baseURL,
  }, info) => {
    const mobile = width === 375;
    const config = {
      baseURL,
      viewport: { width, height: mobile ? 812 : 900 },
      hasTouch: mobile,
      isMobile: mobile,
      deviceScaleFactor: 1,
    };
    const logistics = await browser.newContext({ ...config, storageState: authFile('imran') });
    const marketing = await browser.newContext({
      ...config,
      storageState: authFile(mobile ? 'rohan' : 'nisha'),
    });
    const l = await logistics.newPage(),
      m = await marketing.newPage();
    const press = (button: Locator) => (mobile ? button.tap() : button.click());
    const ref = mobile ? 'TPE/PI/26-27/0053' : ORDERS.bol;
    const upload = l.getByRole('region', { name: 'Draft shipping documents', exact: true });
    const review = m.getByRole('region', { name: /^Review draft shipping documents/ });
    const fields = [
      'Ocean freight manifest',
      'Packing declaration for temperature-controlled consignments',
    ];
    const files = ['carrier-182.pdf', 'warehouse-57.pdf'];
    const proof = async (p: Page, c: Locator, state: string) => {
      for (const w of [width, mobile ? 768 : 1280]) {
        await p.setViewportSize({ ...config.viewport, width: w });
        await expectNoSidewaysScroll(p, state);
        expect(
          await c.locator('button:not([hidden])').evaluateAll((nodes) =>
            nodes
              .filter((n) => n.getClientRects().length)
              .every((n) => {
                const r = n.getBoundingClientRect();
                return r.left >= 0 && r.right <= innerWidth + 1;
              }),
          ),
        ).toBe(true);
      }
      await p.setViewportSize(config.viewport);
      await c.evaluate((n) => n.scrollIntoView({ block: 'start' }));
      await p.screenshot({
        path: process.env.DRAFT_PROOF_DIR
          ? `${process.env.DRAFT_PROOF_DIR}/${state}-${width}.png`
          : info.outputPath(`${state}-${width}.png`),
      });
    };
    try {
      await openOrder(l, ref);
      if (mobile) await press(l.getByRole('button', { name: 'Log document request' }));
      await expect(upload.getByLabel('Document name 1')).toBeVisible();
      await press(upload.getByRole('button', { name: 'Submit draft set' }));
      await expect(upload.getByRole('alert').filter({ hasText: /name and attach/i })).toBeVisible();
      for (let i = 0; i < fields.length; i++) {
        if (i) await press(upload.getByRole('button', { name: 'Add document' }));
        await upload.getByLabel(`Document name ${i + 1}`).fill(fields[i]!);
        await upload
          .locator('input[type=file]')
          .nth(i)
          .setInputFiles({ name: files[i]!, mimeType: 'application/pdf', buffer: pdf(fields[i]!) });
        await expect(upload.getByText('Uploaded', { exact: true })).toHaveCount(i + 1);
      }
      await proof(l, upload, 'upload');
      await press(upload.getByRole('button', { name: 'Submit draft set' }));
      await expect(upload).toHaveCount(0);
      await m.goto('/work');
      await expect(
        m.getByText(fields[1]!, { exact: true }).filter({ visible: true }).first(),
      ).toBeVisible();
      await openOrder(m, ref);
      await expect(review.getByText(fields[1]!, { exact: true })).toBeVisible();
      await proof(m, review, 'review');
      for (let i = 0; i < fields.length; i++) {
        const row = review.getByRole('listitem').filter({ hasText: fields[i]! });
        await expect(row).toContainText(files[i]!);
        const downloading = m.waitForEvent('download');
        await press(row.getByRole('button', { name: /Download/ }));
        const d = await downloading;
        expect(await readFile((await d.path())!)).toEqual(pdf(fields[i]!));
      }
      await review.getByLabel(/Comments/).fill('Correct the consignee address');
      await press(review.getByRole('button', { name: 'Reject' }));
      await expect(review).toHaveCount(0);
      await l.reload();
      await expect(upload).toContainText('Correct the consignee address');
      await upload.getByLabel('Document name 1').fill('Revised manifest');
      await upload
        .locator('input[type=file]')
        .first()
        .setInputFiles({
          name: 'reissued.pdf',
          mimeType: 'application/pdf',
          buffer: pdf('Corrected consignee'),
        });
      await expect(upload.getByText('Uploaded', { exact: true })).toBeVisible();
      await press(upload.getByRole('button', { name: 'Submit draft set' }));
      await expect(upload).toHaveCount(0);
      await m.reload();
      await expect(review).toContainText('Revised manifest');
      await expect(review).not.toContainText(fields[0]!);
      await press(review.getByRole('button', { name: 'Approve' }));
      await expect(review).toHaveCount(0);
      await press(m.getByRole('tab', { name: 'History' }));
      await expect(m.getByRole('list', { name: 'Order history' })).toContainText(
        'Correct the consignee address',
      );
      await press(m.getByRole('tab', { name: 'Details' }));
      const docs = m.getByRole('region', { name: 'Documents you can open' });
      for (const name of [...fields, 'Revised manifest']) await expect(docs).toContainText(name);
      await l.reload();
      await expect(l.getByRole('button', { name: 'Log documents sent' })).toBeVisible();
    } finally {
      await logistics.close();
      await marketing.close();
    }
  });
