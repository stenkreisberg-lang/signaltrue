import { expect, test } from '@playwright/test';

test('manager can act on a measured change and switch teams without carrying drafts', async ({ page }) => {
  const user = { name: 'QA manager', role: 'manager', orgId: 'example-org', id: 'manager-1' };
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, user);

  const metric = 'meetingHoursPerRepresentedPerson';
  const series = {
    key: metric, label: 'Meeting hours', unit: 'h', baselineAvailable: true,
    summary: { baseline: 4 }, points: [
      { weekStart: '2026-11-09', value: 4 }, { weekStart: '2026-11-16', value: 6 },
    ],
  };
  const teams = [
    { teamId: 'alpha', name: 'Example Alpha', weeklyEmailEnabled: false },
    { teamId: 'beta', name: 'Example Beta', weeklyEmailEnabled: false },
  ];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path.endsWith('/me/teams')) return route.fulfill({ json: { teams, locale: 'en' } });
    if (path.endsWith('/me/deliveries')) return route.fulfill({ json: { deliveries: [] } });
    if (path.endsWith('/trends')) {
      const label = path.includes('/alpha/') ? 'Alpha planning meetings' : 'Beta planning meetings';
      return route.fulfill({ json: {
        eligible: true, trendSeries: [series], actions: [], contexts: [],
        findings: [{ key: metric, label, unit: 'h', baseline: 4, current: 6, periods: 4, delta: 2,
          changePct: 50, sampledOn: '2026-11-22', question: 'Which meetings changed?' }],
      } });
    }
    if (path.endsWith('/actions') && route.request().method() === 'POST') {
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/app/manager');
  await expect(page.getByRole('heading', { name: 'Alpha planning meetings' })).toBeVisible();
  const sizes = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]);
  expect(sizes[1]).toBeLessThanOrEqual(sizes[0]);
  const sixMonths = page.getByRole('button', { name: '6 months' });
  await sixMonths.click();
  await expect(sixMonths).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Record a decision about this change' }).click();
  const title = page.getByRole('textbox').first();
  await expect(title).toBeFocused();
  await title.fill('Shorten the weekly planning meeting');
  const saved = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/teams/alpha/actions'));
  await page.getByRole('button', { name: 'Save decision and schedule reviews' }).click();
  expect((await saved).postDataJSON()).toMatchObject({ title: 'Shorten the weekly planning meeting', metric });
  await expect(page.getByText(/Decision saved. Reviews are scheduled/)).toBeVisible();

  await title.fill('Draft for Alpha only');
  await page.getByLabel('Team', { exact: true }).selectOption('beta');
  await expect(page.getByRole('heading', { name: 'Beta planning meetings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Alpha planning meetings' })).toHaveCount(0);
  await expect(title).toHaveValue('');
});

for (const executive of [false, true]) {
  test(`private pilot workload shows the right views (executive: ${executive})`, async ({ page }) => {
    const user = { name: 'QA user', role: 'team_member', orgId: 'example-org', id: 'test-1' };
    await page.addInitScript((profile) => {
      localStorage.setItem('token', 'local-test-session');
      localStorage.setItem('user', JSON.stringify(profile));
    }, user);
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const window = {
        periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-11-30T00:00:00Z', timezone: 'UTC',
      };
      if (path === '/api/auth/me') return route.fulfill({ json: user });
      if (path.endsWith('/me/teams')) {
        const teams = executive ? [] : [{ teamId: 'alpha', name: 'Example Alpha' }];
        return route.fulfill({ json: { teams, locale: 'en', pilotWorkload: { teams: true, executive } } });
      }
      if (path.endsWith('/me/deliveries')) return route.fulfill({ json: { deliveries: [] } });
      if (path.endsWith('/trends')) return route.fulfill({ json: { eligible: false } });
      if (executive && path.endsWith('/me/leadership-workload')) {
        return route.fulfill({ json: { ...window, company: { meetingHours: 9 }, managers: { meetingHours: 12 } } });
      }
      if (!executive && path.endsWith('/teams/alpha/workload')) {
        return route.fulfill({
          json: { ...window, team: { meetingHours: 4 }, teamIncludingMe: { meetingHours: 6 }, personal: { meetingHours: 8 } },
        });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/app/manager');
    if (executive) {
      await expect(page.getByRole('heading', { name: 'Whole organisation' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Managers as one team' })).toBeVisible();
      await expect(page.getByText('12', { exact: true })).toBeVisible();
      await expect(page.getByText('My results (visible only to me)')).toHaveCount(0);
    } else {
      await expect(page.getByRole('heading', { name: 'My team excluding me' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'My results (visible only to me)' })).toBeVisible();
      const toggle = page.getByRole('checkbox', { name: 'Include me in the team results' });
      await expect(toggle).not.toBeChecked();
      await toggle.check();
      await expect(page.getByRole('heading', { name: 'My team including me' })).toBeVisible();
      await expect(page.getByText('6', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Managers as one team' })).toHaveCount(0);
    }
  });
}
