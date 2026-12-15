import { beforeAll, afterAll, test, expect, jest } from '@jest/globals';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import Organization from '../models/organizationModel.js';
import Team from '../models/team.js';
import User from '../models/user.js';
import MonthlyReport from '../models/monthlyReport.js';
import { executiveActivity, reportIndex, teamOption } from '../services/reportPublication.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';
import { authenticateToken } from '../middleware/auth.js';
import ProgramImpact from '../models/programImpact.js';
import programs from '../routes/programRoutes.js';
import trial from '../routes/trial.js';
import teams from '../routes/teamRoutes.js';

jest.setTimeout(120000);
let mongod, admin, org, team, headers;
const app = express();
app.use(express.json());
app.use('/trial', trial);
app.use('/api', programs);
app.use('/teams', authenticateToken, teams);
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  org = await Organization.create({ name: 'Test organisation' });
  team = await Team.create({ orgId: org._id, name: 'Operations', bdi: 91 });
  admin = await User.create({
    orgId: org._id,
    teamId: team._id,
    name: 'HR',
    email: 'hr@example.com',
    password: 'test-pass-1234',
    role: 'hr_admin',
    accountStatus: 'active',
  });
  headers = {
    Authorization:
      'Bearer ' +
      jwt.sign({ userId: admin.id, role: admin.role, orgId: org.id }, process.env.JWT_SECRET, {
        expiresIn: '1h',
      }),
  };
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('team lists retain identifiers for configuration without scores, histories or defaults', async () => {
  const r = await request(app).get('/teams').set(headers).expect(200);
  expect(r.body).toEqual([
    { _id: team.id, orgId: org.id, name: 'Operations', favorite: false, isActive: true },
  ]);
  expect((await Team.findById(team._id)).bdi).toBe(91);
  expect(teamOption({ name: 'A', metadata: { driver: 5 }, bdiHistory: [{}] })).not.toHaveProperty(
    'metadata'
  );
});
test('historical reports keep only index fields, with no narrative, action notes or nested old scores', async () => {
  const id = new mongoose.Types.ObjectId();
  const raw = {
    _id: id,
    orgId: org._id,
    periodStart: new Date('2026-03-01'),
    periodEnd: new Date('2026-04-01'),
    orgHealth: { avgBDI: 82 },
    bdiCurrent: 92,
    notes: 'restricted',
    aiSummary: { title: 'restricted' },
    persistentRisks: [{ severity: 100 }],
  };
  await MonthlyReport.collection.insertOne(raw);
  expect(JSON.stringify(reportIndex(raw))).not.toMatch(/BDI|bdi|notes|severity|restricted/);
  const r = await request(app).get('/trial/monthly-report').set(headers).expect(200);
  expect(r.body.report.privacyRestricted).toBe(true);
  expect(r.body.report.id).toBe(String(id));
  expect(JSON.stringify(r.body)).not.toMatch(/BDI|bdi|notes|severity|restricted/);
  expect((await MonthlyReport.collection.findOne({ _id: id })).orgHealth.avgBDI).toBe(82);
});
test('anonymous links have a uniform retirement response and sharing grants no authority', async () => {
  for (const token of ['token1', 'token2']) {
    const r = await request(app)
      .get('/trial/ceo-summary/' + token)
      .expect(410);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.body).toEqual({
      available: false,
      requiresSignIn: true,
      path: '/app/executive-summary',
    });
  }
  for (const action of ['share-ceo-summary', 'generate-ceo-summary']) {
    const r = await request(app)
      .post('/trial/' + action)
      .set(headers)
      .expect(200);
    expect(r.body).toEqual({ requiresSignIn: true, shareUrl: '/app/executive-summary' });
  }
});
test('programme listing and closure hide stored scores and never follow historical foreign links', async () => {
  const other = new mongoose.Types.ObjectId();
  const foreign = await Team.create({ orgId: other, name: 'Unrelated team', energyIndex: 90 });
  const data = { name: 'Process review', startDate: '2026-03-01' };
  const path = '/api/programs';
  const record = await ProgramImpact.create({
    ...data,
    orgId: org._id,
    teams: [team._id, foreign._id],
    baselineEnergyIndex: 50,
    roi: 'legacy',
  });
  const foreignRecord = await ProgramImpact.create({ ...data, orgId: other, teams: [foreign._id] });
  const list = await request(app).get(path).set(headers).expect(200);
  expect(list.body).toHaveLength(1);
  expect(list.body[0].teams).toEqual([{ _id: team.id, name: team.name }]);
  await request(app)
    .post(path)
    .set(headers)
    .send({ ...data, teams: [foreign.id] })
    .expect(400);
  const created = await request(app)
    .post(path)
    .set(headers)
    .send({ ...data, teams: [team.id], baselineEnergyIndex: 60 })
    .expect(200);
  expect((await ProgramImpact.findById(created.body._id)).baselineEnergyIndex).toBeUndefined();
  await request(app)
    .put(path + '/' + foreignRecord.id + '/close')
    .set(headers)
    .expect(404);
  const closed = await request(app)
    .put(path + '/' + record.id + '/close')
    .set(headers)
    .expect(200);
  expect(closed.body.endDate).toBeTruthy();
  expect(closed.body.teams).toEqual(list.body[0].teams);
  for (const response of [list, created, closed]) {
    expect(JSON.stringify(response.body)).not.toMatch(
      /EnergyIndex|energyDelta|roi|legacy|Unrelated team/
    );
  }
  const preserved = await ProgramImpact.findById(record.id);
  expect(preserved.roi).toBe('legacy');
  expect(preserved.baselineEnergyIndex).toBe(50);
  expect(preserved.postEnergyIndex).toBeUndefined();
  expect((await ProgramImpact.findById(foreignRecord.id)).endDate).toBeUndefined();
});
test('executive work patterns respect tenant, disabled feature, retired org and current account', async () => {
  const api = '/trial/executive-summary/';
  await request(app)
    .get(api + new mongoose.Types.ObjectId())
    .set(headers)
    .expect(403);
  const r = await request(app)
    .get(api + org.id)
    .set(headers)
    .expect(200);
  expect(r.body.workPatterns).toEqual({ state: 'unavailable', metrics: [] });
  expect(r.body.topRisks).toBeUndefined();
  await Organization.collection.updateOne(
    { _id: org._id },
    { $set: { lifecycleStatus: 'retired' } }
  );
  await request(app)
    .get(api + org.id)
    .set(headers)
    .expect(404);
  await User.collection.updateOne({ _id: admin._id }, { $set: { accountStatus: 'inactive' } });
  await request(app)
    .get(api + org.id)
    .set(headers)
    .expect(403);
});
test('protected executive projection preserves observed zero, drops unsupported fields, hides stale periods and respects stronger floors', () => {
  const now = new Date('2026-07-14T05:00:00Z');
  const settings = { timezone: 'Europe/Tallinn' };
  const { periodStart, periodEnd } = completedReportingWeek(now, settings.timezone);
  const report = {
    latestWeekStart: periodStart,
    periodEnd,
    groups: [
      {
        key: 'organisation',
        protectedMinimum: 10,
        metrics: [
          {
            key: 'teams_sent',
            status: 'comparable',
            current: 120,
            previous: 123,
            contributors: 25,
          },
          { key: 'email_sent', status: 'different_coverage', current: 0, previous: 50 },
          { key: 'email_received', status: 'unavailable', current: 99 },
          { key: 'bdi', status: 'comparable', current: 97 },
        ],
      },
      { key: 'manager', protectedMinimum: 25, metrics: [] },
    ],
  };
  expect(executiveActivity(report, settings, now).metrics).toEqual([
    { key: 'teams_sent', unit: 'count', current: 120, previous: 123, delta: -3 },
    { key: 'email_sent', unit: 'count', current: 0, previous: null, delta: null },
    { key: 'email_received', unit: 'count', current: null, previous: null, delta: null },
  ]);
  expect(executiveActivity(report, { ...settings, minTeamSize: 11 }, now).metrics).toEqual([]);
  expect(executiveActivity(report, settings, new Date(+now + 7 * 86400000)).metrics).toEqual([]);
});
