import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { test, vi } from 'vitest';
import WorkDesign from './WorkDesign';
import api from '../../utils/api';
vi.mock('../../utils/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
function open(teamId) {
  api.get.mockResolvedValueOnce({
    data: {
      role: 'hr',
      locale: 'en',
      groups: [
        { id: 'approved', name: 'Approved team', cards: [], definitions: {} },
        { id: 'other', name: 'Unrelated team', cards: [], definitions: {} },
        { id: 'organisation', name: 'Company total', cards: [], definitions: {} },
      ],
    },
  });
  render(
    <MemoryRouter initialEntries={['/app/insights/' + teamId]}>
      <Routes>
        <Route path="/app/insights/:teamId" element={<WorkDesign />} />
      </Routes>
    </MemoryRouter>
  );
}
test('legacy team bookmark shows only the requested approved group', async () => {
  open('approved');
  expect(await screen.findByRole('heading', { name: /Approved team/ })).toBeVisible();
  expect(screen.queryByText(/Unrelated team|Company total/)).toBeNull();
  expect(api.get).toHaveBeenCalledWith('/work-design', { params: undefined });
  expect(api.post).not.toHaveBeenCalled();
});
test('unavailable team link never substitutes organisation totals or a different team', async () => {
  open('expired');
  expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  expect(screen.queryByText(/Approved team|Unrelated team|Company total/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Return to the overview' })).toHaveAttribute(
    'href',
    '/app/overview'
  );
});
