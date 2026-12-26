import { expect, test } from '@playwright/test';

test('Biome Age uses same-date vault results and excludes synthetic data', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const estimate = page.getByRole('region', { name: 'Biome Age estimate' });
  await expect(estimate.getByText('—', { exact: true })).toBeVisible();
  await estimate.getByRole('link', { name: 'Add lab results' }).click();
  await page.getByRole('button', { name: 'Import synthetic lab data' }).click();
  const inputs = page.locator('#biome-age-inputs');
  await inputs.getByLabel('Birth date').fill('1970-01-01');
  await inputs.getByRole('button', { name: 'Save Biome Age inputs' }).click();
  await expect(page.getByText('Biome Age inputs saved on this device.')).toBeVisible();
  await page.goto('/');
  await expect(estimate.getByText('—', { exact: true })).toBeVisible();

  await estimate.getByRole('link', { name: 'Add lab results' }).click();
  await expect(inputs.getByLabel('Birth date')).toHaveValue('1970-01-01');
  await inputs.getByLabel('Lab date').fill('2020-06-01');
  const measurements = { Glucose: 90, Albumin: 4.4, Creatinine: 0.9, CRP: 1, Lymphocytes: 30, MCV: 90, RDW: 13, ALP: 70, WBC: 6 };
  for (const [marker, value] of Object.entries(measurements)) {
    await inputs.locator(`input[name="${marker}"]`).fill(String(value));
  }
  await inputs.getByRole('button', { name: 'Save Biome Age inputs' }).click();
  await expect(page.getByText('Biome Age lab panel', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true);
  await page.goto('/');
  await expect(estimate.locator('strong')).toHaveText('44yr');

  await page.goto('/health');
  const csv = ['marker,value,date', ...Object.entries(measurements).map(([marker, value]) => `${marker},${value},2023-06-01`)].join('\n');
  await page.getByLabel('Upload lab CSV').setInputFiles({ name: 'labs.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('labs.csv', { exact: true })).toBeVisible();
  await page.goto('/');
  await expect(estimate.locator('strong')).toHaveText('46yr');
});

test('two members negotiate and book through a provider', async ({ page: member, browser, baseURL }) => {
  const second = await browser.newContext({ baseURL });
  const lab = await browser.newContext({ baseURL });
  const partner = await second.newPage();
  const provider = await lab.newPage();
  const go = (page: typeof member, path: string) => page.goto(path);
  const click = (page: typeof member, name: string) => page.getByRole('button', { name, exact: true }).click();
  const campaign = (page: typeof member) => page.locator('.campaign-card').filter({ hasText: 'Chiang Mai' }).first();
  const dialog = (page: typeof member) => page.getByRole('dialog');
  async function join(page: typeof member) {
    await click(page, 'Connect to network');
    await click(page, 'Join campaign');
    await click(page, 'Approve and join');
  }
  expect((await member.request.get('/api/bios/state')).status()).toBe(401);
  await go(member, '/health');
  await click(member, 'Import synthetic lab data');
  await expect(member.getByText('Synthetic metabolic baseline', { exact: true })).toBeVisible();
  await go(member, '/agent');
  await click(member, 'Review my glucose trend');
  await expect(member.getByText(/You have 4 Glucose readings/)).toBeVisible();

  await go(partner, '/');
  await click(partner, 'Switch workspace');
  await partner.getByRole('button', { name: /Jamie Rivera/ }).click();
  await go(partner, '/health');
  await expect(partner.getByText('No lab reports imported.')).toBeVisible();

  await go(partner, '/campaigns');
  await go(provider, '/provider/negotiations');
  await click(provider, 'Connect to network');
  await go(member, '/overview');
  const suggestion = member.getByRole('article', { name: 'Bios demo clinic' });
  await expect(suggestion.getByText('Metabolic baseline panel')).toBeVisible();
  await expect(suggestion.getByText('฿1,500')).toBeVisible();
  await expect(member.getByRole('article', { name: 'Northline Lab' })).toBeVisible();
  await suggestion.getByRole('button', { name: 'Deal with Bios demo clinic' }).click();
  await expect(member).toHaveURL(/\/campaigns$/);
  await expect(campaign(member).getByText('Waiting for the group')).toBeVisible();
  await expect(provider.getByText('Waiting for the group')).toHaveCount(0);
  await go(member, '/health');
  await expect(member.getByRole('link', { name: 'Agent is still on the deal' })).toBeVisible();
  await go(provider, '/provider/dashboard');
  await expect(provider.getByRole('region', { name: 'Agent negotiation progress' })).toBeVisible();
  await go(provider, '/provider/negotiations');
  await expect(campaign(provider).getByText('Waiting for the group')).toBeVisible();
  await go(member, '/campaigns');
  await join(partner);
  await expect(campaign(member).getByText('Group price ready')).toBeVisible({ timeout: 45000 });
  await expect(campaign(partner).getByText('Group price ready')).toBeVisible({ timeout: 45000 });
  await expect(campaign(member).locator('.flow-offers').getByRole('button', { name: 'Review' })).toBeVisible();
  await click(member, 'Review');
  await member.getByRole('checkbox', { name: 'Allow synthetic result delivery' }).check();
  await click(member, 'Approve terms');
  await expect(provider.getByRole('button', { name: 'Review bookings' })).toHaveCount(0);
  await click(partner, 'Review');
  await click(partner, 'Approve terms');
  await click(provider, 'Review bookings');
  await click(provider, 'Confirm bookings');
  await expect(campaign(provider).getByText('Agreement confirmed')).toBeVisible();
  await go(member, '/agreements');
  await expect(member.getByText('Booked', { exact: true })).toBeVisible();
  await click(member, 'View ticket');
  await expect(dialog(member).getByText('BIOS-signed ticket')).toBeVisible();
  await member.keyboard.press('Escape');
  const ticket = (await (await member.request.get('/api/bios/state')).json()).network.tickets[0];
  await go(provider, '/ticket/' + ticket.id);
  await expect(provider.getByRole('heading', { name: 'Booking ticket', exact: true })).toBeVisible();
  await expect(provider.getByText('Redeemed', { exact: true }).first()).toBeVisible();
  await go(partner, '/ticket/' + ticket.id);
  await expect(partner.getByText('No bookings yet', { exact: true })).toBeVisible();

  await go(provider, '/provider/fulfillment');
  await expect(provider.getByRole('button', { name: 'Scan ticket', exact: true })).toBeVisible();
  await go(member, '/agreements');
  await expect(member.getByText('Delivered', { exact: true })).toBeVisible();
  await click(member, 'Import demo result');
  await click(member, 'Report issue');
  await click(member, 'Send report');
  await go(provider, '/provider/disputes');
  await click(provider, 'Respond');
  await click(member, 'Mark resolved');
  await click(member, 'Confirm delivery');
  await expect(member.getByText('Completed', { exact: true })).toBeVisible();
  await go(member, '/health');
  await expect(member.getByText('Synthetic fulfillment report')).toBeVisible();
  await second.close();
  await lab.close();
});

test('mobile dock keeps campaigns reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/?workspace=member-c');
  await expect(page.getByRole('heading', { name: 'Health Overview' })).toBeVisible();
  await expect(page.getByText('Welcome back, Sam.')).toBeVisible();
  const shortcut = page.getByRole('button', { name: 'Deal with Bios demo clinic' });
  await shortcut.scrollIntoViewIfNeeded();
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => {
    const deals = document.getElementById('clinic-deals');
    const next = [...document.querySelectorAll('h2')].find(item => item.textContent === 'Next steps');
    return Boolean(deals && next && deals.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
  })).toBe(true);
  await shortcut.click();
  await expect(page).toHaveURL(/\/campaigns$/);
  await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth);
  expect(await fits()).toBe(true);
  const flow = page.getByRole('region', { name: 'Deal' });
  await expect(flow.getByRole('status')).toBeVisible();
  expect(await fits()).toBe(true);
});

test('agent sends the typed message and shares vault context only with approval', async ({ page }) => {
  await page.goto('/health');
  await page.getByRole('button', { name: 'Import synthetic lab data' }).click();
  await expect(page.getByText('Synthetic metabolic baseline', { exact: true })).toBeVisible();

  const messages: unknown[] = [];
  await page.route('**/api/bios/agent', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { external: true } });
      return;
    }
    messages.push(route.request().postDataJSON());
    await route.fulfill({ json: { answer: 'Example reply' } });
  });
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Personal Agent' }).click();
  const input = page.getByRole('textbox', { name: 'Message Personal Agent' });
  await input.fill('Who are you?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Example reply', { exact: true })).toBeVisible();
  expect(messages).toEqual([{ message: 'Who are you?' }]);

  await input.fill('Help me discuss my glucose trend.');
  await page.getByRole('button', { name: 'Add vault summary' }).click();
  await expect(page.getByRole('dialog').getByText('Glucose · 4 readings · Trend: down')).toBeVisible();
  expect(messages).toHaveLength(1);
  await page.getByRole('button', { name: 'Send with summary' }).click();
  await expect(page.getByText('Example reply', { exact: true })).toHaveCount(2);
  expect(messages[1]).toEqual({
    message: 'Help me discuss my glucose trend.',
    summary: { series: 'Glucose', count: 4, direction: 'down', consent: true },
  });
});
