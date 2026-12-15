import { expect, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { retireScoreRoutes } from '../middleware/retireScoreRoutes.js';

const app = express();
app.use(express.json());
retireScoreRoutes(app, (req, res, next) =>
  req.headers.authorization === 'fixture' ? next() : res.sendStatus(401)
);
app.use((_req, res) => res.status(200).json({ nextRouter: true }));

test('the production guard precedes both admin export and analytics routers', () => {
  const entry = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const registration = entry.indexOf('retireScoreRoutes(app, authenticateToken)');
  expect(registration).toBeGreaterThan(0);
  for (const route of ['admin-export', 'benchmarks', 'loop-closing', 'reports', 'team-state']) {
    expect(entry.indexOf("app.use('/api/" + route + "'")).toBeGreaterThan(registration);
  }
});

test('legacy publication is closed for all roles before invoking any downstream reader or sender', async () => {
  for (const path of [
    'bdi/team/example/latest',
    'indices/team/example/all',
    'capacity/team/example/latest',
    'manager-overload',
    'export/metrics-csv',
    'export/drift-csv',
    'admin-export/teams/export',
    'dashboard/example',
    'benchmarks/team/example',
    'benchmarks/org/example',
    'benchmarks/industry/bdi',
    'benchmarks/industry/%62di',
    'narrative/weekly/example',
    'forecast/org/example',
    'focus/team/example',
    'focus/org/example',
    'leader/dashboard/example',
    'resilience/team/example',
    'team-state/team/example/history',
    'team-state/org/example/summary',
    'insights/team/example',
    'insights/team/example/history',
    'engagement-strain/team/example',
    'teams/example/energy-expanded',
    'signals/org/example/families',
    'signals/team/example/families',
    'loop-closing/health-delta/example/pdf',
    'loop-closing/execution-drag/example',
  ]) {
    const url = '/api/' + path;
    await request(app).get(url).expect(401);
    const r = await request(app).get(url).set('Authorization', 'fixture').expect(410);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.body).toEqual({
      available: false,
      code: 'RETIRED_MEASURE',
      methodology: '/methodology',
    });
  }
  for (const name of [
    'engagement-strain/report',
    'signals/org/example/weekly-digest',
    'reports/send-weekly-email',
    'benchmarks/industry/compare',
    'loop-closing/compute-all/team',
  ]) {
    await request(app)
      .post('/api/' + name)
      .set('Authorization', 'fixture')
      .send({ metrics: { bdi: 0 } })
      .expect(410);
  }
});

test('live delivery, management, non-score and integration paths retain their existing handlers', async () => {
  for (const path of [
    'weekly-brief/work-patterns-28',
    'reports/weekly/team/sample/latest',
    'reports/monthly/org/example/leadership',
    'manager-intelligence/dashboard',
    'signals/org/example',
    'insights/experiments/example',
    'work-design',
    'integration-dashboard',
    'auth/me',
    'auth/microsoft/callback',
    'billing',
    'webhooks/email',
    'benchmarks/industry/meetingHours',
    'admin-export/users',
    'health/ready',
  ]) {
    await request(app)
      .get('/api/' + path)
      .expect(200, { nextRouter: true });
  }
  await request(app)
    .post('/api/benchmarks/industry/compare')
    .send({ metrics: { meetingHours: 2 } })
    .expect(200, { nextRouter: true });
});
