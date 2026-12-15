import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  expectAccessible,
  expectNoSidewaysScroll,
  openOrder,
  ORDERS,
  pdf,
  signedIn,
} from './helpers';

test('Marketing shares public and private PDFs from Phase 2 without opening QA', async ({
  browser,
}, info) => {
  const { context, page } = await signedIn(browser, 'rohan');
  await openOrder(page, ORDERS.loops);
  const card = page.getByRole('region', { name: 'Add update' });
  await card.getByLabel('Comment').fill('   ');
  await expect(card.getByRole('button', { name: 'Post update' })).toBeDisabled();
  const publicNote = 'Buyer confirmed the label wording.';
  const privateNote = 'Buyer requests a confidential artwork check.';
  for (const [name, note, restricted] of [
    ['label.pdf', publicNote, false],
    ['artwork.pdf', privateNote, true],
  ] as const) {
    await expect(card.getByRole('button', { name: 'Post update' })).toBeDisabled();
    await card.getByLabel('Comment').fill(note);
    if (restricted) {
      await card.getByLabel('Make this private').check();
      await card.getByLabel('Design', { exact: true }).check();
      await card.getByRole('combobox', { name: /Share with a person/ }).click();
      await page.getByPlaceholder('Search by name').fill('Sara');
      await page.getByRole('option', { name: /Sara Khan/ }).click();
    }
    await card
      .locator('input[type=file]')
      .setInputFiles({ name, mimeType: 'application/pdf', buffer: pdf(note) });
    await expect(card.getByText('Uploaded')).toBeVisible();
    if (restricted) {
      await expect(page.getByText('Update posted', { exact: true })).toBeHidden();
      await expectAccessible(page, 'Phase 2 Marketing update');
      await card.screenshot({ path: info.outputPath('01-add-update.png') });
    }
    await card.getByRole('button', { name: 'Post update' }).click();
    await expect(page.getByText(`“${note}”`, { exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByText(`“${privateNote}”`)).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Materials' })).toHaveCount(0);
  for (const width of [1440, 1280, 768, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expectNoSidewaysScroll(page, `Marketing update ${width}`);
  }
  await page
    .getByRole('list', { name: 'Marketing updates' })
    .screenshot({ path: info.outputPath('02-chain-phone.png') });
  await page.getByRole('tab', { name: 'History' }).click();
  const history = page.getByRole('list', { name: 'Order history' });
  await expect(history.getByRole('listitem').first()).toContainText(privateNote);
  await expect(history.getByRole('listitem').nth(1)).toContainText(publicNote);
  await history
    .getByRole('listitem')
    .first()
    .screenshot({ path: info.outputPath('03-history.png') });
  await context.close();
  for (const [who, allowed] of [
    ['ananya', true],
    ['sara', true],
    ['priya', true],
    ['lina', false],
  ] as const) {
    const session = await signedIn(browser, who);
    const p = session.page;
    await openOrder(p, ORDERS.loops);
    await expect(p.getByRole('region', { name: 'Add update' })).toHaveCount(0);
    if (who === 'lina') {
      // This specific product's resubmission, not either newer Marketing post.
      const assigned = p
        .getByRole('region', { name: /^Packaging annexure/ })
        .filter({ has: p.getByRole('button', { name: /Confirm/ }) })
        .filter({ hasText: 'Added batch and expiry' });
      await expect(assigned.getByText('Added batch and expiry', { exact: true })).toBeVisible();
      await expect(assigned).not.toContainText(publicNote);
    }
    const pub = p.getByRole('button', { name: 'Download label.pdf' });
    const [download] = await Promise.all([p.waitForEvent('download'), pub.click()]);
    expect(await readFile((await download.path())!)).toEqual(pdf(publicNote));
    await expect(p.getByText(`“${privateNote}”`)).toHaveCount(allowed ? 1 : 0);
    await p.goto('/work?tab=shared');
    const file = p.getByRole('button', { name: 'Download artwork.pdf' });
    if (allowed) {
      const [saved] = await Promise.all([p.waitForEvent('download'), file.click()]);
      expect(await readFile((await saved.path())!)).toEqual(pdf(privateNote));
      if (who === 'ananya')
        await p
          .getByRole('listitem')
          .filter({ hasText: privateNote })
          .screenshot({ path: info.outputPath('04-team-inbox.png') });
    } else {
      await expect(file).toHaveCount(0);
      await expect(p.getByText(privateNote)).toHaveCount(0);
    }
    await session.context.close();
  }
});
