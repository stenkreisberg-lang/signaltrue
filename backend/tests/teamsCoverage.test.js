import { test, afterEach, expect, jest } from '@jest/globals';
import { MicrosoftAdapter, teamsChannelPacer, fetchGraphCollection } from '../services/coreIntegrationAdapters.js';
import { teamsPollEvidence, countTeamsFailure } from '../services/teamsCoverage.js';
import { deriveSourceMeasurementStatus } from '../services/sourceMeasurementStatus.js';
import { MICROSOFT_TEAMS_APPLICATION_ROLES } from '../config/microsoftPermissions.js';
import Organization from '../models/organizationModel.js';
import IntegrationConnection from '../models/integrationConnection.js';
import WorkEvent from '../models/workEvent.js';
import User from '../models/user.js';

afterEach(() => jest.restoreAllMocks());
const orgId = '507f1f77bcf86cd799439001';
const start = new Date('2026-01-05T00:00:00Z');
const end = new Date('2026-01-06T00:00:00Z');
const token = (chat) =>
  'x.' +
  Buffer.from(
    JSON.stringify({
      roles: [...MICROSOFT_TEAMS_APPLICATION_ROLES, ...(chat ? ['Chat.Read.All'] : [])],
    })
  ).toString('base64url') +
  '.x';
const users = [{ _id: 'member', externalIds: { microsoftUserId: 'mapped' } }];
const query = (result) => ({ select: () => ({ lean: async () => result }) });
const page = (value) => ({ ok: true, status: 200, json: async () => ({ value }) });
const denied = {
  ok: false,
  status: 403,
  text: async () => JSON.stringify({ error: { code: 'Forbidden', message: 'sensitive' } }),
};
function simulate() {
  jest.spyOn(User, 'find').mockReturnValue(query(users));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  return jest
    .spyOn(global, 'fetch')
    .mockResolvedValueOnce(page([{ id: 'one' }]))
    .mockResolvedValueOnce({ ...denied, status: 404 });
}
const message = {
  id: 'm1',
  messageType: 'message',
  createdDateTime: start.toISOString(),
  chatId: 'abc',
  body: { content: 'sensitive' },
  attachments: [{ content: 'sensitive' }],
  from: { user: { id: 'mapped', displayName: 'sensitive' } },
  mentions: [{ mentionText: 'sensitive', mentioned: { user: { id: 'actor' } } }],
  reactions: [{ user: 'sensitive' }],
};
test('a complete chat read survives a failed channel and drops provider content before combining pages', async () => {
  simulate()
    .mockResolvedValueOnce(denied)
    .mockResolvedValueOnce(page([message]));
  const adapter = new MicrosoftAdapter();
  const events = await adapter.fetchTeamsMessages(token(true), start, end, orgId);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    eventSource: 'teams-chat',
    hasAttachment: true,
    reactionCount: 1,
  });
  expect(JSON.stringify([events, console.warn.mock.calls])).not.toContain('sensitive');
  const coverage = adapter.pendingTeamsCoverage;
  expect(coverage.errorCategories).toMatchObject({
    metadata_unavailable: 1,
    messages_forbidden: 1,
  });
  expect(teamsPollEvidence(coverage)).toMatchObject({ channels: 'partial', chat: 'complete' });
  const [stored] = await adapter.transformToWorkEvents(events, orgId);
  expect(stored.metadata).toMatchObject({
    reactionCount: 1,
    hasAttachment: true,
    isBot: false,
    mentionedUserHashes: [expect.any(String)],
  });
  expect(JSON.stringify(stored)).not.toContain('sensitive');
});
test('no chat fallback without its own application role', async () => {
  const mock = simulate().mockResolvedValueOnce(denied);
  await expect(
    new MicrosoftAdapter().fetchTeamsMessages(token(false), start, end, orgId)
  ).rejects.toMatchObject({ status: 403 });
  expect(mock).toHaveBeenCalledTimes(3);
});
test('failure of both sources cannot certify an empty period', async () => {
  simulate().mockResolvedValueOnce(denied).mockResolvedValueOnce(denied);
  await expect(
    new MicrosoftAdapter().fetchTeamsMessages(token(true), start, end, orgId)
  ).rejects.toMatchObject({ status: 403 });
});
test('channel time limit is exclusive and malformed timestamps are not events', async () => {
  simulate().mockResolvedValueOnce(
    page([
      message,
      { ...message, id: 'end', createdDateTime: end.toISOString() },
      { ...message, id: 'bad', createdDateTime: 'invalid' },
    ])
  );
  const events = await new MicrosoftAdapter().fetchTeamsMessages(token(false), start, end, orgId);
  expect(events.map((e) => e.id)).toEqual(['m1']);
});
const coverage = {
  attemptedUsers: 14,
  syncedUsers: 14,
  teamsDiscovered: 8,
  teamsRead: 5,
  teamsSkipped: 3,
  chatAttemptedUsers: 14,
  chatSyncedUsers: 14,
  errorCategories: { channelMetadata: 2, teamMessages: 3 },
};
test('recent chats do not verify all channels, and absent reads never prove zero', () => {
  const diagnostic = {
    status: 'connected',
    totalUsers: 14,
    mappedUsers: 13,
    storedEvents7d: 20,
    lastSuccessfulSync: end,
    latestEventReceived: start,
  };
  expect(
    deriveSourceMeasurementStatus(
      {},
      { ...diagnostic, teamsPoll: teamsPollEvidence(coverage) },
      end
    ).verified
  ).toBe(false);
  expect(teamsPollEvidence({})).toMatchObject({
    chat: 'unverified',
    channels: 'unverified',
    chatAttempted: null,
  });
  const all = {
    ...coverage,
    teamsRead: 8,
    teamsSkipped: 0,
    errorCategories: { channelMetadata: 0, teamMessages: 0 },
  };
  expect(
    deriveSourceMeasurementStatus({}, { ...diagnostic, teamsPoll: teamsPollEvidence(all) }, end)
      .verified
  ).toBe(true);
  expect(
    teamsPollEvidence({ ...all, errorCategories: { channelMetadata: 2, teamMessages: 0 } }).channels
  ).toBe('partial');
  expect(teamsPollEvidence({ ...all, chatSyncedUsers: 13 })).toMatchObject({
    chat: 'partial',
    channels: 'complete',
  });
});
test('partial reads do not advance the last fully successful connection timestamp or disable sync', async () => {
  const adapter = new MicrosoftAdapter();
  adapter.lastFetchSummary = { sources: { teams: { attempted: true, success: true, coverage } } };
  jest.spyOn(User, 'countDocuments').mockResolvedValue(14);
  jest
    .spyOn(Organization, 'findById')
    .mockReturnValue(
      query({ integrations: { microsoft: { applicationConsentVerifiedAt: start } } })
    );
  const update = jest.spyOn(Organization, 'findByIdAndUpdate').mockResolvedValue({});
  jest.spyOn(WorkEvent, 'countDocuments').mockResolvedValue(20);
  jest.spyOn(WorkEvent, 'distinct').mockResolvedValue(['one']);
  const save = jest.spyOn(IntegrationConnection, 'findOneAndUpdate').mockResolvedValue({});
  await adapter.updateSyncStatus(orgId, true, 20);
  await adapter.updateConnectionCoverage(orgId, []);
  expect(update.mock.calls[0][1].$set['integrations.microsoft.sync.lastStatus']).toBe('partial');
  expect(update.mock.calls[0][1].$set['integrations.microsoft.sync.enabled']).toBeUndefined();
  const set = save.mock.calls[0][1].$set;
  expect(set.status).toBe('connected');
  expect(set['sync.lastSyncStatus']).toBe('partial');
  expect(set['sync.lastSuccessfulSyncAt']).toBeUndefined();
});
test('failure buckets do not contain raw IDs or upstream messages', () => {
  const counts = {};
  for (const status of [429, 503, 500, 402, 400, 410, 418])
    countTeamsFailure(counts, 'messages', { status, message: 'sensitive', graphCode: 'sensitive' });
  expect(counts).toEqual({
    messages_throttled: 1,
    messages_providerFailure: 2,
    messages_paymentRequired: 1,
    messages_invalidRequest: 1,
    messages_unavailable: 1,
    messages_other: 1,
  });
});

test('channel collection paces pages and defers the poll on a long Graph cooldown',async()=>{
  let t = 0;
  const pacer = teamsChannelPacer(()=>t,async ms=>{t+=ms;});
  for(let i=0;i<5;i++)await pacer.wait();
  expect(t).toBe(1100);
  const mock=jest.spyOn(global,'fetch').mockResolvedValue({
    ...denied, status:429, headers:{get:()=> '120'},
  });
  const read=()=>fetchGraphCollection('page','test',{pacer,maxRetryDelayMs:90000});
  await expect(read()).rejects.toMatchObject({status:429});
  await expect(read()).rejects.toMatchObject({status:429});
  expect(mock).toHaveBeenCalledTimes(1);
});
