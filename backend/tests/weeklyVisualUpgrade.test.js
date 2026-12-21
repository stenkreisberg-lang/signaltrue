import { test, expect } from '@jest/globals';
import { rollingReportingWeeks } from '../utils/reportingPeriods.js';
import {
  buildRollingWorkPatternSeries,
  priorCalendarAction,
} from '../services/workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from '../services/workPatternBrief28Email.js';
import { clientWorkPatternGroup } from '../services/workPatternDecision.js';
import { comparisonRows, followUp } from '../services/weeklyComparison.js';
import { availability } from '../services/weeklyAvailability.js';
import {
  managerWeeklyPackage,
  isManagerDeliveryWindow,
} from '../services/managerWeeklyDeliveryService.js';
import { mailEvidence } from '../services/outlookMailEvidence.js';

const weeks = rollingReportingWeeks(new Date('2026-12-21T09:00:00Z'), 'UTC', 8);
const end = weeks.at(-1).end;
const members = ['a', 'b'];
const input = {
  weeks,
  memberIds: new Set(members),
  minimum: 2,
  population: 2,
  schedule: { timezone: 'UTC', workdayStart: '09:00', workdayEnd: '17:00' },
  captureBasis: true,
};
const events = weeks.flatMap(({ start }, i) =>
  members.map((actorUserId) => ({
    actorUserId,
    externalId: actorUserId + '-' + i,
    teamId: 'sample',
    eventType: 'meeting',
    source: 'microsoft-outlook',
    timestamp: new Date(+start + 12 * 3600000),
    metadata: { durationMinutes: i === 7 ? 120 : 60 },
  }))
);
const series = buildRollingWorkPatternSeries({ ...input, events });
const group = { key: 'organisation', ...series };
const report = {
  id: 'link',
  orgName: 'Test & Co',
  timezone: 'UTC',
  locale: 'en',
  periodStart: weeks.at(-4).start,
  periodEnd: end,
  latestWeekStart: weeks.at(-1).start,
  groups: [group],
};
test('four continuous points, equivalent 28-day periods and measured open blocks include both day edges', () => {
  const free = series.metrics[1];
  expect(free.points.map((p) => p.value)).toEqual([7, 7, 7, 6]);
  expect(free.points.slice(1).every((p) => p.continuous)).toBe(true);
  expect(free.comparison28).toEqual({ previous: 7, current: 6.8 });
  expect(free.availability.current.minutes).toEqual([240, 0, 0, 0, 720]);
  const clean = clientWorkPatternGroup(group, 'en');
  expect(clean.decision.metricKey).toBe('focus_time');
  expect(renderWorkPatternBrief28Email(report).html).toContain('No comparable result is available');
  expect(clean.decision.evidence).toContain('1 h → 2 h');
  expect(clean.decision.evidence).toContain('7 h → 6 h');
  expect(JSON.stringify(clean)).not.toMatch(/basisKey|actorUserId|protectedMinimum/);
});
test('only proven empty days count, absences are excluded and changed workday coverage breaks the line', () => {
  const week = weeks.at(-1),
    start = new Date(+week.start + 9 * 3600000);
  const window = { start, end: new Date(+start + 8 * 3600000) };
  const plans = new Map(members.map((a) => [a, [window]]));
  const args = {
    ...input,
    week,
    meetings: [],
    rows: [],
    context: { covered: new Set(members), plans },
  };
  expect(availability(args).value).toBe(8);
  expect(availability({ ...args, context: { plans, covered: new Set(['a']) } }).value).toBeNull();
  const absence = {
    actorUserId: 'a',
    timestamp: start,
    eventType: 'meeting',
    metadata: { isOutOfOffice: true, durationMinutes: 480 },
  };
  expect(availability({ ...args, rows: [absence] }).value).toBeNull();
  const extra = events.slice(-2).map((e) => ({
    ...e,
    externalId: e.externalId + '-extra',
    timestamp: new Date(+e.timestamp + 86400000),
  }));
  const mixed = buildRollingWorkPatternSeries({ ...input, events: [...events, ...extra] })
    .metrics[1];
  expect(mixed.points.at(-1).continuous).toBe(false);
  expect(mixed.previous).toBeNull();
  expect(mixed.comparison28).toBeUndefined();
});
test('a shared scale renders PNGs with distinct CIDs for two assigned teams and a readable offline fallback', () => {
  const email = renderWorkPatternBrief28Email(report);
  expect(email.html).toContain('cid:weekly-calendar');
  expect(email.html).toContain('Test &amp; Co');
  expect(email.html).toContain('Scattered meetings');
  expect(email.html).toContain('Grouped meetings');
  expect(email.html).toContain('Outlook email data is unavailable');
  expect(Buffer.from(email.attachments[0].content, 'base64').subarray(1, 4).toString()).toBe('PNG');
  const preview = renderWorkPatternBrief28Email(report, { embedded: false });
  expect(preview.html).toContain('data:image/png;base64,' + email.attachments[0].content);
  expect(preview.attachments).toHaveLength(0);
  const teams = ['A', 'B'].map((teamName) => ({
    teamName,
    weekly: { ...report, groups: [{ ...group, key: 'team' }] },
  }));
  const packet = managerWeeklyPackage(
    { locale: 'en', teams, missingScopes: [] },
    'https://example.com'
  );
  expect(packet.attachments.map((a) => a.contentId)).toEqual([
    'team-0-calendar',
    'team-1-calendar',
  ]);
  expect(packet.html).not.toContain('Test &amp; Co');
  expect(managerWeeklyPackage({ teams: [{ weekly: report }] })).toBeNull();
  expect(isManagerDeliveryWindow(new Date('2026-12-21T07:00:00Z'), 'Europe/Tallinn', true)).toBe(
    true
  );
  expect(isManagerDeliveryWindow(new Date('2026-12-21T06:30:00Z'), 'Europe/Tallinn')).toBe(true);
});
test('two-person departments are valid, a single hidden residual triggers complementary suppression', () => {
  const row = (n, name) => ({ name, metrics: [{ ...series.metrics[0], contributors: n }] });
  const safe = comparisonRows(row(6), row(2), row(4), [row(2, 'A'), row(2, 'B')], 2);
  expect(safe.roles).toHaveLength(1);
  expect(safe.departments).toHaveLength(2);
  expect(
    comparisonRows(row(5), row(1), row(4), [row(2, 'A'), row(2, 'B')], 2).departments
  ).toHaveLength(0);
  expect(
    comparisonRows(row(7), row(2), row(5), [row(2, 'A'), row(2, 'B')], 2).departments
  ).toHaveLength(1);
});
test('previous outcome requires matching metric, population and source fingerprint', () => {
  const m = group.metrics[1];
  const before = { ...m, current: m.previous, basisKey: m.previousBasisKey };
  const prior = {
    payload: {
      locale: 'en',
      groups: [
        {
          key: 'organisation',
          protectedMinimum: 2,
          plan: { key: m.key, action: 'Try a block' },
          metrics: [before],
        },
      ],
    },
    actionStatus: 'started',
  };
  expect(followUp(prior, group, 2, 'en')).toMatchObject({
    status: 'started',
    before: 7,
    after: 6,
    goalMet: false,
  });
  before.basisKey = 'changed';
  expect(followUp(prior, group, 2, 'en').after).toBeUndefined();
  expect(followUp(prior, group, 3, 'en')).toBeNull();
});
test('verified mail data gets its own trend, missing coverage does not become zero', () => {
  const cursors = members.map((actorUserId) => ({
    actorUserId,
    teamId: 'sample',
    eligible: true,
    from: weeks[0].start,
    until: end,
  }));
  const mailEvents = weeks.flatMap(({ start }, i) =>
    members.flatMap((actorUserId) =>
      [12, 21].map((hour) => ({
        _id: actorUserId + i + 'x' + hour,
        actorUserId,
        teamId: 'sample',
        timestamp: new Date(+start + hour * 3600000),
        eventType: 'email_sent',
      }))
    )
  );
  const mail = mailEvidence({ ...input, events: mailEvents, cursors });
  expect(mail.find((m) => m.key === 'email_after_hours').current).toBe(50);
  const { html } = renderWorkPatternBrief28Email({
    ...report,
    groups: [{ ...group, metrics: [...group.metrics, ...mail] }],
  });
  expect(html).toContain('cid:weekly-communication');
  expect(html).toContain('Outlook · sent emails');
  expect(html.match(/Outlook mailboxes 2/g)).toHaveLength(1);
  expect(html).toContain('only weeks with complete data for every eligible mailbox');
  expect(html).not.toContain('Outlook Mail 2/2');
  const et = renderWorkPatternBrief28Email({
    ...report,
    locale: 'et',
    groups: [{ ...group, metrics: [...group.metrics, ...mail] }],
  });
  expect(et.html).toContain('Outlooki postkaste 2');
  expect(et.html).toContain('terve nädala kohta');
  expect(html).not.toContain('Outlook email data is unavailable');
  expect(
    mailEvidence({ ...input, events: mailEvents, cursors: cursors.slice(1) }).every(
      (m) => m.current == null
    )
  ).toBe(true);
});

test('fewer hours with persistent short gaps leads to one measurable calendar change', () => {
  const pattern = (previous, current, status = 'comparable', locale = 'en') =>
    clientWorkPatternGroup(
      {
        key: 'organisation',
        metrics: [
          { key: 'meeting_hours', previous: 14.2, current: 12.9, status: 'comparable', unit: 'h' },
          { key: 'back_to_back', previous, current, status, unit: 'count' },
        ],
      },
      locale
    ).decision;
  const decision = pattern(67, 66);
  expect(decision.metricKey).toBe('back_to_back');
  expect(decision.evidence).toContain('14.2 h → 12.9 h');
  expect(decision.evidence).toContain('67 → 66');
  expect(decision.action).toContain('ten minutes');
  expect(pattern(67, 66, 'comparable', 'et').action).toContain('Tiimijuht');
  expect(pattern(67, 66, 'different_coverage').metricKey).not.toBe('back_to_back');
  expect(pattern(67, 50).metricKey).not.toBe('back_to_back');
  expect(pattern(1, 1).metricKey).not.toBe('back_to_back');
  expect(pattern(0, 0).metricKey).not.toBe('back_to_back');
  expect(pattern(10, 12).headline).toContain('more back-to-back');
});

test('legacy follow-up restores the issued instruction, with figures only from the current series', () => {
  const historical = {
    key: 'organisation',
    nextStep: 'meeting_hours',
    nextAction:
      'Review the rise in meeting time with the team lead. Pick one recurring meeting to shorten and check again in a week.',
    metrics: [
      {
        key: 'meeting_hours',
        current: 27,
        previous: 14,
        contributors: 4,
        unit: 'h',
        status: 'comparable',
      },
    ],
  };
  const prior = {
    calendarRevision: 2,
    payload: {
      periodEnd: weeks.at(-1).start,
      latestWeekStart: weeks.at(-2).start,
      locale: 'en',
      groups: [historical],
    },
  };
  const current = { ...group, protectedMinimum: 2 };
  const action = priorCalendarAction(prior, current, 2, 'en');
  expect(action).toMatchObject({
    key: 'meeting_hours',
    before: 1,
    after: 2,
    unit: 'h',
    recalculated: true,
    status: 'unconfirmed',
  });
  expect(action.action).toContain('reviews recurring meetings');
  expect(action.goalMet).toBeUndefined();
  expect(
    renderWorkPatternBrief28Email({ ...report, groups: [{ ...current, followUp: action }] }).html
  ).toContain('Both weeks were recalculated');
  expect(priorCalendarAction(prior, current, 3, 'en')).toBeNull();
  expect(priorCalendarAction(prior, current, 2, 'et')).toBeNull();
  expect(priorCalendarAction(prior, { ...current, key: 'team' }, 2, 'en')).toBeNull();
  const dropped = {
    ...current,
    metrics: [{ ...current.metrics[0], status: 'different_coverage' }],
  };
  expect(priorCalendarAction(prior, dropped, 2, 'en').after).toBeUndefined();
  historical.nextAction = 'Arbitrary text must not appear';
  expect(priorCalendarAction(prior, current, 2, 'en')).toBeNull();
});

test('legacy focus recommendation remains intact when a newer combined rule would fire', () => {
  const archived = {
    key: 'organisation',
    nextAction: 'prior',
    metrics: [
      {
        key: 'meeting_hours',
        previous: 12,
        current: 11,
        contributors: 3,
        unit: 'h',
        status: 'comparable',
      },
      {
        key: 'focus_time',
        previous: 5,
        current: 4,
        contributors: 3,
        unit: 'h',
        status: 'comparable',
      },
      {
        key: 'back_to_back',
        previous: 30,
        current: 31,
        contributors: 3,
        unit: 'count',
        status: 'comparable',
      },
    ],
  };
  const decision = clientWorkPatternGroup(archived, 'et').decision;
  expect(decision.metricKey).toBe('focus_time');
  expect(decision.action).toContain('proovib koos tiimiga');
  expect(
    clientWorkPatternGroup({ ...archived, comparison: { roles: [], departments: [] } }, 'et')
      .decision.action
  ).not.toEqual(decision.action);
});
