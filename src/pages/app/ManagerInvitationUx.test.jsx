import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../../utils/api';
import ManagerInvitation from './ManagerInvitation';

vi.mock('../../utils/api', () => ({ default: { post: vi.fn() } }));

const page = () =>
  render(
    <MemoryRouter initialEntries={['/app/manager/invite']}>
      <Routes>
        <Route path="/app/manager/invite" element={<ManagerInvitation />} />
        <Route path="/app/manager" element={<h1>Minu tiim</h1>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sessionStorage.setItem('signaltrue_manager_invite_token', 'test-invite');
  sessionStorage.setItem('signaltrue_invite_language', 'et');
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('manager invitation entry point', () => {
  it('lets a first-time manager create a password and then directs them to sign in', async () => {
    api.post.mockResolvedValue({ data: {} });
    page();
    expect(screen.getByText(/1\. samm 2-st/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Logi sisse töömeiliga' })).toHaveAttribute(
      'href',
      '/login'
    );
    expect(screen.queryByRole('button', { name: 'Loo konto' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Esimest korda siin/ }));
    fireEvent.change(screen.getByLabelText('Uus parool töömeiliga seotud kontole'), {
      target: { value: 'sample-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Loo konto' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Konto on valmis');
    expect(api.post).toHaveBeenCalledWith('/manager-intelligence/invitations/claim', {
      token: 'test-invite',
      password: 'sample-password',
    });
    expect(screen.queryByRole('button', { name: 'Võta kutse vastu' })).not.toBeInTheDocument();
  });

  it('opens the team only after a signed-in manager explicitly accepts', async () => {
    localStorage.setItem('token', 'synthetic-signed-in-session');
    api.post.mockImplementation((route) =>
      Promise.resolve({
        data: route.endsWith('/inspect')
          ? { teamName: 'Näidistiim', locale: 'et', expiresAt: '2026-12-17' }
          : {},
      })
    );
    page();
    expect(await screen.findByText(/2\. samm 2-st/)).toBeVisible();
    expect(screen.getByText('Näidistiim')).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Võta kutse vastu' }));
    expect(await screen.findByRole('heading', { name: 'Minu tiim' })).toBeVisible();
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/manager-intelligence/invitations/respond', {
        token: 'test-invite',
        accept: true,
      });
      expect(sessionStorage.getItem('signaltrue_manager_invite_token')).toBeNull();
    });
  });
});
