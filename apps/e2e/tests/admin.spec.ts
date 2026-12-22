import { expect, test } from '@playwright/test';
import { expectAccessible, signedIn } from './helpers';

test('Admin: a person in several teams, a buyer with its default chain and ALL/ANY', async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser, 'admin');

  await page.goto('/admin/employees');
  await page.getByRole('button', { name: 'Add Employee' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Esha Two Teams');
  await dialog.getByLabel('Email').fill('esha@demo.docflow.test');
  const teams = dialog.getByRole('group', { name: 'Teams' });
  await teams.getByLabel('Regulation').check();
  await teams.getByLabel('Production').check();
  await dialog
    .getByRole('group', { name: 'Can be named as' })
    .getByLabel(/^Approver/)
    .check();
  await expectAccessible(page, 'employee dialog');
  await dialog.getByRole('button', { name: 'Add employee' }).click();
  await expect(page.getByRole('dialog', { name: /Password link for Esha/ })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  const row = page.getByRole('row', { name: /Esha Two Teams/ }).filter({ visible: true });
  await expect(row).toContainText('Regulation, Production');

  // The buyer is the company, and holds the default chain (D27)
  await page.goto('/admin/buyers');
  await page
    .getByRole('link', { name: /Add Buyer/i })
    .first()
    .click();
  await page.getByLabel('Buyer (company) name').fill('Lagos Pharmacy Ltd');
  await page.getByLabel('Country (optional)').fill('Nigeria');
  await page.getByRole('combobox', { name: /^Marketing:/ }).click();
  await page.getByPlaceholder('Search by name').fill('Rohan');
  await page.getByRole('option', { name: /Rohan Kapoor/ }).click();
  await page.getByRole('combobox', { name: /PI Approver 2: who must approve/ }).click();
  await page.getByRole('option', { name: 'Any one of them is enough' }).click();
  await expectAccessible(page, 'buyer form');
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await page.waitForURL('**/admin/buyers');
  await expect(
    page.getByRole('row', { name: /Lagos Pharmacy Ltd/ }).filter({ visible: true }),
  ).toBeVisible();
  await context.close();

  // Its Marketing person changes the permanent chain too (D52)
  const rohan = await signedIn(browser, 'rohan');
  await rohan.page.goto('/admin/buyers');
  const edit = rohan.page
    .getByRole('link', { name: 'Edit Lagos Pharmacy Ltd' })
    .filter({ visible: true });
  await edit.click();
  await expect(rohan.page.getByText(/Only Admin deletes buyers/)).toBeVisible();
  await rohan.page.getByRole('combobox', { name: /^Creator:/ }).click();
  await rohan.page.getByPlaceholder('Search by name').fill('Sara');
  await rohan.page.getByRole('option', { name: /Sara Khan/ }).click();
  await expectAccessible(rohan.page, 'buyer form for Marketing');
  await rohan.page.getByRole('button', { name: 'Save buyer' }).click();
  await rohan.page.waitForURL('**/admin/buyers');
  await edit.click();
  await expect(rohan.page.getByRole('combobox', { name: 'Creator: Sara Khan' })).toBeVisible();
  // Another Marketing person doesn't see it, here or when starting an order
  const nisha = await signedIn(browser, 'nisha');
  await nisha.page.goto('/admin/buyers');
  await expect(nisha.page.getByRole('table', { name: 'Buyers' })).toBeVisible();
  await expect(nisha.page.getByText('Lagos Pharmacy Ltd')).toHaveCount(0);
  await nisha.page.goto('/orders/new');
  await nisha.page.getByRole('combobox', { name: /^Buyer:/ }).click();
  await nisha.page.getByPlaceholder('Search buyers').fill('Lagos');
  await expect(nisha.page.getByRole('option', { name: /Lagos/ })).toHaveCount(0);
  await nisha.context.close();
  await rohan.context.close();
});
