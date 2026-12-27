import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { createWalletClient, http, parseAbi, publicActions, type Address } from 'viem';
import { foundry } from 'viem/chains';

// Anvil's public test accounts. Anvil signs for them, so the page needs no key.
const rpc = 'http://127.0.0.1:8545';
const accounts = {
  judge: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', lab: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  member: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', partner: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
} as const;
const contracts = JSON.parse(readFileSync('packages/protocol/src/chain/deployments.json', 'utf8'))['31337'] as Record<'usdc' | 'treasury' | 'kleros' | 'platform', Address>;
const local = createWalletClient({ chain: foundry, transport: http(rpc) }).extend(publicActions);
const usdcOf = (owner: Address) => local.readContract({ address: contracts.usdc, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [owner] });
const availableOf = (owner: Address) => local.readContract({ address: contracts.treasury, abi: parseAbi(['function available(address) view returns (uint256)']), functionName: 'available', args: [owner] });

/** Stands in for MetaMask. `rejectIn = 3` makes it refuse the third transaction from now, as a member can. */
async function giveWallet(page: Page, address: Address) {
  await page.addInitScript(({ address, rpc }) => {
    const state = window as Window & { ethereum?: unknown; rejectIn?: number };
    state.ethereum = {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address];
        if (method === 'eth_sendTransaction' && state.rejectIn && --state.rejectIn === 0) {
          throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        }
        const reply = await fetch(rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? [] }) });
        const { result, error } = await reply.json();
        if (error) throw Object.assign(new Error(error.message), error);
        return result;
      },
    };
  }, { address, rpc });
}

test('Biome Age uses same-date vault results from seeded and manual panels', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const estimate = page.getByRole('region', { name: 'Biome Age estimate' });
  await expect(estimate.locator('strong')).toHaveText(/\d+yr/);
  await expect(page.getByRole('button', { name: /Sleep .* hrs/ })).toBeVisible();
  const seeded = await estimate.locator('strong').innerText();
  await estimate.getByRole('link', { name: 'Update lab results' }).click();
  const inputs = page.locator('#biome-age-inputs');
  const today = new Date().toISOString().slice(0, 10);
  await inputs.getByLabel('Birth date').fill('1970-01-01');
  await inputs.getByLabel('Lab date').fill(today);
  const measurements = { Glucose: 90, Albumin: 4.4, Creatinine: 0.9, CRP: 1, Lymphocytes: 30, MCV: 90, RDW: 13, ALP: 70, WBC: 6 };
  for (const [marker, value] of Object.entries(measurements)) {
    await inputs.locator(`input[name="${marker}"]`).fill(String(value));
  }
  await inputs.getByRole('button', { name: 'Save Biome Age inputs' }).click();
  await expect(page.getByText('Biome Age lab panel', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true);
  await page.goto('/');
  await expect(estimate.locator('strong')).not.toHaveText(seeded);
  await expect(estimate.locator('strong')).toHaveText(/\d+yr/);
});

test('two members book, pay through escrow, and one disputes an incomplete report', async ({ page: member, browser, baseURL }) => {
  test.setTimeout(180000);
  const second = await browser.newContext({ baseURL });
  const lab = await browser.newContext({ baseURL });
  const partner = await second.newPage();
  const provider = await lab.newPage();
  await Promise.all([giveWallet(member, accounts.member), giveWallet(partner, accounts.partner), giveWallet(provider, accounts.lab)]);
  const sent: string[] = [];
  for (const page of [member, partner, provider]) page.on('request', request => {
    if (request.url().includes('/api/bios/') && request.method() === 'POST') sent.push(request.postData() ?? '');
  });
  const start = { member: await usdcOf(accounts.member), partner: await usdcOf(accounts.partner), lab: await usdcOf(accounts.lab), platform: await usdcOf(contracts.platform) };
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
  await expect(member.getByText('Riverside synthetic baseline', { exact: true })).toBeVisible();
  await go(member, '/agent');
  await click(member, 'Review my glucose trend');
  await expect(member.getByText(/You have 4 Glucose readings/)).toBeVisible();

  await go(partner, '/');
  await click(partner, 'Switch workspace');
  await partner.getByRole('button', { name: /Jamie Rivera/ }).click();
  await go(partner, '/health');
  await expect(partner.getByText('Harbor synthetic baseline', { exact: true })).toBeVisible();
  await expect(partner.getByText('Riverside synthetic baseline', { exact: true })).toHaveCount(0);

  await go(partner, '/campaigns');
  await go(provider, '/provider/negotiations');
  await click(provider, 'Connect to network');
  // Prices are typed in USDC and stored as whole numbers.
  await go(provider, '/provider/services');
  await expect(provider.getByLabel('List price (USDC)')).toHaveValue('1.5');
  await provider.getByLabel('Minimum (USDC)').fill('0.95');
  await click(provider, 'Save rules');
  await expect(provider.getByText('Catalog updated.')).toBeVisible();
  expect((await (await provider.request.get('/api/bios/state')).json()).network.policy).toMatchObject({ standard: 150000, minimum: 95000 });
  await go(provider, '/provider/negotiations');
  await go(member, '/overview');
  const suggestion = member.getByRole('article', { name: 'Mitra Diagnostics' }).first();
  await expect(suggestion.getByText('Metabolic baseline panel')).toBeVisible();
  await expect(suggestion.getByText('1.50 USDC')).toBeVisible();
  await expect(member.getByRole('article', { name: 'Northline Lab' })).toContainText('Not available yet');
  await expect(member.getByRole('button', { name: 'Deal with Northline Lab' })).toBeDisabled();
  await suggestion.getByRole('button', { name: 'Deal with Mitra Diagnostics' }).click();
  await expect(member).toHaveURL(/\/campaigns$/);
  await expect(campaign(member).getByText('Waiting for the group')).toBeVisible();
  await go(member, '/overview');
  await expect(suggestion).toContainText('1/2');
  await go(member, '/health');
  await expect(member.getByRole('link', { name: 'Agent is still on the deal' })).toBeVisible();
  await go(provider, '/provider/dashboard');
  await expect(provider.getByRole('region', { name: 'Agent negotiation progress' })).toBeVisible();
  await go(provider, '/provider/negotiations');
  await expect(campaign(provider).getByText('Waiting for the group')).toBeVisible();
  await go(member, '/campaigns');
  await join(partner);
  await expect(partner.getByRole('dialog')).toHaveCount(0);
  await click(partner, 'Join campaign');
  await expect(partner.getByText('You are already in this group.')).toBeVisible();
  await expect(partner.getByRole('button', { name: 'Approve and join' })).toBeDisabled();
  await partner.getByLabel('Availability').selectOption({ index: 1 });
  await expect(partner.getByRole('button', { name: 'Approve and join' })).toBeEnabled();
  await partner.keyboard.press('Escape');
  await expect(partner.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await (await partner.request.get('/api/bios/state')).json()).network.campaigns.find((item: { mine?: object }) => item.mine)?.mine.budget).toBe(150000);
  await expect(campaign(member).getByText('Group price ready')).toBeVisible({ timeout: 45000 });
  await expect(campaign(partner).getByText('Group price ready')).toBeVisible({ timeout: 45000 });
  await expect(campaign(member).getByText('Waiting for the lab to publish')).toBeVisible();
  for (const page of [member, provider]) await expect(page.locator('body')).not.toContainText(/฿|THB/);
  const nextStep = (page: typeof member) => page.getByRole('region', { name: 'Your next step' });
  await expect(nextStep(member)).toContainText('to publish the price. Nothing to do yet.');
  await expect(campaign(member).getByText(/List price 1\.50 USDC · \d+% less/)).toBeVisible();
  await click(provider, 'Publish offer');
  await dialog(provider).getByRole('button', { name: 'Publish offer' }).click();
  await expect(campaign(provider).getByText('0 of 2 reserved')).toBeVisible();
  await expect(nextStep(member)).toContainText('Your turn: press Review');
  const balance = member.getByRole('region', { name: 'Your balance' });
  await click(member, 'Show balance');
  await expect(balance).toContainText('100 test USDC in your wallet');
  await expect(balance).not.toContainText(/held|ready to withdraw/);

  // The member deposits, refuses the reservation, then tries again. Only one deposit may happen.
  await click(member, 'Review');
  await member.evaluate(() => { (window as Window & { rejectIn?: number }).rejectIn = 3; });
  await click(member, 'Reserve and approve');
  await expect(member.getByText('You rejected the wallet request. This step was not sent.')).toBeVisible();
  expect(await availableOf(accounts.member)).toBeGreaterThan(0n);
  await member.keyboard.press('Escape');
  await click(member, 'Refresh');
  const usdc = (units: bigint) => `${Number(units) / 1e6} test USDC`;
  const held = await availableOf(accounts.member);
  await expect(balance).toContainText(`${usdc(start.member - held)} in your wallet${usdc(held)} ready to withdraw`);
  await expect(balance.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  await click(member, 'Review');
  await click(member, 'Reserve and approve');
  await expect(campaign(member).getByText('1 of 2 reserved')).toBeVisible();
  await expect(campaign(member).getByText('Your place is reserved')).toBeVisible();
  await expect(nextStep(member)).toContainText('Waiting for 1 more member to reserve.');
  await expect(balance).toContainText(`${usdc(start.member - held)} in your wallet${usdc(held)} held for your booking`); // without pressing Refresh
  await expect(balance).not.toContainText('ready to withdraw');
  await expect(provider.getByRole('button', { name: 'Review bookings' })).toHaveCount(0);
  await click(partner, 'Review');
  await click(partner, 'Reserve and approve');
  await click(provider, 'Review bookings');
  await click(provider, 'Close group and sign tickets');
  await expect(campaign(provider).getByText('Agreement confirmed')).toBeVisible();
  await expect(campaign(member).getByText('Agreement confirmed')).toBeVisible();
  await expect(nextStep(member)).toContainText('open Bookings');

  // Someone who has not booked must not read that their agreement is confirmed.
  const third = await browser.newContext({ baseURL });
  const outsider = await third.newPage();
  await go(outsider, '/campaigns?workspace=member-c');
  await expect(campaign(outsider).getByRole('status')).toHaveText('Waiting for the group');
  await third.close();

  const bookingOf = async (page: typeof member) => (await (await page.request.get('/api/bios/state')).json()).network.tickets[0];
  const { id, price } = await bookingOf(member);
  const amount = BigInt(price) * 10n;
  expect(await usdcOf(accounts.member)).toBe(start.member - amount);
  const status = (page: typeof member) => page.getByRole('status', { name: 'Escrow status' });

  async function payAndStart(page: typeof member) {
    await go(page, '/agreements');
    await expect(status(page)).toHaveText('Awaiting payment');
    await click(page, 'View pass');
    await expect(dialog(page).getByText('Signed by the lab')).toBeVisible();
    const pass = (await dialog(page).getByRole('link', { name: 'Pass link' }).getAttribute('href'))!;
    await page.keyboard.press('Escape');
    await go(provider, '/provider/fulfillment');
    await go(provider, pass);
    await expect(provider.locator('.escrow-panel').getByText('Not paid into escrow yet')).toBeVisible();
    await click(page, 'Pay into escrow');
    await expect(status(page)).toHaveText('Paid into escrow');
    // The lab keeps the page open. The pass turns valid by itself.
    await expect(provider.getByText('Valid pass. The payment is in escrow.')).toBeVisible({ timeout: 15000 }); // it reads the chain every 5 seconds
    await click(provider, 'Start service');
    await expect(status(provider)).toHaveText('Service started');
    await click(provider, 'Send report');
  }

  // Normal booking: a complete report, then the lab is paid.
  await payAndStart(member);
  // The upload fails after the chain step. The member must not read that a report has arrived.
  await provider.route('**/api/bios/network', route => (route.request().postData() ?? '').includes('"deliver"') ? route.abort() : route.continue());
  await click(provider, 'Sign and send');
  await expect(status(member)).toHaveText('Waiting for the report', { timeout: 20000 });
  await provider.unroute('**/api/bios/network');
  await click(provider, 'Sign and send');
  await click(member, 'Check and save report');
  await expect(member.getByText('All 5 tests delivered.')).toBeVisible();
  await click(member, 'Confirm delivery');
  await expect(status(member)).toHaveText('Lab paid');
  await expect(member.getByText('Completed', { exact: true })).toBeVisible();
  const fee = amount * 500n / 10000n;
  expect(await usdcOf(accounts.lab)).toBe(start.lab + amount - fee);
  expect(await usdcOf(contracts.platform)).toBe(start.platform + fee);
  await go(member, '/agent');
  await expect(member.getByRole('article', { name: 'Request progress' })).toContainText('received the payment', { timeout: 15000 });
  await go(member, '/health');
  await expect(member.getByText('Synthetic fulfillment report')).toBeVisible();
  await go(partner, '/ticket/' + id);
  await expect(partner.getByText('Pass not found', { exact: true })).toBeVisible();

  // Disputed booking: one test is missing. They talk first, then the member goes to the (simulated) court.
  await payAndStart(partner);
  await dialog(provider).getByLabel('Tests in this report').selectOption('LDL');
  await click(provider, 'Sign and send');
  await click(partner, 'Check and save report');
  await expect(partner.getByText('4 of 5 tests delivered. Missing: LDL.')).toBeVisible();
  await expect(partner.getByRole('button', { name: 'Open simulated court dispute' })).toHaveCount(0);
  // One click must not pay for a report with a gap.
  await click(partner, 'Confirm delivery');
  await expect(partner.getByRole('alert').filter({ hasText: 'Missing: LDL.' })).toBeVisible();
  await expect(partner.getByRole('button', { name: 'Pay the lab anyway' })).toBeVisible();
  await expect(status(partner)).toHaveText('Delivered, in review');
  await click(partner, 'Report issue');
  await click(partner, 'Send report');
  await go(provider, '/provider/disputes');
  await click(provider, 'Respond');
  await expect(partner.getByText('Confirm terms')).toBeVisible();
  await click(partner, 'Open simulated court dispute');
  const evidence = dialog(partner).locator('.public-evidence');
  await expect(evidence).toContainText('Tests in the report, according to the member: 4');
  await expect(evidence).not.toContainText(/LDL|Glucose/);
  await expect(dialog(partner).getByRole('alert')).toHaveCount(0);
  await click(partner, 'Open dispute');
  await expect(status(partner)).toHaveText('In dispute');
  await expect(partner.getByText('This is not a real Kleros case.')).toBeVisible();

  const dispute = (await local.getContractEvents({ address: contracts.kleros, abi: parseAbi(['event DisputeCreation(uint256 indexed _disputeID, address indexed _arbitrable)']), eventName: 'DisputeCreation', fromBlock: 0n })).at(-1);
  const hash = await local.writeContract({ account: accounts.judge, address: contracts.kleros, abi: parseAbi(['function giveRuling(uint256 disputeId, uint256 ruling)']), functionName: 'giveRuling', args: [dispute?.args._disputeID ?? 0n, 1n] });
  await local.waitForTransactionReceipt({ hash });
  await expect(status(partner)).toHaveText('Refunded', { timeout: 15000 });
  expect(await availableOf(accounts.partner)).toBe(amount);
  await expect(partner.getByText('Closed. The member was refunded.')).toBeVisible();

  // Results and test names never reach our server in a readable form.
  expect(sent.some(body => body.includes('"type":"deliver"'))).toBe(true);
  // Encrypted fields are random letters that can spell "LDL" by chance, so they are checked for format and then left out.
  for (const body of sent) {
    const readable = body.replace(/"(sealed|report)":"[\w-]{100,}"/g, '');
    expect(readable).not.toMatch(/"(sealed|report)":|Glucose|HbA1c|LDL|HDL|Creatinine|collectedAt/i);
  }
  await second.close();
  await lab.close();
});

test('agents publish, reserve, sign and pay without another wallet prompt', async ({ page: member, browser, baseURL }) => {
  test.setTimeout(150000);
  const second = await browser.newContext({ baseURL });
  const third = await browser.newContext({ baseURL });
  const partner = await second.newPage();
  const provider = await third.newPage();
  const pages = [[member, accounts.member], [partner, accounts.partner], [provider, accounts.lab]] as const;
  for (const [page, address] of pages) {
    await giveWallet(page, address);
    await page.addInitScript(() => {
      const state = window as Window & { ethereum?: { request(args: { method: string }): Promise<unknown> } };
      const { request } = state.ethereum!;
      state.ethereum!.request = args => {
        if (args.method === 'eth_sendTransaction') sessionStorage.setItem('prompts', String(Number(sessionStorage.getItem('prompts')) + 1));
        return request(args);
      };
    });
  }
  const prompts = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('prompts')));
  const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
  await member.goto('/campaigns?workspace=member');
  await partner.goto('/campaigns?workspace=guest');
  await provider.goto('/provider/negotiations');
  for (const page of [partner, provider]) {
    const connect = page.getByRole('button', { name: 'Connect to network' });
    await expect(page.getByRole('region', { name: 'Agent wallet' })).toBeVisible();
    if (await connect.isVisible()) await connect.click();
    await click(page, 'Set up agent');
    if (page !== provider) {
      await page.getByLabel('Give the agent (USDC)').fill('3');
      await page.getByLabel('Most per booking (USDC)').fill('1.5');
    }
    await click(page, 'Fund and switch on');
    await expect(page.getByRole('region', { name: 'Agent wallet' })).toContainText('Watching for the next step');
  }
  expect([await prompts(partner), await prompts(provider)]).toEqual([2, 1]);
  await click(partner, 'Join campaign');
  await partner.getByLabel('Availability').selectOption({ index: 1 });
  await click(partner, 'Approve and join');

  // Alex only talks to the Personal Agent. Nothing happens before the approval.
  const before = await usdcOf(accounts.member);
  await member.route('**/api/bios/agent', route => route.fulfill({ json: route.request().method() === 'GET' ? { external: true }
    : { answer: 'Here is the plan.', plan: { region: null, window: 'Weekend mornings', budgetUsdc: 1.5 } } }));
  await member.goto('/agent');
  await member.getByRole('textbox', { name: 'Message Personal Agent' }).fill('Book me a weekend checkup, up to 1.5 USDC');
  await click(member, 'Send message');
  const plan = member.getByRole('article', { name: 'Booking plan' });
  await expect(plan.getByLabel('Availability')).toHaveValue('Weekend mornings');
  await expect(plan.getByLabel('Most I may pay (USDC)')).toHaveValue('1.5');
  expect(await prompts(member)).toBe(0);
  // Hold the message that Jamie's agent sends after reserving. Jamie must not be able to reserve a second time meanwhile.
  let release = () => {}, holding = false, lost = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  await partner.route('**/api/bios/network', async route => {
    if ((route.request().postData() ?? '').includes('"approve"')) { holding = true; await held; if (!lost) { lost = true; return route.abort(); } }
    await route.continue();
  });
  await click(member, 'Approve, handle it for me');
  await expect.poll(() => holding, { timeout: 60000 }).toBe(true);
  await expect(partner.getByText('Your agent does this step.')).toBeVisible();
  await expect(partner.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  await click(partner, 'Pause');
  await click(partner, 'Review');
  await expect(partner.getByRole('button', { name: 'Reserve and approve' })).toBeDisabled();
  release(); // this answer gets lost, so only the chain knows that the agent has the place
  await click(partner, 'Reserve and approve');
  await expect(partner.getByText('Your agent already holds this place.')).toBeVisible();
  await partner.keyboard.press('Escape');
  await expect(partner.getByRole('dialog')).toHaveCount(0);
  await click(partner, 'Resume');
  const progress = member.getByRole('article', { name: 'Request progress' });
  await expect(progress).toContainText('is in escrow. Show your pass', { timeout: 60000 });
  await progress.getByRole('button', { name: 'Show my QR pass' }).click();
  await expect(member.getByText('Signed by the lab')).toBeVisible();
  await partner.goto('/agreements');
  await member.goto('/agreements');
  for (const page of [member, partner]) await expect(page.getByRole('status', { name: 'Escrow status' }).first()).toHaveText('Paid into escrow', { timeout: 60000 });
  expect(await prompts(member)).toBe(2);
  expect(await prompts(partner)).toBe(2);
  expect(await prompts(provider)).toBe(1);

  // Jamie complains about a complete report. The app warns, but leaves the decision to Jamie.
  const booking = partner.locator('.network-booking').first(); // newest first; Jamie also has the refunded one
  await booking.getByRole('button', { name: 'View pass' }).click();
  const pass = (await partner.getByRole('link', { name: 'Pass link' }).getAttribute('href'))!;
  await partner.keyboard.press('Escape');
  await provider.goto(pass);
  await click(provider, 'Start service');
  await click(provider, 'Send report');
  await click(provider, 'Sign and send');
  await expect(booking.getByRole('button', { name: 'Check and save report' })).toBeVisible({ timeout: 30000 });
  await booking.getByRole('button', { name: 'Report issue' }).click();
  await click(partner, 'Send report');
  await click(partner, 'Open simulated court dispute');
  await expect(partner.getByRole('dialog').getByRole('alert')).toContainText('You received all 5 of 5 tests');
  await expect(partner.getByRole('button', { name: 'Open dispute', exact: true })).toBeEnabled();
  await partner.keyboard.press('Escape');

  // Another wallet cannot take over the agent, because the money goes back to the wallet that filled it.
  await partner.goto('/campaigns');
  await click(partner, 'Pause');
  await partner.evaluate(other => {
    const wallet = (window as unknown as { ethereum: { request: (args: { method: string }) => Promise<unknown> } }).ethereum;
    const request = wallet.request.bind(wallet);
    wallet.request = args => /ccounts$/.test(args.method) ? Promise.resolve([other]) : request(args);
  }, accounts.member);
  await click(partner, 'Set up agent');
  await click(partner, 'Fund and switch on');
  await expect(partner.getByText(/Switch your wallet to 0x90F7/)).toBeVisible();

  // What the agent did not spend comes back to the wallet that funded it.
  await member.goto('/campaigns');
  await click(member, 'Take money back');
  await expect(member.getByText('A little test ETH stays with your agent')).toBeVisible(); // the booking is still open
  const { price } = (await (await member.request.get('/api/bios/state')).json()).network.tickets[0];
  expect(await usdcOf(accounts.member)).toBe(before - BigInt(price) * 10n);
  await second.close();
  await third.close();
});

test('mobile dock keeps campaigns reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/?workspace=member-c');
  await expect(page.getByRole('heading', { name: 'Health Overview' })).toBeVisible();
  await expect(page.getByText('Welcome back, Sam.')).toBeVisible();
  const shortcut = page.getByRole('button', { name: 'Deal with Mitra Diagnostics' }).first();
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
  await expect(page.getByText('Riverside synthetic baseline', { exact: true })).toBeVisible();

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
