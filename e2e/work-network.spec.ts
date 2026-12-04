import { expect, test } from '@playwright/test';

test('Tehnopol collaboration ranks separate sources and does not infer a comparison', async ({
  page,
}) => {
  const account = {
    name: 'Test HR',
    role: 'hr_admin',
    orgId: 'example',
    id: 'hr-1',
    reportLanguage: 'et',
  };
  const makeEdge = (
    id: string,
    teamBName: string,
    meetingHours: number,
    difference: number | null
  ) => ({
    id,
    teamAName: 'Turundus',
    teamBName,
    meetingHours,
    messageCount: 12345,
    meetingEvidence: { value: meetingHours, difference, sourceLabels: ['Outlook'] },
    messageEvidence: null,
  });
  const network = {
    period: { days: 28, currentStart: '2026-11-06T09:00:00Z', currentEnd: '2026-12-04T09:00:00Z' },
    readiness: { ready: true, score: 90, label: 'Ready' },
    summary: { measuredTeams: 3, measurableOrganizerLinks: 14, measurableInviteResponses: 11 },
    actualEdges: [makeEdge('b', 'Haldus', 6, null), makeEdge('a', 'Kiirendi', 14, 2)],
    nodes: [],
    formalEdges: [],
    insights: [],
    leadershipQuestions: [],
    teamDemand: [
      {
        id: 't',
        name: 'Turundus',
        memberCount: 7,
        sentAttendeeHours: 6,
        receivedAttendeeHours: 10,
        netReceivedAttendeeHours: 4,
        partnerCount: 2,
      },
    ],
  };
  await page.addInitScript((profile) => {
    localStorage.setItem('token', 'local-test-session');
    localStorage.setItem('user', JSON.stringify(profile));
  }, account);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill({ json: account });
    if (pathname === '/api/work-network') return route.fulfill({ json: network });
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/app/work-network');
  await expect(page.getByRole('heading', { name: 'Tiimide koostöö', exact: true })).toBeVisible();
  const top = page.getByRole('region', { name: 'Millised tiimid teevad kõige rohkem koostööd?' });
  await expect(top.getByRole('listitem').first()).toContainText('Turundus ↔ Kiirendi');
  await expect(top.getByRole('listitem').first()).toContainText('+2 h');
  await expect(top.getByRole('listitem').nth(1)).toContainText(
    'Võrreldavad varasemad andmed puuduvad'
  );
  await expect(
    top.getByText('See ei tähenda, et sõnumeid ei saadetud.', { exact: false })
  ).toBeVisible();
  await expect(top.getByText('12345')).toHaveCount(0);

  const map = page.getByText('Vaata koostöökaarti ja koosolekute tabelit');
  await expect(
    page.getByRole('heading', { name: 'Tiimidevaheliste koosolekute tabel' })
  ).toBeHidden();
  await map.click();
  await expect(
    page.getByRole('heading', { name: 'Tiimidevaheliste koosolekute tabel' })
  ).toBeVisible();
  await page.getByText('Kuidas vahet arvutatakse?').click();
  await expect(page.getByText('Näiteks 10 saadud tundi', { exact: false })).toBeVisible();

  const dimensions = await page.evaluate(() => [
    document.documentElement.clientWidth,
    document.documentElement.scrollWidth,
  ]);
  expect(dimensions[1]).toBeLessThanOrEqual(dimensions[0]);
});
