import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../../utils/api';
import ManagerTeamDashboard from './ManagerTeamDashboard';

vi.mock('../../utils/api', () => ({ default: { get: vi.fn() } }));
vi.mock('../../components/app/AppShell', () => ({
  default: ({ children }) => children,
}));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

const dates = ['2026-11-16T00:00:00Z', '2026-11-23T00:00:00Z', '2026-11-30T00:00:00Z'];
function fixture(executive) {
  const values = executive
    ? { company: 9, managers: 12 }
    : { team: 4, teamIncludingMe: 6, personal: 8 };
  const group = (meetingHours) => ({ meetingHours, messages: 10 });
  const result = {
    periodStart: dates[1],
    periodEnd: dates[2],
    timezone: 'UTC',
    weeks: dates.slice(0, -1).map((start, index) => ({
      start,
      end: dates[index + 1],
      groups: Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, group(value - (index === 0 ? 2 : 0))])
      ),
      comparisons: Object.fromEntries(
        Object.keys(values).map((key) => [
          key,
          {
            meetingHours: index ? 'comparable' : 'no_baseline',
            messages: index ? 'comparable' : 'no_baseline',
          },
        ])
      ),
    })),
  };
  api.get.mockImplementation((path) => {
    if (path.endsWith('/me/teams'))
      return Promise.resolve({
        data: {
          teams: executive ? [] : [{ teamId: 'team-a', name: 'Pilootmeeskond' }],
          locale: 'et',
          pilotWorkload: { teams: true, executive },
        },
      });
    if (path.endsWith('/deliveries')) return Promise.resolve({ data: { deliveries: [] } });
    if (path.endsWith('/trends')) return Promise.resolve({ data: { eligible: false } });
    return Promise.resolve({ data: result });
  });
  localStorage.setItem('user', JSON.stringify({ role: executive ? 'executive' : 'team_member' }));
  render(
    <MemoryRouter initialEntries={['/app/manager']}>
      <ManagerTeamDashboard />
    </MemoryRouter>
  );
}

describe('role landing and workload scope', () => {
  it('rejects legacy personal and overlapping summaries', async () => {
    fixture(false);
    expect(await screen.findByText('Pilootmeeskond')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Minu tiim', exact: true })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Minu näitajad' })).not.toBeInTheDocument();
    const finding = await screen.findByText('Kalendrisse märgiti rohkem koosolekuaega');
    const card = (name) => within(screen.getByRole('heading', { name }).parentElement);
    expect(
      screen.queryByRole('checkbox', { name: 'Arvesta mind tiimi töökoormuses' })
    ).not.toBeInTheDocument();
    expect(card('Minu tiim ilma minuta').getByText(/4/)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Minu tiim koos minuga' })
    ).not.toBeInTheDocument();
    expect(finding).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Vaata tiimide koostööd' })).not.toBeInTheDocument();
  });

  it('opens the exact saved report without loading newer team figures', async () => {
    api.get.mockResolvedValue({
      data: {
        locale: 'et',
        period: { start: '2026-11-23', end: '2026-11-29' },
        teams: [
          {
            teamName: 'Raportitiim',
            findings: [],
            figures: [{ label: 'Koosolekuaeg', value: 7.3, unit: 'h' }],
          },
        ],
        missing: 0,
      },
    });
    render(
      <MemoryRouter initialEntries={['/app/manager?week=2026-11-23#saved-report']}>
        <ManagerTeamDashboard />
      </MemoryRouter>
    );
    expect(await screen.findByText('Raportitiim')).toBeVisible();
    expect(screen.getByText('2026-11-23 – 2026-11-29')).toBeVisible();
    expect(screen.getByText('Koosolekuaeg: 7,3 h')).toBeVisible();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith('/manager-intelligence/me/digests/2026-11-23');
  });

  it('does not allow subtraction from the organisation total', async () => {
    fixture(true);
    expect(await screen.findByRole('heading', { name: 'Ettevõtte ülevaade' })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Kogu organisatsioon' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Juhtide tiim' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Minu näitajad' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vaata tiimide koostööd' })).toHaveAttribute(
      'href',
      '/app/work-network'
    );
  });
});

it('shows only the two approved group reports for a paired executive appointment', async () => {
  api.get.mockImplementation(async (url) => ({
    data: url.endsWith('/me/teams')
      ? {
          locale: 'et',
          teams: [],
          pilotWorkload: { teams: true, executive: true, paired: true },
        }
      : url.endsWith('/deliveries')
        ? { deliveries: [] }
        : {
            reports: [
              { teamName: 'Osakonnajuhid', html: '<p>First</p>' },
              { teamName: 'Administratsioon', html: '<p>Second</p>' },
            ],
          },
  }));
  render(
    <MemoryRouter>
      <ManagerTeamDashboard />
    </MemoryRouter>
  );
  expect(await screen.findByTitle('Osakonnajuhid')).toHaveAttribute('sandbox', '');
  expect(screen.getByTitle('Administratsioon')).toHaveAttribute('sandbox', '');
  expect(screen.queryByText('Kogu organisatsioon')).not.toBeInTheDocument();
});
