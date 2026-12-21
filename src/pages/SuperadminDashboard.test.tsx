import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import api from '../utils/api';
import SuperadminDashboard from './SuperadminDashboard';

vi.mock('../utils/api', () => ({ default: { get: vi.fn() } }));

afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

function dashboard(role: string) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === '/auth/me') return { data: { role } };
    if (path === '/superadmin/stats') return { data: null };
    return { data: { organizations: [], users: [] } };
  });
  render(
    <MemoryRouter>
      <SuperadminDashboard />
    </MemoryRouter>
  );
}

test('returning from a client session works after the cached identity is removed', async () => {
  localStorage.removeItem('user');
  dashboard('master_admin');
  expect(await screen.findByText('Superadmin')).toBeTruthy();
  expect(api.get).toHaveBeenCalledWith('/superadmin/organizations');
});

test('a stale local master role never authorises the dashboard', async () => {
  localStorage.setItem('user', JSON.stringify({ role: 'master_admin' }));
  dashboard('hr_admin');
  expect(await screen.findByText('Access Denied')).toBeTruthy();
  expect(api.get).toHaveBeenCalledTimes(1);
});
