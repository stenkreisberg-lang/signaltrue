import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import User from '../models/user.js';
import WorkEvent from '../models/workEvent.js';
import SavedBrief from '../models/workPatternBrief28.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import { getSavedRollingBrief, saveRollingBrief } from '../services/workPatternBrief28.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';

jest.setTimeout(120000);
let mongod;
const tz = 'Europe/Tallinn';
const currentTime = new Date('2026-12-04T18:00:00Z');

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await SavedBrief.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
});

async function seedFlaggedSnapshot(reference = currentTime) {
  const org = {
    _id: new mongoose.Types.ObjectId(),
    name: 'Example workplace',
    settings: { timezone: tz, minTeamSize: 2 },
  };
  const last = completedReportingWeek(reference, tz);
  const weeks = rollingReportingWeeks(last.periodEnd, tz, 4);
  const metric = {
    key: 'meeting_hours',
    unit: 'h',
    current: 27,
    status: 'review',
    contributors: 2,
    population: 2,
    baseline: null,
    previous: null,
    sources: ['Outlook'],
    points: weeks.map((week) => ({ ...week, value: 27, flagged: true })),
  };
  const original = {
    orgName: org.name,
    timezone: tz,
    locale: 'et',
    periodStart: weeks[0].start,
    latestWeekStart: weeks.at(-1).start,
    periodEnd: last.periodEnd,
    groups: [
      {
        key: 'organisation',
        metrics: [metric],
        calendarReview: { entryCount: 1, longestMinutes: 1620 },
      },
    ],
  };
  const snapshot = await SavedBrief.create({
    orgId: org._id,
    periodEnd: last.periodEnd,
    payload: original,
  });
  const a = new mongoose.Types.ObjectId();
  const all = [a,...Array.from({ length: 9 },()=>new mongoose.Types.ObjectId())];
  await User.collection.insertMany(
    all.map((_id) => ({
      _id,
      orgId: org._id,
      accountStatus: 'active',
      email: _id + '@example.test',
    }))
  );
  await WorkEvent.create(
    weeks.flatMap((week, n) =>
      all.flatMap((actorUserId, index) =>
        [60, 1620].map((durationMinutes) => ({
          orgId: org._id,
          actorUserId,
          source: 'microsoft-outlook',
          eventType: 'meeting',
          timestamp: new Date(+week.start + 14 * 3600000),
          externalId: `${org._id}-${n}-${durationMinutes}-${index}`,
          metadata: {
            meetingInstanceIdHash: `${org._id}-${n}-${durationMinutes}`,
            durationMinutes,
          },
        }))
      )
    )
  );
  return { org, original, snapshot, last };
}

test('replays the exact current unsent report once, leaving the original and events immutable', async () => {
  const { org, original, snapshot, last } = await seedFlaggedSnapshot();
  // This is an older-format digest that never referenced this rolling report.
  await WeeklyBriefDispatch.create({
    _id: 'weekly:' + org._id + ':' + last.periodStart.toISOString(),
    orgId: org._id,
    periodStart: last.periodStart,
    status: 'sent',
  });
  const docs = await Promise.all(
    Array.from({ length: 4 }, () =>
      getSavedRollingBrief(org, snapshot.id, { now: currentTime, includeCalendarDiagnostics: true })
    )
  );
  for (const read of docs) {
    expect(read).toEqual(docs[0]);
    expect(read).toMatchObject({
      id: snapshot.id,
      periodStart: original.periodStart,
      latestWeekStart: original.latestWeekStart,
      periodEnd: original.periodEnd,
      calendarExclusions: {
        thresholdMinutes: 480,
        periods: Array.from({ length: 4 }, () =>
          expect.objectContaining({ entryCount: 1, maximumMinutes: 1620 })
        ),
      },
    });
    expect(read.groups[0].metrics[0]).toMatchObject({
      current: 1,
      previous: 1,
      status: 'comparable',
      points: Array.from({ length: 4 }, () =>
        expect.objectContaining({ value: 1, flagged: false })
      ),
    });
  }
  const persisted = await SavedBrief.findById(snapshot._id).lean();
  expect(persisted.payload).toEqual(original);
  expect(persisted.projection.revision).toBe(2);

  const rawEventsBefore = await WorkEvent.find({ orgId: org._id }).lean();
  expect(rawEventsBefore).toHaveLength(80);
  expect(rawEventsBefore.filter((r) => r.metadata.durationMinutes === 1620)).toHaveLength(40);
  expect(await SavedBrief.countDocuments({ orgId: org._id })).toBe(1);

  const withoutDiagnostics = await saveRollingBrief(org, last.periodEnd);
  expect(withoutDiagnostics.id).toBe(snapshot.id);
  expect(withoutDiagnostics.calendarExclusions).toBeUndefined();
  expect(withoutDiagnostics.groups[0].internalCalendarExclusions).toBeUndefined();
  expect(
    await getSavedRollingBrief({ ...org, _id: new mongoose.Types.ObjectId() }, snapshot.id)
  ).toBeNull();
});

test.each([
  ['historical window', new Date('2026-11-27T18:00:00Z'), null],
  ['dispatched exact report', currentTime, 'sent'],
  ['ambiguous delivery lock', currentTime, 'unknown'],
])(
  'safely redacts flagged old values without reinterpreting a %s',
  async (_title, reference, status) => {
    const { org, original, snapshot, last } = await seedFlaggedSnapshot(reference);
    if (status) {
      await WeeklyBriefDispatch.create({
        _id: 'weekly:' + org._id + ':' + last.periodStart.toISOString(),
        orgId: org._id,
        periodStart: last.periodStart,
        status,
        ...(status === 'sent' ? { workPatternBriefId: snapshot._id } : {}),
      });
    }
    const result = await getSavedRollingBrief(org, snapshot.id, {
      now: currentTime,
      includeCalendarDiagnostics: true,
    });
    expect(result.id).toBe(snapshot.id);
    expect(result.calendarExclusions).toBeUndefined();
    expect(result.groups[0].calendarQuality).toEqual({ status: 'historical_unverified' });
    expect(result.groups[0].metrics[0].points.map((point) => point.value)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect((await SavedBrief.findById(snapshot._id).lean()).payload).toEqual(original);
  }
);
