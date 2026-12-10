import { expect, test } from '@playwright/test';

test('a signed-out HR user returns to the invitation section after login', async ({ page }) => {
  const account = { role: 'hr_admin', name: 'Test HR', id: 'test-hr', orgId: 'test-org' };
  const id = 'a'.repeat(24);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (pathname === '/api/auth/login') {
      return route.fulfill({ headers, json: { token: 'test-only', user: account } });
    }
    if (pathname === '/api/auth/me') return route.fulfill({ json: account });
    if (pathname === '/api/manager-intelligence/admin/directory') {
      return route.fulfill({
        json: { employees: [], teams: [], assignments: [], organization: {} },
      });
    }
    if (pathname === '/api/organisation-structure') {
      return route.fulfill({ json: { teams: [] } });
    }
    if (pathname === '/api/weekly-brief/work-patterns-28') {
      return route.fulfill({ status: 404, json: { message: 'Test report is not stored' } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/app/admin/manager-reporting#invitations');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill('hr@example.test');
  await page.locator('#login-password').fill('test-password-1234');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/admin\/manager-reporting#invitations$/);
  await expect(page.locator('#invitations')).toBeVisible();
  await page.evaluate(() => localStorage.clear());

  await page.goto('/app/latest-brief?report=' + id + '&group=managers');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill('hr@example.test');
  await page.locator('#login-password').fill('test-password-1234');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/app/latest-brief?report=' + id + '&group=managers');
});

test('a configured HR administrator starts in the team workspace', async ({ page }) => {
  const account = { role: 'hr_admin', name: 'Test HR', id: 'test-hr', orgId: 'test-org' };
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'test-only');
    localStorage.setItem('user', JSON.stringify(user));
  }, account);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill({ json: account });
    if (pathname === '/api/onboarding/status') {
      return route.fulfill({
        json: { role: 'hr_admin', setup: { readiness: { connectedSources: 1 } } },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/dashboard');
  await expect(page).toHaveURL('/app/employees');
  await expect(
    page.getByRole('heading', { name: /Organisation & teams|Organisatsioon ja tiimid/ })
  ).toBeVisible();
});
