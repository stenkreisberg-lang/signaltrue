import { reminderReceipt } from '../services/reminderEmailService.js';
import { weeklySummary } from '../services/weeklyActionOutcomes.js';
import { followUp } from '../services/weeklyComparison.js';
import { test, expect, jest, afterEach } from '@jest/globals';
import Stripe from 'stripe';
import { accountAccess, hasMeasurements } from '../services/organisationAccess.js';
import { scoreInput, fields } from '../services/scoreEvidence.js';
import {
  comparableHistory,
  evaluateSignal,
  SIGNAL_DEFINITIONS,
} from '../services/signalGenerationService.js';
import {
  archiveSample,
  restoreSample,
  mailWeekKey,
  monthlyMailTotals,
} from '../services/closedMailWeeks.js';
import { mailEvidence } from '../services/outlookMailEvidence.js';
import { rollingReportingWeeks } from '../utils/reportingPeriods.js';
import { stripeHandler } from '../routes/stripe-webhook.js';
import { reconcileStripe, subscriptionPatch, checkoutEnabled } from '../services/stripeBilling.js';
import Organization from '../models/organizationModel.js';
const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});
const now = new Date('2026-12-22T12:00Z'),
  day = 86400000;
const expired = { isActive: true, endDate: new Date(+now - 1) };
const pilot = { isActive: true, endDate: new Date(+now + day) };
test('expiry, default active flag, pilot and paid access stay separate', () => {
  expect(
    accountAccess({ trial: expired, pilot: expired, subscription: { status: 'active' } }, now)
      .canAccessFeatures
  ).toBe(false);
  expect(accountAccess({ pilot }, now)).toMatchObject({
    canAccessFeatures: true,
    isPilot: true,
    hasActiveSubscription: false,
  });
  expect(accountAccess({ pilot, lifecycleStatus: 'retired' }, now).canAccessFeatures).toBe(false);
  expect(
    accountAccess(
      {
        stripeSubscriptionId: 'sub',
        subscriptionPlanId: 'team',
        subscription: { status: 'active' },
      },
      now
    ).hasActiveSubscription
  ).toBe(true);
  expect(hasMeasurements({ coverage: { mappedEvents: 0, readyTeams: 0 } }, false)).toBe(false);
  expect(
    hasMeasurements(
      { groups: [{ key: 'organisation', metrics: [{ current: 0, status: 'comparable' }] }] },
      true
    )
  ).toBe(true);
});
test('daily evidence, positive baseline and a genuinely measured zero are distinct', () => {
  const start = new Date(+now - day * 7);
  const rows = Array.from({ length: 21 }, (_, i) => ({
    date: new Date(+now - (21 - i) * day),
    activeUserCount: 2,
    dataQuality: 1,
    ...Object.fromEntries(Object.values(fields).map((f) => [f, 0])),
  }));
  const base = {
    isCalibrationComplete: true,
    sampleSize: { days: 30, dataPoints: 30 },
    calibrationEndDate: start,
    metricBaselines: Object.keys(fields).map((metricKey) => ({
      metricKey,
      meanValue: 1,
      periodEnd: start,
      periodStart: new Date(+start - 30 * day),
    })),
  };
  expect(scoreInput([], base, start, 2, now).suppressed).toBe(true);
  expect(scoreInput(rows, null, start, 2, now).suppressed).toBe(true);
  expect(scoreInput(rows.slice(1), base, start, 2, now).suppressed).toBe(true);
  expect(scoreInput(rows, base, start, 2, now).metrics.meeting_load).toBe(0);
  expect(scoreInput(rows, base, start, 3, now).suppressed).toBe(true);
});
test('117 mixed-scope rows over 13 dates never become 117 days or a cross-version trend', () => {
  const rows = Array.from({ length: 117 }, (_, i) => ({
    orgId: 'A',
    date: new Date(+now - (12 - Math.floor(i / 9)) * day),
    teamId: i % 9 || null,
    calculationWindowVersion: i < 45 ? 'v2' : 'v5',
    calendarCohort: 'same',
    calendarContributors: 3,
    eventsProcessed: 100,
    confidence: 74,
    sources: ['microsoft-outlook'],
    meetingFragmentationIndex: 5,
    backToBackMeetingBlocks: i % 9 ? 3 : i === 108 ? 54 : 24,
  }));
  const history = comparableHistory(rows, 'A', null, now, 2);
  expect(history).toHaveLength(8);
  const run = (type, connections) =>
    evaluateSignal(type, SIGNAL_DEFINITIONS[type], history.at(-1), history, connections);
  const connected = [{ integrationType: 'microsoft-outlook', status: 'connected' }];
  expect(run('meeting_fatigue', connected)).toMatchObject({
    trendDays: 8,
    isSustained: false,
    sources: ['microsoft-outlook'],
    whatChanged: [{ previousValue: 24, currentValue: 54 }],
  });
  expect(run('meeting_fatigue', []).triggered).toBe(false);
  expect(run('systemic_overload', connected).triggered).toBe(false);
  expect(comparableHistory(rows, 'A', null, new Date(+now + 3 * day), 2)).toEqual([]);
});
test.each(['2026-12-28T07:00Z', '2027-01-04T07:00Z', '2027-01-01T04:00Z', '2027-03-29T06:00Z'])(
  'closed aggregates cover the first missing hours of %s without extending collection',
  (instant) => {
    const issued = new Date(instant),
      weeks = rollingReportingWeeks(issued, 'Europe/Tallinn', 4);
    const cursors = ['A', 'B'].map((actorUserId) => ({
      _id: actorUserId,
      actorUserId,
      teamId: 'T',
      eligible: true,
      from: weeks[0].start,
      until: issued,
    }));
    const events = weeks.flatMap(({ start }, i) =>
      cursors.map((c) => ({
        ...c,
        timestamp: new Date(+start + 3600000),
        _id: c._id + i,
        eventType: 'email_sent',
      }))
    );
    const collect = [];
    const data = { weeks, cursors, events, minimum: 2, population: 2 };
    mailEvidence({ ...data, collect });
    const saved = { ...weeks[0], points: archiveSample(collect[0]) };
    expect(JSON.stringify(saved)).not.toMatch(/actorUserId|responseKey|teamId|signature/);
    const recent = {
      ...data,
      cursors: cursors.map((c) => ({ ...c, from: new Date(+issued - 28 * day) })),
      events: events.slice(2),
    };
    const key = mailWeekKey({ ...data, schedule: {} }, weeks[0]);
    expect(mailWeekKey({ ...data, schedule: {}, minimum: 3 }, weeks[0])).not.toBe(key);
    expect(mailEvidence(recent)[0].points[0].value).toBeNull();
    const series = mailEvidence({ ...recent, closed: new Map([[+saved.start, saved]]) });
    expect(series[0].points.map((p) => p.value)).toEqual([2, 2, 2, 2]);
    expect(monthlyMailTotals(series).find((p) => p.key === 'email_sent').current).toBe(8);
    expect(restoreSample({ ...weeks[1] }, saved)).toEqual(weeks[1]);
  }
);
test('subscription identity survives strict casting, no pilot checkout, no paid grant from unpaid invoices', () => {
  const sub = {
    id: 'sub_x',
    items: { data: [{ price: { id: 'price_x' } }] },
    status: 'active',
    cancel_at: 1800000000,
  };
  const products = [{ plan: 'team', price: 'price_x' }];
  const fields = subscriptionPatch(sub, products, { id: 'evt', created: 124 }, { status: 'paid' });
  const q = Organization.updateOne({}, { $set: fields });
  const cast = q._castUpdate(q.getUpdate()).$set;
  expect(cast.stripeSubscriptionId).toBe('sub_x');
  expect(cast['subscription.expiresAt']).toEqual(new Date(1800000000000));
  expect(subscriptionPatch(sub, products, {}, { status: 'open' }).subscriptionPlanId).toBeNull();
  expect(
    subscriptionPatch({ ...sub, status: 'canceled' }, products, {}, { status: 'paid' })
      .subscriptionPlanId
  ).toBeNull();
  expect(checkoutEnabled({ STRIPE_SECRET_KEY: 'dummy', STRIPE_WEBHOOK_SECRET: 'dummy' })).toBe(
    false
  );
});
test('signed webhook rejects invalid signatures and requests retry on persistence failure', async () => {
  const stripe = new Stripe('local-fixture');
  const secret = 'fixture-only';
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const body = JSON.stringify({ id: 'evt_test', type: 'invoice.paid', data: { object: {} } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const fn = jest
    .fn()
    .mockRejectedValueOnce(new Error('database offline'))
    .mockResolvedValueOnce('reconciled');
  const handle = stripeHandler(() => stripe, fn);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const req = { body: Buffer.from(body), headers: { 'stripe-signature': 'wrong' } };
  await handle(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(fn).not.toHaveBeenCalled();
  req.headers['stripe-signature'] = signature;
  await handle(req, res);
  expect(res.status).toHaveBeenCalledWith(500);
  await handle(req, res);
  expect(res.json).toHaveBeenCalledWith({ received: true });
});
test('subscription replay and customer-scoped reconciliation', async () => {
  process.env.STRIPE_PRICE_VISIBILITY = 'price_x';
  const id = 'a'.repeat(24);
  const sub = {
    id: 'sub_x',
    customer: 'cus_x',
    metadata: { orgId: id },
    status: 'active',
    livemode: false,
    latest_invoice: { status: 'paid' },
    items: { data: [{ price: { id: 'price_x' } }] },
  };
  const event = {
    id: 'evt',
    type: 'invoice.paid',
    created: 123,
    livemode: false,
    data: { object: { subscription: sub.id, customer: sub.customer } },
  };
  const stripe = { subscriptions: { retrieve: async () => sub } };
  const state = {};
  const orgs = {
    findOne: (q) => ({
      select: () => ({
        lean: async () => (q._id === id && q.stripeCustomerId === 'cus_x' ? state : null),
      }),
    }),
    updateOne: jest.fn(async (q, update) => {
      Object.assign(state, update.$set);
      return { matchedCount: 1 };
    }),
  };
  const analytics = { updateOne: jest.fn() };
  await reconcileStripe(event, stripe, orgs, analytics);
  await reconcileStripe(event, stripe, orgs, analytics);
  expect(orgs.updateOne).toHaveBeenCalledTimes(1);
  expect(state.subscriptionPlanId).toBe('team');
  sub.status = 'canceled';
  await reconcileStripe(
    {
      ...event,
      id: 'evt2',
      created: 124,
      type: 'customer.subscription.deleted',
      data: { object: sub },
    },
    stripe,
    orgs,
    analytics
  );
  expect(state.subscriptionPlanId).toBeNull();
  expect(await reconcileStripe(event, stripe, orgs, analytics)).toBe('older_event');
});

test('manager responses require comparable observations to count as results', () => {
  const metric = {
    key: 'meeting_hours',
    unit: 'h',
    basisKey: 'a',
    contributors: 3,
    sources: ['calendar'],
    current: 7,
  };
  const group = {
    key: 'team',
    protectedMinimum: 2,
    metrics: [metric],
    plan: { key: metric.key, action: 'Shorten one meeting' },
  };
  const now = {
    ...group,
    metrics: [{ ...metric, status: 'comparable', previousBasisKey: 'a', previous: 7, current: 6 }],
  };
  const run = (actionStatus, current = now) =>
    followUp({ actionStatus, payload: { locale: 'et', groups: [group] } }, current, 2, 'et');
  const mismatch = run('started', {
    ...now,
    metrics: [{ ...now.metrics[0], previousBasisKey: 'b' }],
  });
  expect(mismatch.goalMet).toBeUndefined();
  expect(weeklySummary([run('started'), mismatch, run('skipped'), run(undefined)])).toEqual({
    reviewed: 2,
    measured: 1,
    met: 1,
    skipped: 1,
    unconfirmed: 1,
  });
});

test('onboarding counts only provider acknowledgements', () => {
  expect(reminderReceipt({ data: { id: 'receipt' } })).toEqual({
    success: true,
    emailId: 'receipt',
  });
  expect(reminderReceipt({ data: null, error: { message: 'unavailable' } }).success).toBe(false);
  expect(reminderReceipt({}).success).toBe(false);
});
