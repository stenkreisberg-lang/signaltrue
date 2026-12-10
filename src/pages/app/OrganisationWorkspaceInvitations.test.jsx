import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import OrganisationWorkspace from './OrganisationWorkspace';
import api from '../../utils/api';

vi.mock('../../utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

const teamA = {
  id: 'team-a',
  name: 'Kiirendi',
  formalManagerUserId: 'ana',
  verifiedAt: '2026-01-01',
  memberCount: 2,
};
const teamB = {
  id: 'team-b',
  name: 'Haldus',
  formalManagerUserId: 'uku',
  verifiedAt: '2026-01-01',
  memberCount: 2,
};
const exact = { id: 'right', teamId: teamA.id, managerUserId: 'ana', status: 'pending' };
const wrongManager = { ...exact, id: 'wrong-a', managerUserId: 'uku' };
const wrongTeam = { ...exact, id: 'wrong-b', teamId: teamB.id };
const directoryPath = '/manager-intelligence/admin/directory';
const invitePath = '/manager-intelligence/admin/assignments/right/invite';

function renderWorkspace(assignments, { error = false } = {}) {
  api.get.mockImplementation(async (path) => {
    if (path === directoryPath) {
      if (error) throw new Error('Forbidden');
      return { data: { assignments } };
    }
    if (path !== '/organisation-structure') throw new Error('Unexpected request: ' + path);
    return {
      data: {
        teams: [teamA, teamB],
        people: [
          { id: 'ana', name: 'Anne', email: 'anne@example.test', accountStatus: 'pending' },
          { id: 'uku', name: 'Uku', email: 'uku@example.test', accountStatus: 'pending' },
        ],
        summary: { employees: 4, teams: 2, pendingAccounts: 2, unverifiedTeams: 0 },
        organisation: { minimum: 2, approvedReportRecipients: [] },
      },
    };
  });
  render(
    <MemoryRouter initialEntries={['/app/employees']}>
      <OrganisationWorkspace locale="et" />
    </MemoryRouter>
  );
}

test('HR sends only the prepared assignment for that exact team and formal manager', async () => {
  let complete;
  api.post.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    })
  );
  renderWorkspace([wrongManager, wrongTeam, exact]);
  expect(screen.getByRole('link', { name: 'Saada tiimijuhtidele kutsed' })).toHaveAttribute(
    'href',
    '#team-structure'
  );
  const first = within(await screen.findByRole('group', { name: 'Kiirendi' }));
  const second = within(screen.getByRole('group', { name: 'Haldus' }));
  const send = await first.findByRole('button', { name: 'Saada kutse' });
  expect(first.getByText('Saatmata')).toBeInTheDocument();
  expect(second.queryByRole('button', { name: 'Saada kutse' })).not.toBeInTheDocument();
  fireEvent.click(send);
  expect(first.getByRole('button', { name: 'Saadan…' })).toBeDisabled();
  fireEvent.click(send);
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith(invitePath);
  complete({ data: { status: 'invited' } });
  expect(await first.findByText('Ootab vastuvõtmist')).toBeInTheDocument();
  expect(first.queryByRole('button', { name: 'Saada kutse' })).not.toBeInTheDocument();
});

test('unexpected or ambiguous data never exposes a send shortcut', async () => {
  renderWorkspace([wrongManager, wrongTeam, exact, { ...exact, id: 'duplicate' }]);
  const first = within(await screen.findByRole('group', { name: 'Kiirendi' }));
  expect(await first.findByRole('link', { name: 'Halda tiimijuhi ligipääsu' })).toHaveAttribute(
    'href',
    '/app/admin/manager-reporting#invitations'
  );
  expect(screen.queryByRole('button', { name: 'Saada kutse' })).not.toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

test('an active assignment remains active and cannot be sent again', async () => {
  renderWorkspace([{ ...exact, status: 'active' }]);
  const first = within(await screen.findByRole('group', { name: 'Kiirendi' }));
  expect(await first.findByText('Ligipääs aktiivne')).toBeInTheDocument();
  expect(first.queryByRole('button', { name: 'Saada kutse' })).not.toBeInTheDocument();
});

test('a directory failure still leaves the team roster and the manage-invitations fallback', async () => {
  renderWorkspace(null, { error: true });
  expect(await screen.findByRole('group', { name: 'Kiirendi' })).toBeInTheDocument();
  expect(await screen.findByText('Kutsete seisu ei saanud laadida.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ava kõik kutsed' })).toHaveAttribute(
    'href',
    '/app/admin/manager-reporting#invitations'
  );
  expect(api.post).not.toHaveBeenCalled();
});

test('no successful dispatch is claimed when the invitation request fails', async () => {
  api.post.mockRejectedValue(new Error('Network failed'));
  renderWorkspace([exact]);
  fireEvent.click(await screen.findByRole('button', { name: 'Saada kutse' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Kutse saatmist ei õnnestunud kinnitada'
  );
  await waitFor(() =>
    expect(api.get.mock.calls.filter(([path]) => path === directoryPath)).toHaveLength(2)
  );
  expect(screen.queryByText('Ootab vastuvõtmist')).not.toBeInTheDocument();
  expect(api.post).toHaveBeenCalledTimes(1);
});
