import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import Organization from '../models/organizationModel.js';
import WorkEvent from '../models/workEvent.js';
import User from '../models/user.js';
import ManagerAuditEvent from '../models/managerAuditEvent.js';
import Team from '../models/team.js';
import SavedBrief from '../models/workPatternBrief28.js';
import { authenticateToken } from '../middleware/auth.js';

jest.setTimeout(120000);
let mongod;
let app;
const bearer = (user, extra = {}) => ({
  Authorization:
    'Bearer ' +
    jwt.sign(
      {
        userId: String(user._id),
        orgId: String(user.orgId),
        role: user.role,
        ...extra,
      },
      process.env.JWT_SECRET
    ),
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(express.json());
  const router = (await import('../routes/weeklyBrief.js')).default;
  app.use('/api/weekly-brief', authenticateToken, router);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('one archived report is used by delivery and UI, while a different tenant cannot open it', async () => {
  const orgA = await Organization.create({
    name: 'Archive A',
    settings: { rollingWorkPatternBriefEnabled: true },
  });
  const orgB = await Organization.create({
    name: 'Archive B',
    settings: { rollingWorkPatternBriefEnabled: true },
  });
  const employee = async (orgId, email, role = 'hr_admin') => {
    const team = await Team.create({ name: 'Sample department', orgId });
    return User.create({
      name: 'Test User',
      orgId,
      teamId: team._id,
      email,
      role,
      accountStatus: 'active',
      password: 'testing-password123',
    });
  };
  const alice = await employee(orgA._id, 'a@example.com');
  const bob = await employee(orgB._id, 'b@example.com');
  const manager = await employee(orgA._id, 'c@example.com', 'team_member');
  const periodStart = new Date('2026-11-03T00:00:00Z');
  const periodEnd = new Date('2026-12-01T00:00:00Z');
  const latestWeekStart = new Date('2026-11-24T00:00:00Z');
  const points = [0, 7, 14, 21].map((days) => ({
    start: new Date(+periodStart + days * 86400000),
    value: 3,
  }));
  const snapshot = await SavedBrief.create({
    orgId: orgA._id,
    periodEnd,
    payload: {
      orgName: 'Historical view A',
      timezone: 'UTC',
      locale: 'en',
      periodStart,
      periodEnd,
      latestWeekStart,
      groups: [
        {
          key: 'organisation',
          metrics: [
            {
              key: 'meeting_hours',
              current: 3,
              previous: 3,
              unit: 'h',
              sources: ['Outlook'],
              contributors: 2,
              population: 2,
              points,
            },
          ],
        },
      ],
    },
  });
  await SavedBrief.create({
    orgId: orgA._id,
    periodEnd: new Date(+periodEnd + 7 * 86400000),
    payload: { orgName: 'Not the older report' },
  });
  const path = '/api/weekly-brief/work-patterns-28?report=' + snapshot.id;
  const display = await request(app).get(path).set(bearer(alice)).expect(200);
  expect(display.headers['cache-control']).toMatch(/no-store/);
  expect(display.body.report).toMatchObject({ id: snapshot.id, orgName: 'Historical view A' });
  const email = await request(app)
    .get(path + '&format=email')
    .set(bearer(alice))
    .expect(200);
  expect(email.text).toContain('Historical view A');
  expect(email.text).not.toContain('Not the older report');
  await request(app).get(path).set(bearer(bob)).expect(404);
  await request(app).get(path).set(bearer(manager)).expect(403);
  await request(app)
    .get(path)
    .set(bearer(alice, { impersonatedBy: 'support' }))
    .expect(403);
  const master = await User.create({
    name: 'Verified support admin',
    email: 'master@example.com',
    role: 'master_admin',
    isMasterAdmin: true,
    accountStatus: 'active',
    password: 'testing-password123',
  });
  const claim = { impersonatedBy: String(master._id), impersonatingOrg: orgA.name };
  await request(app)
    .get(path)
    .set(bearer(alice, { impersonatedBy: String(master._id) }))
    .expect(403);
  await request(app)
    .get(path)
    .set(bearer(alice, { ...claim, impersonatingOrg: orgB.name }))
    .expect(403);
  await request(app)
    .get(path)
    .set(bearer(alice, { ...claim, impersonatedBy: String(bob._id) }))
    .expect(403);
  await request(app)
    .get(path)
    .set(bearer(bob, { ...claim, impersonatingOrg: orgB.name }))
    .expect(404);
  const preview = await request(app).get(path).set(bearer(alice, claim)).expect(200);
  expect(preview.body).toMatchObject({ supportPreview: true, report: { id: snapshot.id } });
  expect(preview.headers['cache-control']).toMatch(/no-store/);
  const previewEmail = await request(app)
    .get(path + '&format=email')
    .set(bearer(alice, claim))
    .expect(200);
  expect(previewEmail.text).toContain('Historical view A');
  expect(
    await ManagerAuditEvent.countDocuments({
      orgId: orgA._id,
      actorUserId: master._id,
      action: 'support_preview_work_pattern_report',
    })
  ).toBe(2);
  const globalAuth = bearer(master, { orgId: null });
  const direct = await request(app).get(path).set(globalAuth).expect(200);
  expect(direct.body).toMatchObject({ supportPreview: true, report: { id: snapshot.id } });
  const previewPath = '/api/weekly-brief/work-patterns-28?previewOrg=' + orgA.id;
  await request(app).get(previewPath).set(bearer(alice)).expect(403);
  const count = await SavedBrief.countDocuments();
  const reads = jest.spyOn(WorkEvent.collection, 'find');
  const live = await request(app).get(previewPath).set(globalAuth).expect(200);
  const [filter, options] = reads.mock.calls[0];
  reads.mockRestore();
  expect(String(filter.orgId)).toBe(orgA.id);
  expect(options.sort).toBeUndefined();
  expect(options.limit).toBe(100001);
  expect(options.batchSize).toBe(500);
  expect(options.maxTimeMS).toBe(15000);
  expect(options.projection.timestamp).toBe(1);
  expect(live.body.html).toContain('charset="utf-8"');
  expect(await SavedBrief.countDocuments()).toBe(count);
  const { completedReportingWeek } = await import('../utils/reportingPeriods.js');
  const end = completedReportingWeek(new Date(), orgA.settings.timezone || 'UTC').periodEnd;
  const { previewRollingBrief } = await import('../services/workPatternBrief28.js');
  const sameScope = jest.spyOn(WorkEvent.collection, 'find');
  const [support, dashboard, other] = await Promise.all([
    previewRollingBrief(orgA, end, true),
    previewRollingBrief(orgA, new Date(end)),
    previewRollingBrief(orgB, end),
  ]);
  expect(sameScope).toHaveBeenCalledTimes(2);
  expect(support.calculationCheck).toBeDefined();
  expect(dashboard.calculationCheck).toBeUndefined();
  expect(other.orgName).toBe('Archive B');
  expect(support.orgName).toBe('Archive A');
  await previewRollingBrief(orgA, end);
  expect(sameScope).toHaveBeenCalledTimes(3);
  sameScope.mockRestore();
  const issue = await SavedBrief.create({
    orgId: orgA._id,
    periodEnd: end,
    payload: { ...snapshot.payload, periodEnd: end },
  });
  const activityPath = '/api/weekly-brief/work-patterns-28?report=' + issue.id + '&view=activity';
  const original = await SavedBrief.findById(issue.id).lean();
  await request(app).get(activityPath).set(bearer(bob)).expect(404);
  await request(app).get(activityPath).set(bearer(manager)).expect(403);
  await request(app)
    .get(path + '&view=activity')
    .set(bearer(alice))
    .expect(409);
  await request(app)
    .get(activityPath + '&format=email')
    .set(bearer(alice))
    .expect(400);
  const details = await request(app).get(activityPath).set(bearer(alice)).expect(200);
  const fromEmail = await request(app)
    .get(activityPath.split('&')[0])
    .set(bearer(alice))
    .expect(200);
  expect(fromEmail.body).toMatchObject({
    activity: true,
    archiveRestricted: true,
    report: { id: issue.id },
  });
  expect(details.body).toMatchObject({
    activity: true,
    archiveRestricted: true,
    report: { id: issue.id, periodEnd: end.toISOString() },
  });
  expect(details.body.report.groups[0].metrics.map((m) => m.key)).toContain('back_to_back');
  expect(await SavedBrief.findById(issue.id).lean()).toEqual(original);
  expect(await SavedBrief.countDocuments()).toBe(count + 1);
  // A current pre-upgrade issue with a proven privacy floor gets the fresh
  // breakdown on the dashboard only. Explicit links retain the old numbers.
  await SavedBrief.updateOne({ _id: issue._id }, { $set: { 'payload.groups.0.protectedMinimum': 2 } });
  const archived = await SavedBrief.findById(issue.id).lean();
  const latest = await request(app).get('/api/weekly-brief/work-patterns-28').set(bearer(alice)).expect(200);
  expect(latest.body).toMatchObject({ activity: true, archiveRestricted: false, report: { id: issue.id } });
  expect(latest.body.report.groups[0].comparison).toBeDefined();
  const linked = await request(app).get(activityPath.split('&')[0]).set(bearer(alice)).expect(200);
  expect(linked.body.activity).toBe(false);
  expect(linked.body.report.groups[0].comparison).toBeUndefined();
  expect(await SavedBrief.findById(issue.id).lean()).toEqual(archived);
  await User.updateOne({ _id: master._id }, { $set: { isMasterAdmin: false } });
  await request(app).get(path).set(bearer(alice, claim)).expect(403);
  await request(app).get(path).set(globalAuth).expect(403);
});

test('rolling report honours team scope, approved readers and a prior delivered action across two issues', async () => {
  const { completedReportingWeek, rollingReportingWeeks } =
    await import('../utils/reportingPeriods.js');
  const { buildAssignedWeeklyReport, saveRollingBrief } =
    await import('../services/workPatternBrief28.js');
  const { default: Dispatch } = await import('../models/weeklyBriefDispatch.js');
  const { periodEnd } = completedReportingWeek();
  const weeks = rollingReportingWeeks(periodEnd, 'UTC', 8);
  const org = await Organization.create({
    name: 'Weekly test',
    settings: {
      rollingWorkPatternBriefEnabled: true,
      reportLanguage: 'en',
      timezone: 'UTC',
      minTeamSize: 2,
      weeklyBriefRecipientsApprovedAt: new Date(),
      weeklyBriefRecipients: ['approved@example.test'],
    },
  });
  const orgId = org._id,
    staff = [];
  for (const name of ['North', 'South']) {
    const team = await Team.create({
      orgId,
      name,
      operationalTeamEligible: true,
      analyticsEnabled: true,
    });
    const teamId = team._id;
    for (const role of ['team_member', 'hr_admin', 'executive']) {
      const email =
        name === 'North' && role === 'executive'
          ? 'approved@example.test'
          : name.toLowerCase() + role + '@example.test';
      staff.push(
        await User.create({
          orgId,
          teamId,
          role,
          email,
          name: role,
          accountStatus: 'active',
          password: 'testing-password123',
        })
      );
    }
    await Team.updateOne(
      { _id: teamId },
      {
        $set: {
          structure: { managerUserId: staff.at(-3)._id, verifiedAt: new Date(), source: 'hr' },
        },
      }
    );
  }
  const seed = (start, i, durationMinutes) =>
    staff.map((p) => ({
      orgId,
      teamId: p.teamId,
      actorUserId: p._id,
      externalId: 'weekly-' + i + '-' + p._id,
      timestamp: new Date(+start + 12 * 3600000),
      source: 'microsoft-outlook',
      eventType: 'meeting',
      metadata: { durationMinutes },
    }));
  await WorkEvent.insertMany(weeks.flatMap(({ start }, i) => seed(start, i, i === 7 ? 120 : 60)));
  const weekly = await buildAssignedWeeklyReport({
    orgId,
    teamId: staff[0].teamId,
    managerUserId: staff[0]._id,
    now: periodEnd,
    locale: 'en',
  });
  expect(weekly.groups).toHaveLength(1);
  expect(weekly.groups[0].metrics[0].contributors).toBe(2);
  expect(weekly.groups[0].comparison).toBeUndefined();
  const report = await saveRollingBrief(org, periodEnd);
  const path = '/api/weekly-brief/work-patterns-28';
  const action = path + '/' + report.id + '/action';
  const payload = await SavedBrief.findById(report.id).lean();
  const read = await request(app).get(path).set(bearer(staff[2])).expect(200);
  expect(read.body.report.groups).toHaveLength(1);
  expect(read.body.report.groups[0].comparison.departments.map((t) => t.name)).toEqual([
    'North',
    'South',
  ]);
  expect(read.body.report.groups[0].comparison.roles[0]).toMatchObject({
    employees: 2,
    managers: 2,
    organisation: 2,
  });
  expect(JSON.stringify(read.body.report)).not.toMatch(
    /basisKey|actorUserId|protectedMinimum|@example/
  );
  await request(app).get(path).set(bearer(staff[5])).expect(403);
  await request(app).post(action).set(bearer(staff[2])).send({ status: 'started' }).expect(403);
  await request(app).post(action).set(bearer(staff[1])).send({ status: 'other' }).expect(400);
  await request(app).post(action).set(bearer(staff[1])).send({ status: 'started' }).expect(200);
  expect((await SavedBrief.findById(report.id).lean()).payload).toEqual(payload.payload);
  const reread = await request(app).get(path).set(bearer(staff[1])).expect(200);
  expect(reread.body.actionStatus).toBe('started');
  await Organization.updateOne({ _id: orgId }, { $set: { 'settings.weeklyBriefRecipients': [] } });
  await request(app).get(path).set(bearer(staff[2])).expect(403);
  await Dispatch.create({
    _id: 'weekly:test',
    orgId,
    periodStart: weeks.at(-1).start,
    workPatternBriefId: report.id,
    status: 'sent',
  });
  await WorkEvent.insertMany(seed(periodEnd, 8, 60));
  const later = await saveRollingBrief(org, new Date(+periodEnd + 7 * 86400000));
  expect(later.groups[0].followUp).toMatchObject({
    status: 'started',
    key: 'focus_time',
    before: 6,
    after: 7,
  });
});
