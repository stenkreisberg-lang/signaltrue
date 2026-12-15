import React from 'react';
import { render, screen } from '@testing-library/react';
import { it, expect } from 'vitest';
import { MicrosoftDiagnosticsPanel } from './IntegrationDashboard';

it('separates chat reads from incomplete channels on a connected organisation in Estonian', () => {
  render(
    <MicrosoftDiagnosticsPanel
      locale="et"
      diagnostics={{
        sources: {
          teams: {
            source: 'teams',
            status: 'connected',
            teamsRead: 5,
            teamsSkipped: 3,
            teamsPoll: {
              chat: 'complete',
              channels: 'partial',
              chatRead: 14,
              chatAttempted: 14,
              channelMetadataFailures: 2,
            },
          },
        },
      }}
    />
  );
  expect(screen.getByText('Vestluste päringud · kõik päringud õnnestusid')).toBeVisible();
  expect(screen.getByText('Kanalite päringud · osa andmeid puudub')).toBeVisible();
  expect(screen.getByText('14 / 14')).toBeVisible();
  expect(screen.getByText('5 / 3')).toBeVisible();
});
it('does not imply zero chat activity from absent permission', () => {
  render(
    <MicrosoftDiagnosticsPanel
      locale="en"
      diagnostics={{
        sources: {
          teams: {
            source: 'teams',
            status: 'connected',
            teamsPoll: { chat: 'unverified', channels: 'complete', chatAttempted: null },
          },
        },
      }}
    />
  );
  expect(screen.getByText('Chat reads · unverified')).toBeVisible();
  expect(screen.queryByText('0 / 0')).toBeNull();
});
