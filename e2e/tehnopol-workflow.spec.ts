import { expect, test } from '@playwright/test';

const account = {
  name: 'Test HR',
  role: 'hr_admin',
  orgId: 'company-test',
  id: 'hr-1',
  reportLanguage: 'et',
};
const teams = [
  {
    id: 'team-one',
    _id: 'team-one',
    name: 'Tiim A',
    memberCount: 2,
    verifiedAt: '2026-12-01',
    formalManagerUserId: 'manager-1',
  },
  { id: 'team-two', _id: 'team-two', name: 'Tiim B', memberCount: 1 },
];
const structure = {
  teams,
  people: [
    {
      id: 'manager-1',
      name: 'Tiimijuht',
      teamId: 'team-one',
      email: 'manager@example.test',
      accountStatus: 'active',
    },
    {
      id: 'employee-1',
      name: 'Tiimita töötaja',
      teamId: null,
      email: 'employee@example.test',
      accountStatus: 'active',
    },
  ],
  summary: { employees: 2, teams: 2, unassigned: 1, pendingAccounts: 0, unverifiedTeams: 1 },
  organisation: { approvedReportRecipients: [], recipientsReviewedAt: '2026-12-02' },
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, account);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const responses: Record<string, unknown> = {
      '/api/auth/me': account,
      '/api/organisation-structure': structure,
      '/api/manager-intelligence/admin/directory': {
        teams,
        users: structure.people,
        locale: 'et',
        assignments: [
          { id: 'a', teamId: 'team-one', managerUserId: 'manager-1', status: 'pending' },
          { id: 'b', teamId: 'team-one', managerUserId: 'manager-1', status: 'invited' },
          { id: 'c', teamId: 'team-one', managerUserId: 'manager-1', status: 'active' },
        ],
      },
      '/api/integration-dashboard/status': {
        setup: { teams: { minimumSize: 2 } },
        integrations: [
          {
            type: 'microsoft-outlook',
            name: 'Outlook',
            status: 'connected',
            measurementStatus: {
              state: 'measuring',
              label: 'Recent stored events',
              verified: true,
            },
          },
          {
            type: 'microsoft-teams',
            name: 'Teams',
            status: 'connected',
            measurementStatus: {
              state: 'unattributed_events',
              label: 'Events need employee mapping',
              verified: false,
            },
          },
        ],
      },
      '/api/interventions/org/company-test': {
        interventions: [
          {
            _id: 'one',
            title: 'Lühenda esmaspäevast koosolekut',
            status: 'active',
            recheckDate: null,
            decision: { ownerName: 'Testijuht' },
            targetMetricLabel: 'Koosolekutunnid',
            outcomeDelta: { metricBefore: 12 },
          },
          {
            _id: 'two',
            title: 'Kaitse trükikuu kalendriaega',
            status: 'completed',
            decision: { ownerName: 'Testijuht' },
            outcomeDelta: { metricBefore: 12, metricAfter: 8, percentChange: -33.3 },
            reviews: [{ interpretation: 'improved', measuredAt: '2026-12-01' }],
          },
        ],
      },
      '/api/signals/org/company-test': { signals: [] },
      '/api/team-management/organization': teams,
    };
    return Object.hasOwn(responses, pathname)
      ? route.fulfill({ json: responses[pathname] })
      : route.fulfill({ status: 404, json: {} });
  });
});

test('coverage distinguishes connected from measured and points HR to employee mapping', async ({
  page,
}) => {
  await page.goto('/app/signal-coverage#source-status');
  await expect(
    page.getByText('Ühendatud allikaid, mille hiljutised andmed pole kinnitatud: 1')
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Töötajate tiimid' })).toHaveAttribute(
    'href',
    '/app/employees#employee-mapping'
  );
  await expect(page.getByText(/ei kinnita, et kindla tiimi/)).toBeVisible();
});

test('organisation separates roster verification from invitation acceptance', async ({ page }) => {
  await page.goto('/app/employees');
  await expect(
    page.getByRole('heading', { name: 'Kontrollid enne tulemuste jagamist' })
  ).toBeVisible();
  await page.getByRole('link', { name: '2. Kontrolli töötajate tiime' }).click();
  await expect(page.getByRole('button', { name: /Tiimita töötaja/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Tiimijuht manager@/ })).toHaveCount(0);
  await page.getByRole('link', { name: '3. Kontrolli juhtide kutseid eraldi' }).click();
  await expect(page.getByRole('heading', { name: 'Kutsete seis' })).toBeVisible();
  await expect(
    page.getByText('Vastu võetud kutse ei kinnita, et tiimi aruandes on piisavalt andmeid.')
  ).toBeVisible();
  await expect(page.getByText(/Tiimid, millel pole struktuuris juhti: Tiim B/)).toBeVisible();
});

test('action follow-through shows the named owner, baseline and interpretation', async ({
  page,
}) => {
  await page.goto('/app/actions#reviews');
  await expect(page.getByRole('heading', { name: 'Tegevused ja järelkontroll' })).toBeVisible();
  const openAction = page
    .getByRole('article')
    .filter({ hasText: 'Lühenda esmaspäevast koosolekut' });
  await expect(openAction.getByText('Vastutaja: Testijuht')).toBeVisible();
  await expect(openAction.getByText('Järelkontroll: Kuupäev määramata')).toBeVisible();
  await expect(openAction.getByRole('button', { name: 'Ootab järelkontrolli' })).toBeDisabled();
  const reviewed = page.getByRole('article').filter({ hasText: 'Kaitse trükikuu kalendriaega' });
  await expect(reviewed.getByText('Paranes')).toBeVisible();
  await expect(reviewed.getByText(/Võrdlus: 12 → 8/)).toBeVisible();
  await page.getByRole('button', { name: 'Lisa tegevus' }).click();
  await expect(page.getByRole('textbox', { name: 'Vastutaja' })).toHaveValue('');
});
