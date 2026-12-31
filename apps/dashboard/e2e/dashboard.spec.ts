import { expect, test, type Page } from '@playwright/test';

/** Anything the page logs as an error, a CSP violation included, fails the test. */
test.beforeEach(({ page }) => {
  page.on('pageerror', (e) => { throw e; });
  page.on('console', (m) => {
    // The browser logs every failed request itself; signed-out checks expect a 401.
    if (m.type() === 'error' && !m.text().includes('401')) throw new Error(m.text());
  });
});

async function signUp(page: Page): Promise<void> {
  await page.goto('/signup');
  await page.getByLabel('Organization').fill('Acme');
  await page.getByLabel('Email').fill(`e2e-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`);
  await page.getByLabel('Password').fill('a-long-enough-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL('/app');
}

test('the landing page fails over when a provider is unplugged', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('switch', { name: 'Primary provider' }).click();
  await expect(page.getByRole('status')).toContainText('stopped trying the primary');
  await page.getByRole('switch', { name: 'Standby provider' }).click();
  await expect(page.getByRole('status')).toContainText('Only cached answers');
});

test('a new user creates a key, sends traffic, sees where it went, and revokes the key', async ({ page, request }) => {
  await signUp(page);
  await expect(page.getByText('Nothing in the pipe yet')).toBeVisible();

  await page.getByRole('link', { name: 'Create a key' }).click();
  await page.getByRole('button', { name: 'Create a key' }).click();
  await page.getByLabel('What will use this key?').fill('Checkout');
  await page.getByLabel('Stops working').selectOption('30');
  await page.getByRole('button', { name: 'Create a key' }).click();
  const key = await page.locator('code').first().innerText();
  expect(key).toMatch(/^tg_live_/);

  const send = (model: string, content: string) => request.post('/v1/chat/completions', {
    headers: { authorization: `Bearer ${key}` },
    data: { model, messages: [{ role: 'user', content }] },
  });
  await send('mock-small', 'write to ana@example.com');
  await send('mock-small', 'write to ana@example.com');
  await send('mock-fail-primary', 'hi');

  await page.getByRole('button', { name: /saved the key/ }).click();
  await expect(page.getByText(key)).toHaveCount(0);

  await page.getByRole('link', { name: 'Traffic', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 requests');
  await expect(page.getByRole('img', { name: /Where 3 requests went/ }))
    .toHaveAccessibleName(/Cache: 1 .*mock: 1 .*mock-standby: 1/);

  await page.getByRole('link', { name: 'Requests' }).click();
  const row = page.getByRole('button', { name: 'mock-fail-primary' });
  await row.click();
  const detail = page.getByRole('dialog');
  await expect(detail).toContainText('mock provider failed');
  await expect(detail).toContainText('mock-standby answered');
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(row).toBeFocused();

  await page.getByRole('button', { name: 'mock-small' }).first().click();
  await expect(detail).toContainText('Personal details removed');
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: 'Keys' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Checkout' })).toContainText('3 requests');
  await page.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByRole('heading', { name: 'No longer working' })).toBeVisible();
  expect((await send('mock-small', 'x')).status()).toBe(401);
});

test('signing out everywhere ends other sessions and returns to sign in', async ({ page, browser }) => {
  await signUp(page);
  const elsewhere = await browser.newContext({ storageState: await page.context().storageState() });
  await page.getByRole('link', { name: 'Keys' }).click();
  await page.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page).toHaveURL('/login');

  const other = await elsewhere.newPage();
  await other.goto('/app');
  await expect(other).toHaveURL('/login');
});

test('a visitor looks around the demo without signing up, and cannot change it', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', /github\.com/);
  await page.getByRole('img', { name: /Traffic page/ }).scrollIntoViewIfNeeded();
  await expect.poll(() => page.getByRole('img', { name: /Traffic page/ })
    .evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL('/app');
  await expect(page.getByRole('complementary', { name: 'About this demo' })).toContainText('view-only');

  await page.getByRole('link', { name: 'Keys' }).click();
  await expect(page.getByText('Checkout service')).toBeVisible();
  await expect(page.getByRole('button', { name: /Create|Revoke|everywhere/ })).toHaveCount(0);
  // Not only hidden: refused.
  expect((await page.request.post('/api/keys', { data: { name: 'mine' } })).status()).toBe(403);

  await page.getByRole('button', { name: 'Leave demo' }).click();
  await expect(page).toHaveURL('/');
});

test('anyone can take the tour from the landing page to the end', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Take a tour' }).click();
  const tour = page.getByRole('dialog', { name: 'Tour' });
  const next = tour.getByRole('button', { name: 'Next' });
  for (const [i, [title, target, path]] of ([
    ['Start with the bill', 'spend', '/app'], ['follow the pipes', 'flow', '/app'], ['when it happened', 'time', '/app'],
    ['Look up any request', 'requests', '/app/requests'], ['rescued', 'requests', '/app/requests'], ['its own key', 'keys', '/app/keys'],
  ] as const).entries()) {
    await expect(tour.getByRole('heading')).toContainText(title);
    await expect(tour.getByRole('heading')).toBeFocused();
    await expect(page).toHaveURL(`${path}?tour=${i + 1}`);
    await expect(page.locator(`[data-tour="${target}"]`)).toBeInViewport();
    if (i < 5) await next.click();
  }
  await page.goBack();
  await expect(tour.getByRole('heading')).toContainText('rescued');
  await page.keyboard.press('Escape');
  await expect(tour).toHaveCount(0);
  await expect(page).toHaveURL('/app/requests');
});

test('a sleeping server is woken from the landing page, and the wait is explained', async ({ page }) => {
  let asleep = true;
  await page.route('**/health', (route) => asleep
    ? route.fulfill({ contentType: 'text/html', body: '<p>Service waking up</p>' }) : route.continue());
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page.getByText('Waking the server')).toBeVisible();
  asleep = false;
  await expect(page).toHaveURL('/app');
});

test('someone with their own account is not given the tour', async ({ page }) => {
  await signUp(page);
  await page.goto('/app?tour=1');
  await expect(page.getByText('Nothing in the pipe yet')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const theme of ['dark', 'light']) {
  test(`no page scrolls sideways on a phone (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.addInitScript((t) => localStorage.setItem('conduit-theme', t), theme);
    await signUp(page);
    const check = async (path: string): Promise<void> => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBe(0);
    };
    for (const path of ['/', '/login', '/app', '/app/requests', '/app/keys']) await check(path);
    await page.goto('/login');
    await page.getByRole('button', { name: 'Try the demo' }).click();
    await expect(page).toHaveURL('/app');
    for (const path of ['/app', '/app/requests', '/app/keys', '/app?tour=2', '/app/requests?tour=5', '/app/keys?tour=6']) await check(path);
  });
}
