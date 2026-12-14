import { expect, test } from '@playwright/test';

test('saved four-week report uses the chosen group and never turns a flagged value into a recommendation', async ({
  page,
}) => {
  const account = { name: 'Test HR', role: 'hr_admin', orgId: 'example', id: 'hr-1' };
  const id = '0123456789abcdef01234567';
  const older = '0123456789abcdef01234568';
  const januaryDates = { start: '2026-11-10T00:00:00Z', end: '2026-12-08T00:00:00Z' };
  const points = [0, 7, 14, 21].map((days, index) => ({
    start: new Date(+new Date(januaryDates.start) + days * 86_400_000).toISOString(),
    value: [21.3, 18, 19.3, 42.7][index],
    flagged: index === 3,
    continuous: index === 1,
  }));
  const main = {
    key: 'meeting_hours',
    current: 42.7,
    previous: null,
    baseline: 20,
    unit: 'h',
    sources: ['Outlook'],
    contributors: 14,
    population: 14,
    points,
    status: 'review',
  };
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, account);
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: account });
    if (url.pathname.endsWith('/work-patterns-28')) {
      const requested = url.searchParams.get('report');
      if (url.searchParams.get('format') === 'email') {
        return route.fulfill({
          contentType: 'text/html',
          body: '<h1>Same saved email: ' + requested + '</h1>',
        });
      }
      return route.fulfill({
        json: {
          report: {
            id: requested || id,
            orgName: 'Test organisation',
            locale: 'en',
            timezone: 'UTC',
            periodStart: januaryDates.start,
            periodEnd: januaryDates.end,
            latestWeekStart: points[3].start,
            groups: [
              {
                key: 'organisation',
                metrics: [main],
                calendarReview: { entryCount: 1, longestMinutes: 1635 },
              },
              {
                key: 'managers',
                metrics: [
                  {
                    ...main,
                    current: 8,
                    status: 'comparable',
                    previous: 9,
                    points: points.map((p, i) => ({
                      ...p,
                      value: [7, 9, 9, 8][i],
                      flagged: false,
                    })),
                  },
                ],
              },
            ],
          },
          supportPreview: true,
          history: [id, older].map((value) => ({
            id: value,
            periodStart: januaryDates.start,
            periodEnd: januaryDates.end,
          })),
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/app/overview');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('Superadmin preview.');
  await expect(page.getByLabel('Period · last four weeks')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Review ongoing actions' })).toHaveAttribute(
    'href',
    '/app/actions#reviews'
  );
  await expect(
    page.getByRole('heading', { name: 'Review the latest week’s measures' })
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Open this exact four-week report' })
  ).toHaveAttribute('href', '/app/latest-brief?report=' + id + '&group=organisation');
  await page.getByRole('link', { name: 'Open this exact four-week report' }).click();
  await expect(page.getByRole('heading', { name: 'How did work patterns change?' })).toBeVisible();
  await expect(
    page.getByText(/42\.7 h|27 h 15 min|Needs data review|Check the calendar/)
  ).toHaveCount(0);
  const trend = page.getByRole('img', { name: 'Scheduled meeting time per calendar contributor' });
  await expect(trend.locator('[data-trend-segment="comparable"]')).toHaveCount(1);
  await expect(trend.locator('[data-trend-segment="different-coverage"]')).toHaveCount(1);
  await expect(trend.locator('circle')).toHaveCount(3);
  await page.locator('summary').getByText('What does this mean?').click();
  await expect(
    page.getByText(
      /Single-participant entries are excluded and overlaps count once\. Attendance is unknown\./
    )
  ).toBeVisible();
  const dimensions = await page.evaluate(() => [
    document.documentElement.clientWidth,
    document.documentElement.scrollWidth,
  ]);
  expect(dimensions[1]).toBeLessThanOrEqual(dimensions[0]);
  await page.getByLabel('Group').selectOption('managers');
  await expect(page.getByText('8 h', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Email preview' })).toHaveCount(0);
  await page.getByLabel('Period · last four weeks').selectOption(older);
  await expect(page).toHaveURL(new RegExp('report=' + older));
  await page.getByLabel('Group').selectOption('organisation');
  await expect(page.getByRole('link', { name: 'Email preview' })).toHaveAttribute(
    'href',
    '/app/latest-brief?report=' + older + '&group=organisation&format=email'
  );
  await page.getByRole('link', { name: 'Email preview' }).click();
  await expect(
    page.frameLocator('iframe').getByRole('heading', { name: 'Same saved email: ' + older })
  ).toBeVisible();
});

test('private report link preserves its exact report through the sign-in entry', async ({
  page,
}) => {
  const report = '0123456789abcdef01234567';
  await page.goto('/app/latest-brief?report=' + report);
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => window.history.state?.usr?.savedReport)).toBe(report);
});
