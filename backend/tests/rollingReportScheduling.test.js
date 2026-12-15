import { test, expect } from '@jest/globals';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { isOutsideWorkingHours } from '../services/integrationMetricsService.js';
import { rollingReportingWeeks } from '../utils/reportingPeriods.js';
import {
  buildRollingWorkPatternSeries,
  buildRollingWorkPatternSeriesAsync,
} from '../services/workPatternBrief28.js';

function fixture(timezone = 'Europe/Tallinn') {
  const schedule = { timezone, workdayStart: '09:00', workdayEnd: '17:00' };
  const weeks = rollingReportingWeeks(new Date('2026-10-26T08:00:00Z'), timezone, 4);
  const memberIds = new Set(Array.from({ length: 12 }, (_, i) => 'member' + i));
  const events = weeks.flatMap(({ start }) =>
    Array.from({ length: 1056 }, (_, i) => ({
      actorUserId: 'member' + (i % 12),
      teamId: 'unit',
      source: 'microsoft-teams',
      eventType: 'message',
      timestamp: new Date(+start + (i % 7) * 86400000 + Math.floor(i / 7) * 570000),
      externalId: String(+start) + '-' + i,
      metadata: { eventSource: 'teams-chat' },
    }))
  );
  return { schedule, weeks, memberIds, population: 12, minimum: 10, events };
}
test('large multi-week reports allow pending work to run before completion and preserve privacy and deduplication', async () => {
  const data = fixture();
  data.events.push({ ...data.events[0], timestamp: new Date(+data.weeks.at(-1).start + 1000) });
  data.events.push({ ...data.events[2], externalId: 'bot', metadata: { isBot: true } });
  let finished = false;
  const pending = buildRollingWorkPatternSeriesAsync(data).then((r) => {
    finished = true;
    return r;
  });
  await nextTurn();
  expect(finished).toBe(false);
  const result = await pending;
  expect(result).toEqual(buildRollingWorkPatternSeries(data));
  expect(result.metrics.find((m) => m.key === 'teams_sent').current).toBe(1056);
  const small = { ...data, memberIds: new Set([...data.memberIds].slice(0, 9)) };
  expect(
    (await buildRollingWorkPatternSeriesAsync(small)).metrics.find((m) => m.key === 'teams_sent')
      .current
  ).toBeNull();
});
test('concurrent calculations keep timezone, work boundaries and fall-back clocks independent', async () => {
  const data = fixture();
  const inputs = [data, { ...data, schedule: { ...data.schedule, timezone: 'America/New_York' } }];
  const last = data.weeks.at(-1);
  const boundaries = [
    '2026-10-23T05:59:59Z',
    '2026-10-23T06:00:00Z',
    '2026-10-23T13:59:59Z',
    '2026-10-23T14:00:00Z',
    '2026-10-25T00:30:00Z',
    '2026-10-25T01:30:00Z',
  ];
  for (const timestamp of boundaries)
    for (const actorUserId of data.memberIds)
      data.events.push({
        ...data.events[0],
        timestamp: new Date(timestamp),
        actorUserId,
        externalId: timestamp + actorUserId,
      });
  const results = await Promise.all(inputs.map(buildRollingWorkPatternSeriesAsync));
  const values = results.map((r, i) => {
    const inferred = r.metrics.find((m) => m.key === 'teams_after_hours').current;
    const direct = data.events.filter(
      (e) =>
        e.timestamp >= last.start &&
        e.timestamp < last.end &&
        isOutsideWorkingHours(e.timestamp, inputs[i].schedule)
    ).length;
    expect(inferred).toBe(direct);
    return inferred;
  });
  expect(values[0]).not.toBe(values[1]);
});
