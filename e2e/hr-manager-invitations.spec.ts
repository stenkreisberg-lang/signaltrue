import { expect, test } from '@playwright/test';

test('HR can send the prepared invitation from the team list', async ({ page }) => {
  const account = {
    name: 'Test HR',
    role: 'hr_admin',
    id: 'test-hr',
    orgId: 'test-org',
    reportLanguage: 'et',
  };
  const id = 'a'.repeat(24);
  const teamId = 'b'.repeat(24);
  const managerId = 'c'.repeat(24);
  const writes: string[] = [];
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, account);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill({ json: account });
    if (pathname === '/api/organisation-structure') {
      return route.fulfill({
        json: {
          teams: [
            {
              id: teamId,
              name: 'Kiirendi',
              formalManagerUserId: managerId,
              memberCount: 2,
              verifiedAt: '2026-01-01',
            },
          ],
          people: [
            {
              id: managerId,
              name: 'Anne Test',
              email: 'anne@example.test',
              accountStatus: 'pending',
            },
          ],
          summary: { employees: 2, teams: 1, pendingAccounts: 1, unverifiedTeams: 0 },
          organisation: { minimum: 2, approvedReportRecipients: [] },
        },
      });
    }
    if (pathname === '/api/manager-intelligence/admin/directory') {
      return route.fulfill({
        json: { assignments: [{ id, managerUserId: managerId, teamId, status: 'pending' }] },
      });
    }
    if (route.request().method() === 'POST') writes.push(pathname);
    if (pathname === '/api/manager-intelligence/admin/assignments/' + id + '/invite') {
      return route.fulfill({ json: { status: 'invited' } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/app/employees');
  await page.getByRole('link', { name: 'Saada tiimijuhtidele kutsed' }).click();
  const row = page.getByRole('group', { name: 'Kiirendi', exact: true });
  await expect(row).toContainText('Anne Test');
  await expect(row).toContainText('Saatmata');
  await row.getByRole('button', { name: 'Saada kutse' }).click();
  await expect(row).toContainText('Ootab vastuvõtmist');
  await expect(row.getByRole('button', { name: 'Saada kutse' })).toHaveCount(0);
  expect(writes).toEqual(['/api/manager-intelligence/admin/assignments/' + id + '/invite']);
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(hasHorizontalOverflow).toBe(false);
});
