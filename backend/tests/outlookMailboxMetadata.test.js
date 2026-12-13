import { describe, test, expect } from '@jest/globals';
import { canCollectOutlookMail, collectOutlookMailboxMetadata } from '../services/outlookMailboxMetadata.js';
import { computeEmailMetrics } from '../services/integrationMetricsService.js';

describe('Outlook mailbox metadata', () => {
  test('requires explicit opt-in and application metadata permission', () => {
    expect(canCollectOutlookMail(false, ['Mail.ReadBasic.All'])).toBe(false);
    expect(canCollectOutlookMail(true, ['Calendars.Read'])).toBe(false);
    expect(canCollectOutlookMail(true, ['Mail.ReadBasic.All'])).toBe(true);
  });
  test('uses only allowed fields, hashes identifiers, and calculates local after-hours activity', async () => {
    const since = new Date('2026-12-07T00:00:00Z'), until = new Date('2026-12-14T00:00:00Z');
    const events = await collectOutlookMailboxMetadata({
      orgId: 'org', user: { _id: 'user', teamId: 'team', externalIds: { microsoftUserId: 'ms' } }, since, until,
      fetchCollection: async raw => {
        const url = new URL(raw);
        expect(url.searchParams.get('$select')).not.toMatch(/subject|body|attachment/i);
        const sent = url.pathname.includes('sentitems');
        return [{ id: 'provider-id', internetMessageId: 'private-id', conversationId: 'private-thread', [sent ? 'sentDateTime' : 'receivedDateTime']: '2026-12-07T17:00:00Z', subject: 'private', body: 'private' }];
      }
    });
    expect(events.map(e => e.eventType)).toEqual(['email_sent', 'email_received']);
    expect(JSON.stringify(events)).not.toMatch(/private|provider-id/);
    const metrics = computeEmailMetrics([...events, {source:'microsoft-outlook', eventType:'meeting', timestamp:since}], new Date('2026-12-13T00:00:00Z'), {timezone:'Europe/Tallinn',workdayStart:'09:00',workdayEnd:'17:00'});
    expect(metrics.emailSent7d).toBe(1);
    expect(metrics.emailReceived7d).toBe(1);
    expect(metrics.afterHoursSentRatio).toBe(1);
  });
});
