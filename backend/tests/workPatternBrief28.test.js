import { describe, expect, test } from '@jest/globals';
import { rollingReportingWeeks } from '../utils/reportingPeriods.js';
import {
  buildRollingWorkPatternSeries,
  sanitizeLegacyCalendarPayload,
} from '../services/workPatternBrief28.js';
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

  test('filters oversized occurrences before measuring all weeks; retains exactly eight hours', () => {
    const weeks = windows('2026-12-01T08:00:00Z', 7);
    const events = weeks.flatMap((week, i) => {
      const stamp = +week.start + 12 * 3600000;
      const real = i === 6 ? 480 : 60;
      // The short copy of the large calendar occurrence must not restore it.
      const copy = actor('b', 'long-' + i, stamp, 30);
      const huge = actor('a', 'long-' + i, stamp, 480);
      huge.metadata.startTime = new Date(stamp);
      huge.metadata.endTime = new Date(stamp + 1635 * 60000);
      return [
        actor('a', 'real-' + i, stamp, real),
        actor('b', 'real-' + i, stamp, real),
        huge,
        copy,
        actor('outside', 'out-' + i, stamp, 2880),
        actor('a', 'chat-a-' + i, stamp, 0, 'message'),
        actor('b', 'chat-b-' + i, stamp, 0, 'message'),
      ];
    });
    const output = series(weeks, events);
    expect(output.calendarQuality).toEqual({ status: 'filtered' });
    expect(output.calendarReview).toBeNull();
    expect(output.internalCalendarExclusions).toHaveLength(7);
    expect(output.internalCalendarExclusions.at(-1)).toMatchObject({
      entryCount: 1,
      maximumMinutes: 1635,
    });
    expect(output.metrics[0]).toMatchObject({
      current: 8,
      previous: 1,
      baseline: 1,
      status: 'comparable',
      contributors: 2,
      points: [
        { value: 1 },
        { value: 1 },
        { value: 1 },
        { value: 8, flagged: false, continuous: true },
      ],
    });
    expect(output.metrics[1].status).toBe('comparable');
    expect(output.metrics[2].status).toBe('comparable');
    expect(JSON.stringify(output)).not.toContain('long-6');
  });

  test('applies the contributor floor again after exclusions; chat is not suppressed', () => {
    const weeks = windows('2026-12-01T08:00:00Z', 7);
    const stamp = +weeks.at(-1).start + 13 * 3600000;
    const output = series(weeks, [
      actor('a', 'a', stamp, 60),
      actor('b', 'b', stamp, 481),
      actor('a', 'chat-a', stamp, 0, 'message'),
      actor('b', 'chat-b', stamp, 0, 'message'),
    ]);
    expect(output.metrics[0]).toMatchObject({
      current: null,
      contributors: null,
      status: 'unavailable',
    });
    expect(output.metrics[1]).toMatchObject({
      current: null,
      contributors: null,
      status: 'unavailable',
    });
    expect(output.metrics[2].current).not.toBeNull();
  });

  test('historical fallback removes flagged numbers and comparisons without modifying original', () => {
    const stale = {
      groups: [
        {
          key: 'organisation',
          calendarReview: { entryCount: 1, longestMinutes: 1600 },
          nextAction: 'Investigate the long meeting',
          metrics: [
            {
              key: 'meeting_hours',
              current: 27,
              previous: null,
              baseline: 1,
              status: 'review',
              contributors: 22,
              sources: ['Outlook'],
              meetingBreakdown: { recurring: 3, other: 24 },
              points: [
                { value: 1, flagged: false },
                { value: 8, flagged: true },
                { value: 2, flagged: false, continuous: true },
                { value: 27, flagged: true },
              ],
            },
            { key: 'after_hours', current: 7 },
          ],
        },
      ],
    };
    const corrected = sanitizeLegacyCalendarPayload(stale);
    const group = corrected.groups[0];
    expect(group.calendarQuality).toEqual({ status: 'historical_unverified' });
    expect(group.calendarReview).toBeNull();
    expect(group.nextAction).toBeUndefined();
    expect(group.metrics[0]).toMatchObject({
      current: null,
      previous: null,
      baseline: null,
      contributors: null,
      sources: [],
      status: 'unavailable',
      points: [{ value: 1 }, { value: null }, { value: 2, continuous: false }, { value: null }],
    });
    expect(group.metrics[0].meetingBreakdown).toBeUndefined();
    expect(group.metrics[1].current).toBe(7);
    expect(stale.groups[0].metrics[0].current).toBe(27);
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
      groups: [
        { ...group, key: 'managers' },
        { ...group, key: 'organisation' },
      ],
    };
    const mail = renderWorkPatternBrief28Email(report);
    expect(mail.reportId).toBe(report.id);
    expect(mail.html).toContain('10 Nov – 7 December 2026');
    expect(mail.html).toContain('Latest week: 1 Dec – 7 Dec');
    expect(mail.html).toContain('Pilot &amp; Co.');
    expect(mail.html).toContain('Whole organization');
    expect(mail.html).toContain(
      '/app/latest-brief?report=' + report.id + '&amp;group=organisation'
    );
  });
});

test('observed Teams volume, weekend privacy, recurring hours, transitions and comparable change reach client HTML', () => {
  const weeks = windows('2026-12-14T09:00:00Z', 7);
  const events = weeks.flatMap(({ start }, i) =>
    ['a', 'b'].flatMap((person) => {
      const stamp = +start + 10 * 3600000;
      const chat = (suffix, hour) =>
        actor(person, person + i + suffix, +start + hour * 3600000, 0, 'message');
      const recurring = actor(person, 'series' + i, stamp, 60);
      recurring.metadata.isRecurring = true;
      const row = chat('day', 12);
      return [
        recurring,
        actor(person, 'next' + i, stamp + 65 * 60000, 30),
        row,
        { ...row },
        chat('late', 19),
        chat('sat', 121),
        ...(i === 6 ? [chat('night', 22)] : [chat('day2', 13), chat('day3', 14)]),
      ];
    })
  );
  const group = { key: 'organisation', ...series(weeks, events) };
  const metric = (key) => group.metrics.find((m) => m.key === key);
  expect(metric('teams_sent')).toMatchObject({ previous: 10, current: 8, unit: 'count' });
  expect(metric('teams_after_hours')).toMatchObject({ previous: 4, current: 6 });
  expect(metric('recurring_hours').current).toBe(1);
  expect(metric('back_to_back').current).toBe(2);
  expect(group.teamsWeekend28).toBe(8);
  const report = {
    id: 'sample',
    orgName: 'Example',
    locale: 'et',
    timezone,
    periodStart: weeks.at(-4).start,
    periodEnd: weeks.at(-1).end,
    latestWeekStart: weeks.at(-1).start,
    groups: [group],
  };
  const { html } = renderWorkPatternBrief28Email(report, { appUrl: 'https://example.test' });
  expect(html).toContain('Teamsis saadeti kokku vähem');
  expect(html).toContain('nelja nädala jooksul kokku 8');
  expect(html).toContain('Korduvate koosolekute');
  expect(html).toContain('Järjestikused');
  const privacy = series(
    weeks,
    events.filter((e) => e.actorUserId !== 'b' || !e.externalId.includes('sat'))
  );
  expect(privacy.teamsWeekend28).toBeNull();
  const moved = series(
    weeks,
    events.map((e) => (e.timestamp >= weeks.at(-1).start ? { ...e, teamId: 'new' } : e))
  );
  expect(moved.metrics.find((m) => m.key === 'teams_sent').previous).toBeNull();
});
