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
    const user = { name: 'QA user', role: executive ? 'executive' : 'team_member', orgId: 'example-org', id: 'test-1' };
    await page.addInitScript((profile) => {
      localStorage.setItem('token', 'local-test-session');
      localStorage.setItem('user', JSON.stringify(profile));
    }, user);
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const dates = ['2026-11-02T00:00:00Z', '2026-11-09T00:00:00Z', '2026-11-16T00:00:00Z', '2026-11-23T00:00:00Z', '2026-11-30T00:00:00Z'];
      const groups = executive
        ? { company: { meetingHours: 9 }, managers: { meetingHours: 12 } }
        : { team: { meetingHours: 4 }, teamIncludingMe: { meetingHours: 6 }, personal: { meetingHours: 8 } };
      const window = {
        periodStart: dates[3], periodEnd: dates[4], timezone: 'UTC',
        weeks: dates.slice(0, -1).map((start, i) => ({
          start, end: dates[i + 1],
          groups: Object.fromEntries(Object.entries(groups).map(([key, value]) => [
            key, {
              meetingHours: value!.meetingHours - (i === 3 ? 0 : 2),
              messages: i === 1 ? null : value!.meetingHours + 10 + i,
            },
          ])),
          comparisons: Object.fromEntries(Object.keys(groups).map((key) => [
            key, {
              meetingHours: i === 0 ? 'no_baseline' : i === 1 ? 'different_coverage' : 'comparable',
              messages: i === 1 ? 'unavailable' : i === 3 ? 'comparable' : 'no_baseline',
            },
          ])),
        })),
      };
      if (path === '/api/auth/me') return route.fulfill({ json: user });
      if (path.endsWith('/me/teams')) {
        const teams = executive ? [] : [{ teamId: 'alpha', name: 'Example Alpha' }];
        return route.fulfill({ json: { teams, locale: 'en', pilotWorkload: { teams: true, executive } } });
      }
      if (path.endsWith('/me/deliveries')) return route.fulfill({ json: { deliveries: [] } });
      if (path.endsWith('/trends')) return route.fulfill({ json: { eligible: false } });
      if (executive && path.endsWith('/me/leadership-workload')) {
        return route.fulfill({ json: { ...window, ...groups } });
      }
      if (!executive && path.endsWith('/teams/alpha/workload')) {
        return route.fulfill({
          json: { ...window, ...groups },
        });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/app/manager');
    const calendarChart = page.getByRole('img', { name: 'Calendar meeting time' });
    const messageChart = page.getByRole('img', { name: 'Messages sent' });
    await expect(calendarChart).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: executive ? 'Company overview' : 'My team' })).toBeVisible();
    if (!executive) await expect(page.getByText('Example Alpha', { exact: true })).toBeVisible();
    await expect(calendarChart.locator('line[data-connection]:not([stroke-dasharray])')).toHaveCount(4);
    await expect(calendarChart.locator('line[data-connection][stroke-dasharray]')).toHaveCount(2);
    await expect(calendarChart.locator('[data-point]')).toHaveCount(8);
    await expect(messageChart.locator('line[data-connection]')).toHaveCount(2);
    await expect(messageChart.locator('[data-point]')).toHaveCount(6);
    await expect(page.getByText('Calendar data needs checking')).toHaveCount(0);
    await page.getByText('Exact weekly figures', { exact: true }).click();
    if (executive) {
      await expect(page.getByRole('link', { name: 'Explore team collaboration' })).toHaveAttribute('href', '/app/work-network');
      const company = page.getByRole('heading', { name: 'Whole organisation' }).locator('..');
      const managers = page.getByRole('heading', { name: 'Managers as one team' }).locator('..');
      await expect(company).toBeVisible();
      await expect(managers).toBeVisible();
      await expect(managers.locator('dd').first()).toHaveText('12 h');
      await expect(page.getByRole('table', { name: 'Managers as one team' }).getByRole('row')).toHaveCount(5);
      await expect(calendarChart.locator('[data-series="company"]')).toHaveCount(1);
      await expect(calendarChart.locator('[data-series="managers"]')).toHaveCount(1);
      await expect(page.getByText('More time was set aside for meetings')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'My results', exact: true })).toHaveCount(0);
      if (page.viewportSize()!.width > 1024) {
        const [leftCard, rightCard] = await Promise.all([company.boundingBox(), managers.boundingBox()]);
        expect(leftCard!.y).toBeCloseTo(rightCard!.y);
        expect(rightCard!.x).toBeGreaterThan(leftCard!.x);
      }
    } else {
      const personal = page.getByRole('heading', { name: 'My results', exact: true }).locator('..');
      await expect(page.getByRole('heading', { name: 'My team excluding me' })).toBeVisible();
      await expect(personal).toBeVisible();
      await expect(personal.locator('dd').first()).toHaveText('8 h');
      const toggle = page.getByRole('checkbox', { name: 'Include me in the team workload cards' });
      await expect(toggle).not.toBeChecked();
      await expect(toggle).toHaveAccessibleDescription(/Your own figures and the weekly summary stay the same/);
      await toggle.check();
      const team = page.getByRole('heading', { name: 'My team including me' }).locator('..');
      await expect(team).toBeVisible();
      await expect(team.locator('dd').first()).toHaveText('6 h');
      await expect(page.getByRole('table', { name: 'My team including me' }).getByRole('row').last()).toContainText('6 h');
      await expect(calendarChart.locator('[data-series="team"]')).toHaveCount(0);
      await expect(calendarChart.locator('[data-series="teamIncludingMe"]')).toHaveCount(1);
      await expect(calendarChart.locator('[data-series="personal"]')).toHaveCount(1);
      await expect(personal.locator('dd').first()).toHaveText('8 h');
      await expect(page.getByText('More time was set aside for meetings')).toBeVisible();
      await page.getByRole('button', { name: 'Record a decision', exact: true }).click();
      await expect(page.locator('details[open]').filter({ hasText: 'These separate reports have their own measures' }))
        .toContainText('The workload setting “Include me” does not change them.');
      await expect(page.getByRole('heading', { name: 'Managers as one team' })).toHaveCount(0);
    }
    const sizes = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]);
    expect(sizes[1]).toBeLessThanOrEqual(sizes[0]);
  });
}

test('a saved manager email link opens that report, not this week’s numbers', async ({ page }) => {
  const account = { name: 'QA manager', role: 'team_member', orgId: 'example-org', id: 'manager-1' };
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, account);
  const seen: string[] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    seen.push(path);
    if (path === '/api/auth/me') return route.fulfill({ json: account });
    if (path.endsWith('/me/digests/2026-11-23')) {
      return route.fulfill({
        json: {
          locale: 'et',
          period: { start: '2026-11-23', end: '2026-11-29' },
          teams: [{ teamName: 'Pilootmeeskond', findings: [], figures: [{ label: 'Koosolekuaeg', value: 7.3, unit: 'h' }] }],
          missing: 0,
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/app/manager?week=2026-11-23#saved-report');
  await expect(page.getByRole('heading', { name: 'Sinu tiimi nädal' })).toBeVisible();
  await expect(page.getByText('2026-11-23 – 2026-11-29')).toBeVisible();
  await expect(page.getByText('Koosolekuaeg: 7,3 h')).toBeVisible();
  expect(seen).not.toContain('/api/manager-intelligence/me/teams');
});
