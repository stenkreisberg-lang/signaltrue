import { beforeEach, test, expect, jest } from '@jest/globals';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';

const findById = jest.fn();
const countDocuments = jest.fn();
const records = { find: jest.fn(), create: jest.fn(), findOneAndUpdate: jest.fn() };
jest.unstable_mockModule('../models/user.js', () => ({ default: { findById } }));
jest.unstable_mockModule('../models/programImpact.js', () => ({ default: records }));
jest.unstable_mockModule('../models/team.js', () => ({ default: { countDocuments } }));
const { default: router } = await import('../routes/programRoutes.js');
const app = express();
app.use(express.json(), router);
const orgId = 'local-org';
const id = 'a'.repeat(24);
const team = 'b'.repeat(24);
const current = { role: 'hr_admin', accountStatus: 'active', orgId };
const headers = {
  Authorization:
    'Bearer ' + jwt.sign({ userId: 'hr', role: 'hr_admin', orgId }, process.env.JWT_SECRET),
};
const data = { name: 'Pilot', startDate: '2026-12-01', teams: [team] };
const historical = {
  ...data,
  _id: id,
  baselineEnergyIndex: 50,
  postEnergyIndex: 79,
  energyDelta: 29,
  roi: 'old',
};
function query(result) {
  return {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  findById.mockReturnValue(query(current));
});

test('listing filters old scores and uses only active teams from the authenticated organisation', async () => {
  const q = query([historical]);
  records.find.mockReturnValue(q);
  const r = await request(app).get('/programs').set(headers).expect(200);
  expect(records.find).toHaveBeenCalledWith({ orgId });
  expect(q.populate).toHaveBeenCalledWith({
    path: 'teams',
    select: '_id name',
    match: { orgId, isActive: true },
  });
  expect(r.headers['cache-control']).toContain('no-store');
  expect(r.body).toEqual([{ ...data, _id: id }]);
});

test.each([{ role: 'manager' }, { orgId: 'another-org' }, { accountStatus: 'inactive' }])(
  'checks current access on every operation %j',
  async (change) => {
    findById.mockReturnValue(query({ ...current, ...change }));
    await request(app).get('/programs').set(headers).expect(403);
    await request(app).post('/programs').set(headers).send(data).expect(403);
    await request(app)
      .put('/programs/' + id + '/close')
      .set(headers)
      .expect(403);
    expect(records.find).not.toHaveBeenCalled();
    expect(records.create).not.toHaveBeenCalled();
    expect(records.findOneAndUpdate).not.toHaveBeenCalled();
  }
);

test('rejects unknown, inactive or cross-tenant teams and malformed identifiers', async () => {
  countDocuments.mockResolvedValue(0);
  await request(app).post('/programs').set(headers).send(data).expect(400);
  expect(countDocuments).toHaveBeenCalledWith({ _id: { $in: [team] }, orgId, isActive: true });
  await request(app)
    .post('/programs')
    .set(headers)
    .send({ ...data, teams: [{}] })
    .expect(400);
  expect(records.create).not.toHaveBeenCalled();
});

test('creation ignores injected metrics and scopes, deduplicates teams and returns no inferred ROI', async () => {
  countDocuments.mockResolvedValue(1);
  records.create.mockResolvedValue(historical);
  const r = await request(app)
    .post('/programs')
    .set(headers)
    .send({ ...historical, orgId: 'foreign', teams: [team, team] })
    .expect(200);
  expect(records.create).toHaveBeenCalledWith({ ...data, orgId });
  expect(r.body).toEqual({ ...data, _id: id });
});

test('closing a programme changes only its date and never calculates or publishes a score', async () => {
  const q = query(historical);
  records.findOneAndUpdate.mockReturnValue(q);
  const r = await request(app)
    .put('/programs/' + id + '/close')
    .set(headers)
    .expect(200);
  expect(records.findOneAndUpdate).toHaveBeenCalledWith(
    { _id: id, orgId },
    { $set: { endDate: expect.any(Date) } },
    { new: true }
  );
  expect(q.populate).toHaveBeenCalledWith({
    path: 'teams',
    select: '_id name',
    match: { orgId, isActive: true },
  });
  expect(r.body).toEqual({ ...data, _id: id });
  expect(countDocuments).not.toHaveBeenCalled();
});

test('missing programme stays unavailable and anonymous access is refused', async () => {
  records.findOneAndUpdate.mockReturnValue(query(null));
  await request(app)
    .put('/programs/' + id + '/close')
    .set(headers)
    .expect(404);
  await request(app).get('/programs').expect(401);
});
