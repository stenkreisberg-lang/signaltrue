import { test, expect, beforeAll, afterAll, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { policy, publishable } from '../services/v5/policy.js';
import { calendar, fingerprint, measure, version } from '../services/v5/metrics.js';
import { compare, evaluate, revise, validateValue } from '../services/v5/review.js';
import { proofFor, observe, resolveSchedule } from '../services/v5/weekly.js';
import { example } from '../services/v5/example.js';
import { renderReport } from '../services/v5/report.js';
import { Finding, Weekly, migrate, eraseTenant } from '../models/workDesign.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';
import router from '../routes/workDesign.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import ManagerAssignment from '../models/managerAssignment.js';
import Team from '../models/team.js';
jest.setTimeout(90000);
const tz = 'Europe/Tallinn',
  day = 86400000,
  now = new Date('2026-03-30T06:00:00Z');
const week = rollingReportingWeeks(completedReportingWeek(now, tz).periodEnd, tz, 1)[0];
const schedule = {
  timezone: tz,
  days: [{ dayOfWeek: 1, working: true, startMinute: 540, endMinute: 1020 }],
};
const options = { coverage: 0.8, floor: 10 };
const people = Array.from({ length: 12 }, (_, i) => ({ id: String(i), schedule }));
const good = { success: people.map((p) => p.id), permission: true, complete: true, at: now };
const stamp = (min) => new Date(+week.start + min * 60000);
test('tenant consent and expiry remain required with the two-contributor minimum', () => {
  const cfg = {
    purpose: 'process review',
    customerApproval: 'A',
    privacyApproval: 'B',
    from: '2020-01-01',
    until: '2099-12-01',
    partition: 'teams',
    floor: 2,
  };
  const read = (o) => policy('a', JSON.stringify({ a: { ...cfg, ...o } }));
  expect(policy('b', JSON.stringify({ a: cfg }))).toBeNull();
  expect(read({ privacyApproval: null })).toBeNull();
  expect(read({ privacyApproval: '   ' })).toBeNull();
  expect(read({ customerApproval: true })).toBeNull();
  expect(read({ from: undefined })).toBeNull();
  expect(read({ from: '2099-01-01' })).toBeNull();
  expect(read({ from: 'invalid' })).toBeNull();
  expect(read({ reports: 'false' })).toBeNull();
  expect(read({ mail: 'true' })).toBeNull();
  expect(read({ floor: undefined }).floor).toBe(2);
  expect(read({ until: '2000-01-01' })).toBeNull();
  expect(read({}).floor).toBe(2);
  expect(read({ floor: 1 }).floor).toBe(2);
  expect(read({ floor: 12 }).floor).toBe(12);
  expect(read({ floor: '12' })).toBeNull();
  const old = {
    groups: [
      {
        key: 'organisation',
        metrics: [{ key: 'teams_sent', points: [{ value: 333 }], current: 333 }],
      },
      { key: 'managers' },
    ],
    calculationCheck: { n: 333 },
  };
  expect(JSON.stringify(publishable(old))).not.toMatch(/333|managers/);
  expect(old.groups[0].metrics[0].current).toBe(333);
});
test('local DST week clips and unions meetings, excludes appointments and cancellations and counts only disjoint transitions', () => {
  expect(+week.end - week.start).toBe(167 * 3600000);
  const m = (id, start, len, extra = {}) => ({
    externalId: id,
    timestamp: stamp(start),
    metadata: { durationMinutes: len, attendeeCount: 3, ...extra },
  });
  const rows = [
    m('a', 540, 60),
    m('a', 540, 60),
    m('b', 590, 40),
    m('c', 635, 25, { attendeeResponseStatus: 'tentative' }),
    m('d', 800, 30),
    m('x', 880, 60, { isCancelled: true }),
    m('y', 800, 120, { isAllDay: true }),
    m('z', 700, 90, { attendeeResponseStatus: 'declined' }),
    m('p', 700, 30, { attendeeCount: 1 }),
    m('early', -30, 40),
    m('late', 167 * 60 - 5, 30),
  ];
  expect(calendar(rows, week, schedule)).toEqual({
    scheduled: 160,
    transitions: 3,
    short: 1,
    gaps: 2,
    free: 330,
  });
  expect(calendar(rows, week, schedule, { block: 150, gap: 3 })).toMatchObject({
    gaps: 1,
    free: 190,
    short: 0,
  });
  expect(calendar(rows, week, { ...schedule, publicHolidays: ['2026-03-23'] })).toMatchObject({
    free: 0,
  });
  expect(
    resolveSchedule(
      people[0],
      [{ ...schedule, scope: 'PERSON', personId: '0', effectiveFrom: stamp(600) }],
      { ...week, timezone: tz }
    ).days
  ).toBeUndefined();
});
test('success needs contiguous source reads for the specific actor and tenant', () => {
  const a = {
    start: week.start,
    end: stamp(20),
    source: 'teams',
    complete: true,
    success: [fingerprint(['org', '0'])],
    at: now,
  };
  const b = { ...a, start: a.end, end: week.end };
  const check = (rs, id = 'org') => proofFor(rs, week.start, week.end, people, id).teams.success;
  expect(check([a, b])).toEqual(['0']);
  expect(check([a, { ...b, start: stamp(21) }])).toEqual([]);
  expect(check([a, b], 'other')).toEqual([]);
});
test('distinct channels, reliable zeros, sent versus received, outside schedule, bot, duplicate, deleted and invalid timestamps', () => {
  const events = people.flatMap((p) =>
    ['teams', 'mail'].flatMap((stream) => {
      const e = {
        stream,
        actorUserId: p.id,
        externalId: p.id,
        eventType: stream === 'mail' ? 'email_sent' : 'message',
        timestamp: stamp(1250),
      };
      return [
        e,
        e,
        { ...e, externalId: 'in', timestamp: stamp(720) },
        { ...e, externalId: 'other', eventType: 'email_received' },
        { ...e, externalId: 'x', metadata: { isBot: true } },
        { ...e, externalId: 'del', metadata: { isDeleted: true } },
        { ...e, externalId: 'bad', timestamp: 'bad' },
      ];
    })
  );
  const read = (proof = { teams: good, mail: good, slack: good }, data = events) =>
    measure({ week, people, events: data, proof, options, now });
  const r = read();
  expect(r.teams.value).toBe(24);
  expect(r.teamsOutside.value).toBe(12);
  expect(r.mail.value).toBe(24);
  expect(r.received.value).toBe(12);
  expect(r.mailShare.value).toBe(50);
  expect(r.channel.value).toBeNull();
  expect(r.slack.quality.reason).toBe('zero');
  expect(read({ teams: { ...good, success: good.success.slice(0, 9) } }).teams.quality.reason).toBe(
    'partial'
  );
  expect(read({ teams: { ...good, at: stamp(60) } }).teams.quality.reason).toBe('stale');
  expect(read({ teams: { ...good, permission: false } }).teams.value).toBeNull();
  const dominant = [
    ...events,
    ...Array.from({ length: 40 }, (_, i) => ({ ...events[0], externalId: 'more' + i })),
  ];
  expect(read(undefined, dominant).teams.quality.reason).toBe('protected');
  expect(
    read(
      undefined,
      events.filter((e) => e.actorUserId === '1')
    ).teams.value
  ).toBeNull();
});
const make = (values) =>
  rollingReportingWeeks(week.end, tz, values.length).map((w, i) => ({
    ...w,
    value: values[i],
    cohort: 'one',
    localStart: w.start.toISOString().slice(0, 10),
  }));
test('no look-ahead, eight historical observations, two of three, MAD, zero and customer target', () => {
  const run = (vs, o) => compare('teams', make(vs), o);
  const base = Array(8).fill(100);
  expect(run(base).status).toBe('establishing');
  expect(run([...base, 130]).status).toBe('change');
  expect(run([...base, 130, 100, 130]).status).toBe('persistent');
  expect(run([...base, 130, 100, 70]).status).toBe('change');
  expect(run([...Array(8).fill(0), 25]).relative).toBeNull();
  expect(
    run([...base, 100], { targets: { teams: { value: 90, direction: 'above' } } })
  ).toMatchObject({ status: 'stable', condition: true });
  const rows = make([...base, 140, 150]);
  rows.at(-2).cohort = 'changed';
  expect(compare('teams', rows).status).toBe('establishing');
  expect(compare('teams', rows, {}, { cohort: 'old' }).invalid).toBe(true);
});
const feedback = {
  type: 'review',
  novelty: 'new',
  interpretation: 'concern',
  decision: 'new',
  minutes: 4,
  useful: 5,
};
test('audit revisions, independent conclusion, fixed comparison and invalid evaluation after membership changes', () => {
  const rows = make([...Array(12).fill(100), 150, 150, 150, 150]);
  const before = {
    status: 'persistent',
    baseline: compare('teams', rows).baseline,
    delivered: now,
  };
  const apply = (c, input, role = 'manager') => revise(c, input, role, rows, now);
  const reviewed = apply(apply(before, feedback), feedback);
  expect(() => apply(reviewed, { type: 'independent', conclusion: 'confirmed' })).toThrow();
  expect(() => apply(reviewed, { ...feedback, notes: 'client@example.com' })).toThrow();
  const consulted = apply(reviewed, { type: 'consult', method: 'discussion' });
  const verified = apply(consulted, { type: 'independent', conclusion: 'confirmed' }, 'hr');
  const acted = apply(verified, {
    type: 'action',
    template: 'meetings',
    owner: 'manager',
    direction: 'down',
    start: '2026-03-30',
    review: '2026-04-28',
  });
  const later = new Date('2026-05-04'),
    post = rollingReportingWeeks(later, 'UTC', 5).map((w) => ({
      ...w,
      value: 98,
      cohort: 'one',
      localStart: w.start.toISOString().slice(0, 10),
    }));
  expect(evaluate(acted, post, later).four.result).toBe('improved');
  post[1].cohort = 'changed';
  expect(evaluate(acted, post, later).two.result).toBe('invalid');
  expect(acted.audit).toHaveLength(5);
  expect(before.audit).toBeUndefined();
  expect(validateValue([acted, before], later)).toMatchObject({
    missing: { count: 1, total: 2 },
    discovery: { count: 1, total: 2 },
    evaluation: { count: 0, total: 1 },
    leadTime: null,
  });
});
test('EN and ET templates and charts come from actual calculations. No cohort, notes or external resources leave projection.', () => {
  const { groups } = example();
  expect(JSON.stringify(groups)).not.toMatch(/"cohort"|actorUserId|userId|"notes"/);
  for (const role of ['manager', 'hr', 'leadership'])
    for (const lang of ['en', 'et']) {
      const html = renderReport(groups, role, lang, true);
      expect(html).toContain(lang === 'et' ? 'NÄIDIS' : 'EXAMPLE');
      expect(html).toContain('680 min');
      expect(html).toContain('Outlook');
      expect(html).not.toContain('<img');
    }
});
let db;
beforeAll(async () => {
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  await migrate();
  await migrate();
});
afterAll(async () => {
  await mongoose.disconnect();
  await db.stop();
});
test('Mongo migration and observation replay, active assignment, tenant isolation, duplicate submit, revocation and archive deletion', async () => {
  const org = await Organization.create({ name: 'Sample', settings: { timezone: 'UTC' } }),
    orgId = org._id;
  const u = await User.create({
    orgId,
    teamId: new mongoose.Types.ObjectId(),
    name: 'Manager',
    role: 'manager',
    accountStatus: 'active',
    email: 'manager@example.test',
    password: 'strong-test-password',
  });
  const team = await Team.create({
    orgId,
    name: 'Example',
    structure: { source: 'hr', verifiedAt: new Date(), managerUserId: u._id },
  });
  const scope = String(team._id);
  const assignment = await ManagerAssignment.create({
    orgId,
    teamId: team._id,
    managerUserId: u._id,
    invitedBy: u._id,
    status: 'active',
    acceptedAt: new Date(),
  });
  const end = completedReportingWeek(new Date(), 'UTC').periodEnd;
  const weeks = rollingReportingWeeks(end, 'UTC', 12).map((w, i) => ({
    ...w,
    orgId,
    scope,
    version,
    timezone: 'UTC',
    localStart: w.start.toISOString().slice(0, 10),
    expiresAt: new Date(Date.now() + day),
    metrics: {
      teams: { value: i >= 10 ? 160 : 100, cohort: 'one', quality: { reason: 'available' } },
    },
  }));
  await Weekly.insertMany(weeks);
  for (let i = 0; i < 2; i++) await observe(orgId, scope, weeks, options);
  expect(await Finding.countDocuments({ orgId })).toBe(1);
  const id = String((await Finding.findOne({ orgId }))._id);
  const app = express();
  app.use(
    express.json(),
    (req, res, next) => {
      req.user = { userId: String(u._id), orgId: req.headers.tenant || String(orgId) };
      next();
    },
    router
  );
  const api = request(app);
  await api.get('/').expect(403);
  process.env.WORK_DESIGN_V5 = JSON.stringify({
    [orgId]: {
      purpose: 'work design',
      privacyApproval: 'P',
      customerApproval: 'C',
      partition: 'teams',
      from: '2025-01-01',
      until: '2099-01-01',
    },
  });
  try {
    const result = await api.get('/').expect(200);
    expect(result.body.groups[0].cards[0].value).toBe(160);
    expect(JSON.stringify(result.body)).not.toContain('cohort');
    await api.get('/').set('tenant', String(new mongoose.Types.ObjectId())).expect(403);
    await api.get('/?scope=other').expect(403);
    await api.get('/validation').expect(403);
    await api
      .post('/' + id)
      .send({ type: 'seen' })
      .expect(200);
    await api
      .post('/' + id)
      .send({ ...feedback, revision: 0 })
      .expect(200);
    await api
      .post('/' + id)
      .send({ ...feedback, revision: 0 })
      .expect(409);
    await api
      .post('/' + id)
      .send({ type: 'independent', conclusion: 'confirmed', revision: 1 })
      .expect(400);
    await api
      .post('/' + id)
      .send({
        type: 'action',
        template: 'protect',
        owner: 'manager',
        direction: 'up',
        start: '2098-01-01',
        review: '2098-02-01',
        revision: 1,
      })
      .expect(200);
    expect((await Finding.findOne({ orgId })).data.audit).toHaveLength(2);
    await ManagerAssignment.updateOne({ _id: assignment._id }, { $set: { status: 'revoked' } });
    await api.get('/').expect(403);
    await eraseTenant(orgId);
    expect(await Weekly.countDocuments({ orgId })).toBe(0);
  } finally {
    delete process.env.WORK_DESIGN_V5;
  }
});
test('daily and rolling projections share a single occupied-time measure for duplicate, overlapping and solo entries', async () => {
  const { snapshotCommunication } = await import('../services/integrationMetricsService.js');
  const { buildRollingWorkPatternSeries } = await import('../services/workPatternBrief28.js');
  const weeks = rollingReportingWeeks(week.end, tz, 4);
  const ids = people.map((p) => p.id);
  const rows = weeks.flatMap(({ start }) =>
    ids.flatMap((actorUserId) =>
      [
        [0, 60, 2],
        [30, 60, 2],
        [120, 60, 1],
      ].map(([offset, durationMinutes, attendeeCount], i) => ({
        source: 'microsoft-outlook',
        actorUserId,
        eventType: 'meeting',
        externalId: String(i),
        timestamp: new Date(+start + (600 + offset) * 60000),
        metadata: {
          durationMinutes,
          attendeeCount,
          isRecurring: i === 1,
          meetingInstanceIdHash: 'occurrence' + i,
        },
      }))
    )
  );
  const local = { timezone: tz, localEvidence: true };
  const daily = snapshotCommunication(rows, new Date('2026-03-29T00:00:00Z'), local).meetingMetrics;
  expect(daily).toMatchObject({
    meetingInstanceCount7d: 2,
    meetingParticipantHours7d: 18,
    recurringMeetingHours: 12,
  });
  const brief = buildRollingWorkPatternSeries({
    weeks,
    events: rows,
    memberIds: new Set(ids),
    population: 12,
    minimum: 10,
    schedule: local,
  });
  expect(brief.metrics[0]).toMatchObject({
    current: 1.5,
    previous: 1.5,
    meetingBreakdown: { recurring: 1, other: 0.5 },
  });
});
