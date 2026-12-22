import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, emailOf, openOrder, ORDERS, signedIn } from './helpers';

// Sample the actual source through a second analyser branch; leave its speaker connection intact.
async function probe(page: Page) {
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const analyser = this.context.createAnalyser();
      this.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      let peak = 0;
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        peak = Math.max(peak, ...data.map(Math.abs));
      }, 8);
      this.addEventListener('ended', () => {
        clearInterval(timer);
        sessionStorage.setItem(
          'test:peaks',
          JSON.stringify([...JSON.parse(sessionStorage.getItem('test:peaks') ?? '[]'), peak]),
        );
        analyser.disconnect();
      });
      start.apply(this, args);
    };
  });
}
const peaks = (p: Page): Promise<number[]> =>
  p.evaluate(() => JSON.parse(sessionStorage.getItem('test:peaks') ?? '[]'));
async function refreshWork(p: Page) {
  const res = p.waitForResponse((r) => new URL(r.url()).pathname === '/v1/work' && r.ok());
  await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await res;
}

test('open recipient hears new work and private shares once, not public or muted arrivals', async ({
  browser,
}, info) => {
  test.setTimeout(150_000);
  const recipient = await signedIn(browser, 'sara');
  const p = recipient.page;
  await probe(p);
  await p.goto('/work');
  const button = p.getByRole('button', { name: 'Notification sound', exact: true });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await refreshWork(p);
  expect(await peaks(p)).toEqual([]);
  const tab = await recipient.context.newPage();
  await probe(tab);
  await tab.goto('/work');
  await tab.getByRole('heading', { name: 'My Work' }).click();
  await refreshWork(tab);
  const sender = await signedIn(browser, 'rohan');
  await sender.page.goto('/orders/new');
  await sender.page.getByRole('combobox', { name: /^Buyer:/ }).click();
  await sender.page.getByPlaceholder('Search buyers').fill('Andes');
  await sender.page.getByRole('option', { name: /Andes Pharma/ }).click();
  await sender.page.getByRole('button', { name: 'Create order' }).click();
  await expect(sender.page.getByText('With Creator: Sara Khan')).toBeVisible();
  const signals = async () => [...(await peaks(p)), ...(await peaks(tab))];
  const check = async (count: number) => {
    await Promise.all([refreshWork(p), refreshWork(tab)]);
    // Allow the short sound to finish even for negative assertions.
    await p.waitForTimeout(550);
    const values = await signals();
    console.log(`Expected ${count} sounds; measured peaks: ${JSON.stringify(values)}`);
    expect(values).toHaveLength(count);
    expect(values.every((x) => x > 0.01)).toBe(true);
  };
  // First delivery uses the real foreground interval, without simulating focus.
  await expect.poll(async () => (await signals()).length, { timeout: 80_000 }).toBe(1);
  await check(1);
  await p.screenshot({ path: info.outputPath('assignment-sound-on.png') });
  await openOrder(sender.page, ORDERS.loops);
  const card = sender.page.getByRole('region', { name: 'Add update' });
  for (const [note, privateShare, count] of [
    ['Public sound test', false, 1],
    ['Private sound test', true, 2],
    ['Muted sound test', true, 2],
  ] as const) {
    if (note.startsWith('Muted')) await button.click();
    await card.getByLabel('Comment').fill(note);
    if (privateShare) {
      await card.getByLabel('Make this private').check();
      await card.getByRole('combobox', { name: /Share with a person/ }).click();
      await sender.page.getByPlaceholder('Search by name').fill('Sara');
      await sender.page.getByRole('option', { name: /Sara Khan/ }).click();
    }
    await card.getByRole('button', { name: 'Post update' }).click();
    await expect(sender.page.getByText(`“${note}”`, { exact: true })).toBeVisible();
    await check(count);
  }
  await p.getByRole('tab', { name: /Shared with you/ }).click();
  await expect(p.getByText('“Muted sound test”', { exact: true })).toBeVisible();
  await p.screenshot({ path: info.outputPath('private-inbox-muted.png') });
  await button.click();
  await p.reload();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await p.getByRole('heading', { name: 'My Work' }).click();
  await check(2);
  await p.getByRole('listitem').filter({ hasText: 'Muted sound test' }).getByRole('link').click();
  await p.waitForURL(/\/orders\/[0-9a-f-]{36}/);
  await check(2);
  // Cookies are shared by both tabs. Change the account in tab two; on return,
  // tab one finds it is Lina now (D50) and must not announce Lina's backlog.
  await recipient.context.clearCookies();
  await tab.goto('/login');
  await tab.getByLabel('Email').fill(emailOf('lina'));
  await tab.getByLabel('Password', { exact: true }).fill(DEMO_PASSWORD);
  await tab.getByRole('button', { name: 'Sign in' }).click();
  await expect(tab.getByRole('button', { name: 'Notification sound' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await refreshWork(tab);
  await p.waitForTimeout(550);
  expect(await signals()).toHaveLength(2);
  await recipient.context.close();
  await sender.context.close();
});
