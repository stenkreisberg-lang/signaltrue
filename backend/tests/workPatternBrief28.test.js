import { describe, expect, test } from '@jest/globals';
import { rollingReportingWeeks } from '../utils/reportingPeriods.js';
import { buildRollingWorkPatternSeries } from '../services/workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from '../services/workPatternBrief28Email.js';

const timezone = 'Europe/Tallinn';
const windows = (date, n) => rollingReportingWeeks(new Date(date), timezone, n);
const iso = (d) => d.toISOString();
const actor = (actorUserId, externalId, timestamp, durationMinutes, eventType = 'meeting') => ({
  actorUserId,
  externalId,
  timestamp: new Date(timestamp),
  eventType,
  source: eventType === 'meeting' ? 'microsoft-outlook' : 'microsoft-teams',
  metadata: { durationMinutes },
});
const series = (weeks, events) =>
  buildRollingWorkPatternSeries({
    weeks,
    events,
    memberIds: new Set(['a', 'b', 'c']),
    population: 3,
    minimum: 2,
    schedule: { timezone, workdayStart: '09:00', workdayEnd: '17:00' },
  });

describe('weekly delivery with a rolling four-week lookback', () => {
  test.each([
    ['2026-12-01T08:00:00Z', '2026-11-02T22:00:00.000Z', '2026-11-30T22:00:00.000Z'],
    ['2026-12-08T08:00:00Z', '2026-11-09T22:00:00.000Z', '2026-12-07T22:00:00.000Z'],
  ])('anchors the report to the actual local issue date: %s', (date, start, end) => {
    const w = windows(date, 4);
    expect(iso(w[0].start)).toBe(start);
    expect(iso(w[3].end)).toBe(end);
    expect(w.every((bin, i) => !i || +w[i - 1].end === +bin.start)).toBe(true);
  });

  test('uses local calendar weeks across the DST change', () => {
    const w = windows('2026-10-27T09:00:00Z', 4);
    expect(iso(w[0].start)).toBe('2026-09-28T21:00:00.000Z');
    expect(iso(w[3].end)).toBe('2026-10-26T22:00:00.000Z');
    expect((+w[3].end - +w[0].start) / 3600000).toBe(28 * 24 + 1);
  });

  test('keeps long entries visible but does not publish an unverified comparison', () => {
    const weeks = windows('2026-12-01T08:00:00Z', 7);
    const events = weeks.flatMap((week, i) => {
      const stamp = +week.start + 12 * 3600000;
      const duration = i === 6 ? 1635 : 60;
      return [
        actor('a', 'same-' + i, stamp, duration),
        actor('b', 'same-' + i, stamp, duration),
        actor('outside', 'out-' + i, stamp, 2880),
        actor('a', 'chat-a-' + i, stamp, 0, 'message'),
        actor('b', 'chat-b-' + i, stamp, 0, 'message'),
      ];
    });
    const output = series(weeks, events);
    expect(output.calendarReview).toEqual({ entryCount: 1, longestMinutes: 1635 });
    expect(output.metrics[0]).toMatchObject({
      current: 27.3,
      previous: null,
      baseline: 1,
      status: 'review',
      contributors: 2,
      points: [
        { value: 1 },
        { value: 1 },
        { value: 1 },
        { value: 27.3, flagged: true, continuous: false },
      ],
    });
    expect(output.metrics[1].status).toBe('review');
    expect(output.metrics[2].status).toBe('comparable');
    expect(JSON.stringify(output)).not.toContain('same-6');
  });

  test('withholds small cohorts and breaks comparisons when coverage changes', () => {
    const weeks = windows('2026-12-08T08:00:00Z', 7);
    const prev = +weeks[5].start + 13 * 3600000;
    const cur = +weeks[6].start + 13 * 3600000;
    const output = series(weeks, [
      actor('a', 'p-a', prev, 60),
      actor('b', 'p-b', prev, 60),
      actor('a', 'c-a', cur, 60),
      actor('c', 'c-c', cur, 60),
      actor('a', 'm-a', cur, 0, 'message'),
    ]);
    expect(output.metrics[0]).toMatchObject({
      current: 1,
      previous: null,
      status: 'different_coverage',
    });
    expect(output.metrics[0].points.at(-1).continuous).toBe(false);
    expect(output.metrics[2]).toMatchObject({
      current: null,
      contributors: null,
      status: 'unavailable',
    });
  });

  test('email uses the exact archived report reference and both period scopes', () => {
    const weeks = windows('2026-12-08T08:00:00Z', 7);
    const group = series(weeks, []);
    const report = {
      id: '0123456789abcdef01234567',
      orgName: 'Pilot & Co.',
      locale: 'en',
      timezone,
      periodStart: weeks.at(-4).start,
      periodEnd: weeks.at(-1).end,
      latestWeekStart: weeks.at(-1).start,
      groups: [group],
    };
    const mail = renderWorkPatternBrief28Email(report);
    expect(mail.reportId).toBe(report.id);
    expect(mail.html).toContain('10 Nov – 7 December 2026');
    expect(mail.html).toContain('Latest week: 1 Dec – 7 Dec');
    expect(mail.html).toContain('Pilot &amp; Co.');
    expect(mail.html).toContain('/app/latest-brief?report=' + report.id);
  });
});
