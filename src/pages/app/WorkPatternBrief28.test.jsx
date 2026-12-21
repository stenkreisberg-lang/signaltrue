import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, test, vi } from 'vitest';
import WeeklyBriefEntry from './WorkPatternBrief28';
import Actions from './Actions';
import api from '../../utils/api';

vi.mock('../../components/app/AppShell', () => ({
  default: ({ children }) => children,
  PageHeader: ({ title, action }) => (
    <header>
      <h1>{title}</h1>
      {action}
    </header>
  ),
}));

vi.mock('../../utils/api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

vi.mock('../../utils/authContext', () => ({
  getAuthenticatedContext: vi.fn(async () => ({
    user: { role: 'hr_admin' },
    orgId: 'org-1',
  })),
  normalizeId: (value) => value,
}));

const saved = '0123456789abcdef01234567';
const points = [3, 10, 17, 24].map((day, i) => ({
  start: `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z`,
  value: 5 + i,
  continuous: i > 0,
}));
const group = {
  key: 'organisation',
  decision: {
    kind: 'meeting_hours',
    headline: 'Meeting time went up',
    evidence: 'From 7 to 8 hours',
    meaning: 'Scheduled time, not attendance',
    action: 'Shorten one recurring meeting',
  },
  metrics: [
    { key: 'meeting_hours', current: 8, unit: 'h', points },
    { key: 'after_hours', current: 4, unit: '%', points },
  ],
};
const data = {
  report: {
    id: saved,
    locale: 'en',
    timezone: 'UTC',
    periodStart: points[0].start,
    latestWeekStart: points[3].start,
    periodEnd: '2026-12-01T00:00:00.000Z',
    groups: [group],
  },
  history: [{ id: saved, periodStart: points[0].start, periodEnd: '2026-12-01T00:00:00.000Z' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation(async (path) => {
    if (path === '/weekly-brief/work-patterns-28') return { data };
    if (path.startsWith('/interventions/')) return { data: { interventions: [] } };
    if (path.startsWith('/signals/')) return { data: { signals: [] } };
    if (path.startsWith('/team-management/')) return { data: [{ _id: 'team-1', name: 'Team A' }] };
    throw new Error('Unexpected mocked route: ' + path);
  });
});

function mount(entry) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/app/overview" element={<WeeklyBriefEntry overview Legacy={() => null} />} />
        <Route path="/app/latest-brief" element={<WeeklyBriefEntry Legacy={() => null} />} />
        <Route path="/app/actions" element={<Actions />} />
      </Routes>
    </MemoryRouter>
  );
}

test('overview shows one decision and its chart, then opens the exact saved report for details', async () => {
  mount('/app/overview');
  expect(await screen.findByRole('heading', { name: group.decision.headline })).toBeVisible();
  expect(screen.getAllByRole('img')).toHaveLength(1);
  expect(screen.queryByLabelText('Period · last four weeks')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'Open this exact four-week report' }));
  expect(
    await screen.findByRole('heading', { name: 'How did work patterns change?' })
  ).toBeVisible();
  expect(api.get).toHaveBeenLastCalledWith('/weekly-brief/work-patterns-28', {
    params: { report: saved },
  });
  expect(screen.getAllByRole('img')).toHaveLength(2);
});

test('recording a report decision opens a draft without creating an action or guessing a team and metric', async () => {
  mount('/app/latest-brief?report=' + saved + '&group=organisation');
  fireEvent.click(await screen.findByRole('link', { name: 'Record the next step' }));
  expect(await screen.findByRole('heading', { name: 'Plan a change' })).toBeVisible();
  expect(screen.getByLabelText('Action title')).toHaveValue(group.decision.action);
  expect(screen.getByLabelText('Decision rationale').value).toContain(group.decision.evidence);
  const teamSelect = screen.getByRole('combobox', { name: 'Team' });
  expect(teamSelect).toHaveValue('');
  expect(within(teamSelect).getByRole('option', { name: 'Team A' })).toBeInTheDocument();
  expect(screen.getByLabelText('Metric to re-measure')).toHaveValue('');
  expect(screen.getByLabelText('Named owner')).toHaveValue('');
  expect(api.post).not.toHaveBeenCalled();
});

test('support QA shows an isolated email and verification status without sending', async () => {
  api.get.mockResolvedValueOnce({
    data: {
      preview: true,
      html: '<p>Kontroll</p>',
      checks: { mailPermission: 'missing', recipients: 1, qaConfigured: true },
    },
  });
  mount('/app/latest-brief?previewOrg=' + saved);
  expect(await screen.findByTitle('Weekly email')).toHaveAttribute('sandbox', '');
  const toggle = screen.getByRole('button', { name: /Mobile preview/ });
  fireEvent.click(toggle);
  expect(screen.getByTitle('Weekly email')).toHaveStyle({ maxWidth: '360px' });
  fireEvent.click(toggle);
  expect(screen.getByTitle('Weekly email')).toHaveStyle({ maxWidth: '100%' });
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Mail.ReadBasic.All missing/)).toBeVisible();
  expect(api.post).not.toHaveBeenCalled();
});
test('a protected issue opens a clearly labelled recalculation without linking back to itself', async () => {
  api.get.mockResolvedValueOnce({
    data: { ...data, activityAvailable: true, activity: true, archiveRestricted: true },
  });
  mount('/app/latest-brief?report=' + saved);
  expect(await screen.findByText(/Only recalculated totals/)).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Open saved report' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Email preview' })).toBeNull();
});
test('Outlook counts never acquire an hours suffix and absent data stays unavailable', async () => {
  const metrics = [
    ...group.metrics,
    {
      key: 'email_sent',
      current: 137,
      points,
      unit: 'count',
      population: 38,
      contributors: 36,
      sources: ['Outlook Mail'],
    },
    { key: 'email_after_hours_count', current: 26, points, unit: 'count' },
    { key: 'email_received', current: null, points, status: 'unavailable', unit: 'count' },
  ];
  api.get.mockResolvedValueOnce({
    data: { ...data, report: { ...data.report, groups: [{ ...group, metrics }] } },
  });
  mount('/app/latest-brief?report=' + saved);
  expect(await screen.findByText('137')).toBeVisible();
  expect(screen.getByText('26')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Outlook · emails sent after hours' })).toBeVisible();
  expect(screen.queryByText('137 h')).toBeNull();
  expect(screen.getByText('Outlook mailboxes 38.')).toBeVisible();
  expect(screen.queryByText(/Data available: 36\/38/)).toBeNull();
  expect(screen.getByText(/complete data for every eligible mailbox/)).toBeVisible();
  expect(screen.getAllByText('Insufficient data').length).toBeGreaterThan(0);
});

test('additional metrics are labelled separately from the issued report and respect filters and units', async () => {
  const metrics = [
    ...group.metrics,
    ...[
      ['teams_sent', 'count', 430],
      ['teams_after_hours', 'count', 53],
      ['back_to_back', 'count', 18],
      ['recurring_hours', 'h', 3.5],
      ['email_response_minutes', 'min', 35],
    ].map(([key, unit, current]) => ({ key, unit, current, points })),
  ];
  api.get.mockResolvedValueOnce({
    data: {
      ...data,
      activityAvailable: true,
      activity: true,
      report: { ...data.report, groups: [{ ...group, metrics, teamsWeekend28: 23 }] },
    },
  });
  mount('/app/latest-brief?report=' + saved + '&view=activity');
  const link = await screen.findByRole('link', { name: 'Open saved report' });
  expect(link.getAttribute('href')).not.toContain('view=activity');
  expect(api.get).toHaveBeenCalledWith('/weekly-brief/work-patterns-28', {
    params: { report: saved, view: 'activity' },
  });
  expect(screen.getByText('35 min')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
  expect(screen.getByText('430')).toBeInTheDocument();
  expect(screen.getByText('23')).toBeInTheDocument();
  expect(screen.queryByText('35 min')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Meetings' }));
  expect(screen.getByText('18')).toBeInTheDocument();
  expect(screen.getByText('3.5 h')).toBeInTheDocument();
  expect(screen.queryByText('430')).toBeNull();
});

test('HR can confirm the saved recommendation and inspect the previous result and role comparison', async () => {
  const enhanced = {
    ...group,
    followUp: {
      key: 'meeting_hours',
      action: 'Move one meeting',
      status: 'started',
      before: 9,
      after: 8,
      unit: 'h',
    },
    comparison: {
      roles: [{ key: 'meeting_hours', unit: 'h', employees: 6, managers: 12, organisation: 8 }],
      departments: [{ name: 'West', values: { meeting_hours: 5, focus_time: 7 } }],
    },
  };
  api.get.mockResolvedValueOnce({
    data: {
      ...data,
      actionStatus: 'unconfirmed',
      report: { ...data.report, groups: [enhanced] },
    },
  });
  api.post.mockResolvedValueOnce({ data: { status: 'started' } });
  mount('/app/latest-brief');
  const confirm = await screen.findByRole('button', { name: 'Yes, started' });
  expect(screen.getByText('Move one meeting')).toBeVisible();
  expect(screen.getByText(/9 h → 8 h/)).toBeVisible();
  expect(screen.getByText('Managers and employees')).toBeVisible();
  expect(screen.getByText('West')).toBeVisible();
  fireEvent.click(confirm);
  expect(await screen.findByText('Saved')).toBeVisible();
  expect(confirm).toHaveAttribute('aria-pressed', 'true');
  expect(api.post).toHaveBeenCalledWith('/weekly-brief/work-patterns-28/' + saved + '/action', {
    status: 'started',
  });
});
