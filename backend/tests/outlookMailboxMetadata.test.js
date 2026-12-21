import { test, expect, jest } from '@jest/globals';
import {
  canCollectOutlookMail,
  applicationRoles,
  mailActivation,
  approvedMailScope,
  eligibleMailboxes,
  graphPages,
  collectOutlookMailboxMetadata,
} from '../services/outlookMailboxMetadata.js';
import { firstMailWindows, mailWindows, probeMailbox } from '../services/outlookMailSync.js';
import { mailEvidence } from '../services/outlookMailEvidence.js';
import { computeMeetingMetrics } from '../services/integrationMetricsService.js';
import { sendWeeklyWithRetry } from '../services/weeklyProviderRetry.js';

const ms = {
  tenantId: 'tenant',
  applicationConsentTenantId: 'tenant',
  scope: 'both',
  applicationConsentVerifiedAt: new Date(),
  applicationConsentStatus: 'connected',
};
const org = { _id: 'org', domain: 'company.test', integrations: { microsoft: ms } };
const user = {
  _id: 'user',
  name: 'Jane Archer',
  email: 'jane.archer@company.test',
  accountStatus: 'pending',
  teamId: 'team',
  externalIds: { microsoftUserId: 'uid' },
};
const entry = { id: 'uid', accountEnabled: true, userType: 'Member', mail: user.email };
const since = new Date('2026-12-06T22:00Z'),
  until = new Date('2026-12-13T22:00Z');
const weeks = [{ start: since, end: until }];
const roles = ['Mail.ReadBasic.All', 'User.Read.All'];
const token = (changes) =>
  'header.' +
  Buffer.from(
    JSON.stringify({
      tid: 'tenant',
      appid: 'app',
      aud: 'https://graph.microsoft.com',
      exp: 2100000000,
      roles,
      ...changes,
    })
  ).toString('base64url') +
  '.signed';
test('requires tenant-bound opt in, current status, token identity and the exact application grant', () => {
  expect(mailActivation(org, 'org:tenant:90')).toBe(90);
  expect(mailActivation(org, 'org:tenant:28')).toBe(28);
  for (const config of ['org', 'org:other:90', 'other:tenant:90', ''])
    expect(mailActivation(org, config)).toBe(0);
  expect(mailActivation({ ...org, lifecycleStatus: 'retired' }, 'org:tenant:90')).toBe(0);
  expect(canCollectOutlookMail(false, roles)).toBe(false);
  expect(canCollectOutlookMail(true, ['Calendars.Read', 'Mail.ReadBasic'])).toBe(false);
  expect(canCollectOutlookMail(true, applicationRoles(token({}), 'tenant', 'app'))).toBe(true);
  for (const claims of [
    { tid: 'wrong' },
    { appid: 'wrong' },
    { aud: 'wrong' },
    { exp: 1 },
    { scp: 'Mail.Read' },
  ])
    expect(applicationRoles(token(claims), 'tenant', 'app')).toEqual([]);
});
test('filters disabled, inactive, service, guest and ambiguous directory identities', () => {
  const eligible = (updates, extra = {}) =>
    eligibleMailboxes([{ ...user, ...updates }], [{ ...entry, ...extra }], org.domain);
  expect(eligible({})).toHaveLength(1);
  expect(eligible({ accountStatus: 'inactive' })).toHaveLength(0);
  for (const extra of [
    { userType: 'Guest' },
    { employeeType: 'Service' },
    { accountEnabled: false },
    { mail: 'other@example.org' },
  ])
    expect(eligible({}, extra)).toHaveLength(0);
  expect(eligibleMailboxes([user, { ...user, _id: 'two' }], [entry], org.domain)).toEqual([]);
});
test('immutable paged reads honour Retry-After, reject redirected tokens and fail closed on partial pages', async () => {
  const url = 'https://graph.microsoft.com/v1.0/users/u/messages?$select=id';
  const sleep = jest.fn(),
    ok = (next) => ({ ok: true, json: async () => ({ value: [{}], '@odata.nextLink': next }) });
  const request = jest
    .fn()
    .mockResolvedValueOnce({ status: 429, headers: { get: () => '3' } })
    .mockResolvedValueOnce(ok(url + '&$skip=1'))
    .mockResolvedValueOnce(ok());
  expect(await graphPages(url, 'fake', { request, sleep })).toHaveLength(2);
  expect(sleep).toHaveBeenCalledWith(3000);
  for (const [, o] of request.mock.calls) expect(o.headers.Prefer).toBe('IdType="ImmutableId"');
  await expect(
    graphPages(url, 'fake', { request: async () => ok('https://example.org') })
  ).rejects.toThrow();
  await expect(
    graphPages(url, 'fake', { request: async () => ok(url + '&$skip=1'), maxPages: 1 })
  ).rejects.toThrow();
});
test('mailbox-wide projection de-duplicates moved messages, skips drafts and half-open boundary and strips sensitive fields', async () => {
  const address = (a) => ({ emailAddress: { address: a } }),
    owner = address(user.email),
    outside = address('elsewhere@other.test');
  const result = await collectOutlookMailboxMetadata({
    orgId: 'org',
    tenantHash: 'hash',
    user,
    addresses: [user.email],
    domain: org.domain,
    since,
    until,
    fetchCollection: async (raw) => {
      const url = new URL(raw);
      expect(url.pathname).toBe('/v1.0/users/uid/messages');
      expect(url.searchParams.get('$select')).not.toMatch(/subject|body|attach|header|preview/i);
      const sent = url.searchParams.get('$filter').startsWith('sent');
      const field = sent ? 'sentDateTime' : 'receivedDateTime';
      const base = {
        id: 'sensitive',
        conversationId: 'sensitive-thread',
        internetMessageId: 'sensitive-internet',
        subject: 'sensitive',
        body: 'sensitive',
        from: sent ? owner : outside,
        toRecipients: [outside],
        isDraft: false,
        [field]: since.toISOString(),
      };
      return [
        base,
        { ...base, id: 'moved' },
        { ...base, isDraft: true, internetMessageId: 'draft' },
        { ...base, [field]: until.toISOString(), internetMessageId: 'boundary' },
      ];
    },
  });
  expect(result.map((r) => r.eventType)).toEqual(['email_sent', 'email_received']);
  expect(result[0].isExternal).toBe(true);
  expect(result[0].messageIdHash).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(result)).not.toMatch(/sensitive|@|moved|replyLatency/);
});
test('90 days of contiguous backfill with bounded ranges and live overlap', () => {
  let state;
  for (let i = 0; i < 32; i++) {
    const now = new Date(+until + i * 300000);
    state = mailWindows(state, now, 90);
    expect(state.ranges.every(([a, b]) => b - a <= 3 * 86400000 + 3600000)).toBe(true);
    expect(state.until).toEqual(now);
  }
  expect(state.until - state.from).toBe(90 * 86400000);
});
test('counts measured zeros, after hours, weekends and external shares with privacy and cohort guards', () => {
  const cursors = ['a', 'b'].map((actorUserId) => ({
    actorUserId,
    teamId: 't',
    eligible: true,
    from: since,
    until,
  }));
  const events = cursors.flatMap(({ actorUserId }) =>
    ['2026-12-07T07:00Z', '2026-12-07T15:00Z', '2026-12-12T12:00Z'].map((time, i) => ({
      _id: actorUserId + i,
      teamId: 't',
      actorUserId,
      eventType: 'email_sent',
      timestamp: new Date(time),
      isExternal: i === 1,
    }))
  );
  const input = {
    events: [...events, events[0]],
    cursors,
    weeks,
    population: 2,
    schedule: { timezone: 'Europe/Tallinn', workdayStart: '09:00', workdayEnd: '17:00' },
  };
  const evidence = mailEvidence(input);
  expect(evidence.map((m) => m.current)).toEqual([6, 0, 66.7, 2, 33.3, null, 4]);
  expect(evidence.at(-1)).toMatchObject({ key: 'email_after_hours_count', unit: 'count' });
  const inbox = events.map((e) => ({ ...e, _id: 'in-' + e._id, eventType: 'email_received' }));
  const mixed = mailEvidence({ ...input, events: [...events, ...inbox] });
  expect(mixed.map((m) => m.current)).toEqual([6, 6, 66.7, 2, 33.3, null, 4]);
  const hidden = mailEvidence({ ...input, events: events.filter((_, i) => i !== 1 && i !== 2) });
  expect(hidden.find((m) => m.key === 'email_after_hours_count').current).toBeNull();
  expect(hidden.find((m) => m.key === 'email_after_hours').current).toBeNull();
  expect(
    mailEvidence({ ...input, cursors: cursors.slice(1) }).every((m) => m.current == null)
  ).toBe(true);
  expect(mailEvidence({ ...input, events: events.slice(1) })[2].current).toBeNull();
  const prior = { start: new Date(+since - 604800000), end: since };
  expect(mailEvidence({ ...input, weeks: [prior, ...weeks] })[0].previous).toBeNull();
  expect(JSON.stringify(evidence)).not.toMatch(/actorUserId|signature|teamId/);
});
test('a silent mailbox counts as observed only with complete coverage of the eligible cohort', () => {
  const cursors = Array.from({ length: 11 }, (_, i) => ({
    actorUserId: String(i),
    eligible: true,
    from: since,
    until,
  }));
  const input = { cursors, events: [], weeks, population: 11, minimum: 10 };
  const empty = mailEvidence(input);
  expect(empty.find((m) => m.key === 'email_sent').current).toBe(0);
  expect(empty.find((m) => m.key === 'email_after_hours_count').current).toBe(0);
  expect(empty.find((m) => m.key === 'email_after_hours').current).toBeNull();
  const incomplete = mailEvidence({ ...input, cursors: cursors.slice(1) });
  expect(incomplete.every((m) => m.current === null)).toBe(true);
});
test('overlapping meetings use the end of the entire busy interval', () => {
  const events = [
    [9, 12],
    [10, 11],
    [11, 12],
    [12, 13],
  ].map(([a, b], i) => ({
    eventType: 'meeting',
    source: 'microsoft-outlook',
    actorUserId: 'a',
    timestamp: since,
    metadata: {
      meetingInstanceIdHash: String(i),
      startTime: new Date(+since + a * 3600000),
      endTime: new Date(+since + b * 3600000),
    },
  }));
  expect(computeMeetingMetrics(events, since).backToBackMeetingBlocks).toBe(1);
});
test('retries explicit throttling after revalidation, never an ambiguous send', async () => {
  const retry = jest.fn(),
    sleep = jest.fn(),
    send = jest
      .fn()
      .mockResolvedValueOnce({ error: { name: 'rate_limit_exceeded' } })
      .mockResolvedValueOnce({ data: { id: 'accepted' } });
  expect(await sendWeeklyWithRetry(send, retry, sleep)).toBe('accepted');
  expect(retry).toHaveBeenCalledTimes(1);
  const ambiguous = jest.fn().mockRejectedValue(new Error('timeout'));
  await expect(sendWeeklyWithRetry(ambiguous, retry, sleep)).rejects.toThrow();
  expect(ambiguous).toHaveBeenCalledTimes(1);
});
test('a change in contributor identity blocks same-sized weekly comparisons', () => {
  const prior = { start: new Date(+since - 604800000), end: since };
  const cursors = ['a', 'b', 'c'].map((actorUserId) => ({
    actorUserId,
    teamId: 't',
    eligible: true,
    from: prior.start,
    until,
  }));
  const events = ['a', 'b', 'b', 'c'].map((actorUserId, i) => ({
    _id: String(i),
    actorUserId,
    teamId: 't',
    eventType: 'email_sent',
    timestamp: i < 2 ? prior.start : since,
  }));
  const [sent] = mailEvidence({ events, cursors, weeks: [prior, ...weeks], population: 3 });
  expect(sent).toMatchObject({
    current: 2,
    previous: null,
    baseline: null,
    status: 'different_coverage',
  });
  expect(sent.points.at(-1).continuous).toBe(false);
});

test('only first direct replies to an unambiguous parent qualify, including across a week boundary', async () => {
  const root = Buffer.alloc(22, 1);
  const encode = (buffer) => buffer.toString('base64');
  const child = encode(Buffer.concat([root, Buffer.alloc(5, 2)]));
  const address = (a) => ({ emailAddress: { address: a } });
  const peer = address('peer@external.example');
  const owner = address(user.email);
  const cursors = ['one', 'two'].map((actorUserId) => ({
    actorUserId,
    teamId: user.teamId,
    from: new Date(+since - 8 * 86400000),
    until,
    eligible: true,
  }));
  const batches = await Promise.all(
    cursors.map(({ actorUserId, from }, i) =>
      collectOutlookMailboxMetadata({
        orgId: org._id,
        tenantHash: 'hash',
        user: { ...user, _id: actorUserId },
        addresses: [user.email],
        domain: org.domain,
        since: from,
        until,
        fetchCollection: async (raw) => {
          const url = new URL(raw);
          expect(url.searchParams.get('$select')).toContain('conversationIndex');
          const base = {
            isDraft: false,
            conversationId: 'privateThread',
            conversationIndex: encode(root),
            from: peer,
            sender: peer,
            id: 'parent',
            receivedDateTime: new Date(+since - 60000).toISOString(),
          };
          if (url.searchParams.get('$filter').startsWith('received')) return [base];
          const direct = {
            ...base,
            id: 'reply',
            conversationIndex: child,
            from: owner,
            sender: owner,
            toRecipients: [peer],
            sentDateTime: new Date(+since + (i ? 29 : 9) * 60000).toISOString(),
          };
          return [
            direct,
            { ...direct, id: 'later', sentDateTime: new Date(+since + 60 * 60000).toISOString() },
            { ...direct, id: 'forward', toRecipients: [address('someone@other.example')] },
            { ...direct, id: 'bad', conversationIndex: 'invalid' },
            { ...direct, id: 'ambiguous', ccRecipients: [peer] },
          ];
        },
      })
    )
  );
  const events = batches.flat();
  expect(events[0].responseKey).toMatch(/^[a-f0-9]{64}$/);
  expect(events[0].responseKey).not.toEqual(batches[1][0].responseKey);
  expect(events[3].responseKey).toBeUndefined();
  expect(events[4].responseKey).toBeUndefined();
  expect(JSON.stringify(events)).not.toMatch(/@|privateThread|conversationIndex|forward/);
  const get = (rows) =>
    mailEvidence({ events: rows, cursors, weeks, population: 2 }).find(
      (m) => m.key === 'email_response_minutes'
    );
  expect(get(events)).toMatchObject({ current: 20, contributors: 2, unit: 'min' });
  expect(get([...events, { ...events.at(-1), _id: 'different-parent' }]).current).toBeNull();
  expect(get(events.filter((e) => e.eventType !== 'email_received')).current).toBeNull();
  expect(
    get(
      events.map((e) =>
        e.eventType === 'email_received' ? { ...e, timestamp: new Date(+since - 7 * 86400000) } : e
      )
    ).current
  ).toBeNull();
});

test('tenant-scoped preflight cannot start collection and discards the first Graph page', async () => {
  expect(approvedMailScope(org, 'org:tenant:probe')).toBe('probe');
  expect(mailActivation(org, 'org:tenant:probe')).toBe(0);
  expect(approvedMailScope(org, 'org:different:probe')).toBe(0);
  expect(mailActivation(org, 'org:tenant:probe,org:tenant:28')).toBe(0);
  const request = jest.fn(async () => ({
    ok: true,
    json: async () => ({ value: [{ sentDateTime: 'private' }], '@odata.nextLink': 'ignored' }),
  }));
  const probe = await probeMailbox(user, until, 'stub', (url, token, options) =>
    graphPages(url, token, { ...options, request })
  );
  expect(probe).toEqual({ status: 'probe_ok' });
  expect(request).toHaveBeenCalledTimes(1);
  const url = new URL(request.mock.calls[0][0]);
  expect(url.searchParams.get('$select')).toBe('sentDateTime');
  expect(url.searchParams.get('$top')).toBe('1');
  expect(url.searchParams.get('$filter')).toContain('2026-12-12T22:00:00.000Z');
  expect(
    await probeMailbox(user, until, 'stub', async () => {
      throw Object.assign(new Error('private'), { status: 403 });
    })
  ).toEqual({ status: 'probe_failed', code: 403 });
});

test('first sync covers a full local week in bounded chunks and respects shorter retention', () => {
  const now = new Date('2026-12-21T11:00:00Z');
  const first = firstMailWindows(now, 28, 'Europe/Tallinn');
  expect(first.from.toISOString()).toBe('2026-12-13T22:00:00.000Z');
  expect(first.until).toEqual(now);
  expect(first.ranges[0][1]).toBe(+now);
  expect(first.ranges.at(-1)[0]).toBe(+first.from);
  first.ranges.forEach(([a, b], i) => {
    expect(b - a).toBeLessThanOrEqual(3 * 86400000);
    if (i) expect(b).toBe(first.ranges[i - 1][0]);
  });
  expect(+firstMailWindows(now, 2, 'Europe/Tallinn').from).toBe(+now - 2 * 86400000);
});
