import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { test, expect, vi } from 'vitest';
import CeoSummary from '../CeoSummary';
import ExecutiveSummary from './ExecutiveSummary';
import api from '../../utils/api';

vi.mock('../../utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../utils/authContext', () => ({
  getAuthenticatedContext: async () => ({ orgId: 'approved', user: { role: 'hr_admin' } }),
}));
vi.mock('../../components/app/AppShell', () => ({
  default: ({ children }) => <main>{children}</main>,
  PageHeader: ({ title }) => <h1>{title}</h1>,
}));

test('old shared links do not look up or pass a bearer token into the current dashboard', () => {
  const fetch = vi.spyOn(window, 'fetch');
  try {
    render(
      <MemoryRouter initialEntries={['/ceo-summary/old-secret']}>
        <CeoSummary />
      </MemoryRouter>
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', '/app/executive-summary');
    expect(screen.queryByText(/old-secret/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('the Estonian executive review shows Teams, labels missing email and shares a sign-in URL only', async () => {
  api.get.mockResolvedValueOnce({
    data: {
      locale: 'et',
      timezone: 'Europe/Tallinn',
      controlSummary: { due: 0 },
      workPatterns: {
        state: 'observed',
        periodStart: '2026-07-05T21:00:00Z',
        periodEnd: '2026-07-12T21:00:00Z',
        metrics: [
          { key: 'teams_after_hours', current: 43, delta: 8, unit: 'count' },
          { key: 'email_sent', current: null, delta: null, unit: 'count' },
        ],
      },
    },
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    render(
      <MemoryRouter>
        <ExecutiveSummary />
      </MemoryRouter>
    );
    expect(await screen.findByText('43')).toBeVisible();
    expect(screen.getByText('Outlookis saadetud kirjad')).toBeVisible();
    expect(screen.getByText(/Leppige kokku/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Kopeeri juhtkonna/ }));
    expect(await screen.findByText(/Avamiseks on vaja ligipääsuõigust/)).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(window.location.origin + '/app/executive-summary');
    expect(api.post).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete navigator.clipboard;
  }
});
