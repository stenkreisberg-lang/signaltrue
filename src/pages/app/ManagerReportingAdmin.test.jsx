import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import api from '../../utils/api';
import ManagerReportingAdmin from './ManagerReportingAdmin';
vi.mock('../../utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../components/app/AppShell', () => ({
  default: ({ children }) => children,
  PageHeader: () => null,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('offers only the HR-approved paired invitation and leaves other disabled teams alone', async () => {
  const directory = {
    locale: 'et',
    timezone: 'Europe/Tallinn',
    users: [{ id: 'viewer', name: 'Director' }],
    teams: [
      { id: 'self', name: 'Executive', analyticsEnabled: false },
      { id: 'disabled', name: 'Other', analyticsEnabled: false },
    ],
    assignments: [
      {
        id: 'selected',
        managerUserId: 'viewer',
        teamId: 'self',
        status: 'pending',
        leadershipDepartments: [{ id: 'office', name: 'Administratsioon' }],
      },
      { id: 'blocked', managerUserId: 'other', teamId: 'disabled', status: 'pending' },
    ],
  };
  api.get.mockImplementation(async (url) => ({
    data: url.endsWith('/directory') ? directory : { teams: [] },
  }));
  api.post.mockResolvedValue({ data: { status: 'invited' } });
  render(
    <MemoryRouter>
      <ManagerReportingAdmin />
    </MemoryRouter>
  );
  const selection = await screen.findByLabelText('Lisatiim');
  expect(selection).toHaveValue('office');
  expect(screen.getByText('Eraldi aruanded osakonnajuhtide ja valitud tiimi kohta')).toBeVisible();
  expect(screen.getAllByText(/Tiimi analüüs on välja lülitatud/)).toHaveLength(1);
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Saada kutse' }));
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith(
      '/manager-intelligence/admin/assignments/selected/invite',
      { reportTeamId: 'office' }
    )
  );
});
