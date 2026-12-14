import { test, expect, jest } from '@jest/globals';
import {
  snapshotCommunication,
  computeWeeklyRollups,
} from '../services/integrationMetricsService.js';
import { LOCAL_WINDOW, UTC_WINDOW, comparableRows } from '../services/calendarEvidence.js';
import { localRollingWindow } from '../utils/reportingPeriods.js';
import { compareStoredWorkPatternMetrics } from '../services/workPatternParityAudit.js';
import Daily from '../models/integrationMetricsDaily.js';

const schedule = {
  timezone: 'Europe/Tallinn',
  workdayStart: '09:00',
  workdayEnd: '17:00',
  localEvidence: true,
};
const day = new Date('2026-12-13T00:00:00Z');
const { start, end } = localRollingWindow(day, schedule.timezone);

test('daily and audit use exactly the same local calendar and participant evidence as delivery', () => {
  const events = ['a', 'b'].flatMap((actorUserId) => {
    const meet = (externalId, durationMinutes, hour, metadata = {}) => ({
      actorUserId,
      teamId: 'T',
      source: 'microsoft-outlook',
      eventType: 'meeting',
      externalId,
      timestamp: new Date(+start + hour * 3600000),
      metadata: { durationMinutes, ...metadata },
    });
    const message = (t) => ({
      actorUserId,
      teamId: 'T',
      eventType: 'message',
      source: 'microsoft-teams',
      timestamp: new Date(t),
    });
    return [
      meet('large', actorUserId === 'a' ? 510 : 60, 9),
      meet('focus', 90, 14, { isFocusBlock: true }),
      meet('first', 60, 10, { isRecurring: true }),
      meet('second', 60, 11),
      meet('third', 60, 15),
      meet('before', 30, -1),
      meet('next', 30, 168),
      message(start),
      message(+end - 1),
      message(end),
      message(+start - 1),
    ];
  });
  const { coverage, meetingMetrics, messagingMetrics } = snapshotCommunication(
    events,
    day,
    schedule
  );
  expect(coverage).toMatchObject({ calendarContributors: 2, messagingContributors: 2 });
  expect(meetingMetrics).toMatchObject({
    meetingInstanceCount7d: 3,
    meetingParticipantHours7d: 6,
    recurringMeetingHours: 2,
    backToBackMeetingBlocks: 2,
    focusTimeAvailabilityHours: 6,
  });
  expect(messagingMetrics).toMatchObject({ messageCount7d: 4, afterHoursMessageCount: 4 });
  const result = compareStoredWorkPatternMetrics({
    events,
    snapshot: {
      date: day,
      calculationWindowVersion: LOCAL_WINDOW,
      ...meetingMetrics,
      ...messagingMetrics,
    },
    workSchedule: schedule,
  });
  expect(result.status).toBe('PASS');
  expect(result.period.start).toBe('2026-12-06T22:00:00.000Z');
  expect(result.period.endExclusive).toBe('2026-12-13T22:00:00.000Z');
});
test('local dates straddle DST without losing an hour, and rolling policies cannot be compared', () => {
  for (const [date, hours] of [
    ['2026-03-29', 167],
    ['2026-10-25', 169],
  ]) {
    const w = localRollingWindow(new Date(date), schedule.timezone);
    expect((w.end - w.start) / 3600000).toBe(hours);
  }
  const old = { calculationWindowVersion: UTC_WINDOW },
    current = { calculationWindowVersion: LOCAL_WINDOW };
  expect(comparableRows([old, {}, current])).toEqual([current]);
});
test('Monday verifies exactly the completed Sunday measurement, never writes overlapping windows', async () => {
  const existing = [{ date: day, teamId: null, messageCount7d: 15 }];
  const find = jest
    .spyOn(Daily, 'find')
    .mockReturnValue({ select: () => ({ lean: async () => existing }) });
  const upsert = jest.spyOn(Daily, 'findOneAndUpdate');
  try {
    expect(await computeWeeklyRollups('test', new Date('2026-12-14T05:00Z'))).toEqual(existing);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ date: day, userId: null, orgId: 'test' })
    );
    existing.length = 0;
    await expect(computeWeeklyRollups('test', new Date('2026-12-14T05:00Z'))).rejects.toThrow(
      'Missing completed'
    );
    expect(upsert).not.toHaveBeenCalled();
  } finally {
    find.mockRestore();
    upsert.mockRestore();
  }
});
