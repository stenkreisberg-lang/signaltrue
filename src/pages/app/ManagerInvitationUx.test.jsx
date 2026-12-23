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
    api.post
      .mockResolvedValueOnce({ data: { needsPassword: true } })
      .mockResolvedValueOnce({ data: { email: 'test@example.test' } });
    page();
    expect(await screen.findByText(/1\. samm 2-st/)).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Logi sisse töömeiliga' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Uus parool töömeiliga seotud kontole'), {
      target: { value: 'sample-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Loo konto' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Konto on valmis');
    expect(screen.getByRole('link', { name: 'Logi sisse töömeiliga' })).toHaveAttribute(
      'href',
      '/login'
    );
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

it('recovers a pending invitation from a different workspace without claiming or accepting it', async () => {
  localStorage.setItem('token', 'other-account');
  localStorage.setItem('orgId', 'other-workspace');
  api.post
    .mockRejectedValueOnce({ response: { status: 403 } })
    .mockResolvedValue({ data: { needsPassword: true } });
  page();
  const button = await screen.findByRole('button', { name: 'Vaheta kontot ja jätka' });
  expect(localStorage.getItem('token')).toBe('other-account');
  fireEvent.click(button);
  expect(await screen.findByLabelText('Uus parool töömeiliga seotud kontole')).toBeVisible();
  expect(localStorage.getItem('token')).toBeNull();
  expect(localStorage.getItem('orgId')).toBeNull();
  expect(sessionStorage.getItem('signaltrue_manager_invite_token')).toBe('test-invite');
  expect(api.post.mock.calls.map(([url]) => url.split('/').pop())).toEqual([
    'inspect',
    'entry',
    'entry',
  ]);
});

it('clears expired invitations, preventing a redirect loop on the next login', async () => {
  api.post.mockRejectedValueOnce({ response: { status: 403 } });
  page();
  expect(await screen.findByRole('alert')).toHaveTextContent('See kutse ei kehti enam');
  expect(sessionStorage.getItem('signaltrue_manager_invite_token')).toBeNull();
});
