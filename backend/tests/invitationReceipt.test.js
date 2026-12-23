import { beforeEach, afterEach, expect, jest, test } from '@jest/globals';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import express from 'express';
import router from '../routes/emailWebhook.js';
import ManagerInvitation from '../models/managerInvitation.js';
import ManagerReportDelivery from '../models/managerReportDelivery.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import EmailEvent from '../models/emailEvent.js';

const app = express().use(express.raw({ type: 'application/json' }), router);
const orgId = '1'.repeat(24),
  inviteId = '2'.repeat(24);
const tags = { email_type: 'manager-invitation', org_id: orgId, invitation_id: inviteId };
const key = Buffer.from('local test signing key');
const query = (row) => ({ select: () => ({ lean: async () => row }) });
const env = { ...process.env };
beforeEach(() => {
  process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + key.toString('base64');
  for (const model of [WeeklyBriefDispatch, ManagerReportDelivery, ManagerInvitation])
    jest.spyOn(model, 'findOne').mockReturnValue(query(null));
  jest.spyOn(ManagerInvitation, 'updateOne').mockResolvedValue({ matchedCount: 1 });
  jest.spyOn(EmailEvent, 'updateOne').mockResolvedValue({ matchedCount: 1 });
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = { ...env };
});
function emit(type, tags) {
  const eventId = 'evt_fixture',
    time = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ type: 'email.' + type, data: { email_id: 'fixture', tags } });
  const sig = createHmac('sha256', key).update([eventId, time, body].join('.')).digest('base64');
  return request(app)
    .post('/resend')
    .set({
      'Content-Type': 'application/json',
      'svix-id': eventId,
      'svix-timestamp': time,
      'svix-signature': 'v1,' + sig,
    })
    .send(body);
}
test('provider delivery before the send returns requires both tenant and invitation', async () => {
  await emit('delivered', tags).expect(200);
  expect(ManagerInvitation.updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ _id: inviteId, orgId, deliveredAt: null }),
    { $set: { providerMessageId: 'fixture', deliveredAt: expect.any(Date) } }
  );
  expect(EmailEvent.updateOne).toHaveBeenCalledWith(
    { providerEventId: 'evt_fixture' },
    expect.objectContaining({ $set: { orgId, emailType: 'manager-invitation' } }),
    expect.objectContaining({ upsert: true })
  );
});
test('a provider id resolves missing tags and opens never count as acceptance', async () => {
  ManagerInvitation.findOne.mockReturnValue(query({ _id: inviteId, orgId }));
  await emit('opened', []).expect(200);
  expect(ManagerInvitation.updateOne).not.toHaveBeenCalled();
  expect(EmailEvent.updateOne.mock.calls[0][1].$set).toEqual({
    orgId,
    emailType: 'manager-invitation',
  });
});
test('a receipt storage failure is retried and never sends another invitation', async () => {
  ManagerInvitation.updateOne.mockRejectedValueOnce(new Error('unavailable'));
  await emit(
    'delivered',
    Object.entries(tags).map(([name, value]) => ({ name, value }))
  ).expect(503);
  await emit('delivered', tags).expect(200);
  expect(ManagerInvitation.updateOne).toHaveBeenCalledTimes(2);
});
