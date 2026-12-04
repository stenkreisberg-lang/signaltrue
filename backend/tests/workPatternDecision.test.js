import {
  clientWorkPatternReport,
  describeWorkPatternDecision,
} from '../services/workPatternDecision.js';
import { renderWorkPatternBrief28Email } from '../services/workPatternBrief28Email.js';

const meeting = {
  key: 'meeting_hours',
  current: 42.7,
  previous: 17.9,
  unit: 'h',
  status: 'comparable',
  points: [1, 8, 15, 22].map((d) => ({
    start: '2026-11-' + String(d).padStart(2, '0') + 'T00:00:00Z',
    value: 42.7,
  })),
  sources: ['Outlook'],
  contributors: 4,
  population: 4,
};
const report = (group) => ({
  id: '0123456789abcdef01234567',
  locale: 'et',
  orgName: 'Test org',
  timezone: 'Europe/Tallinn',
  periodStart: '2026-11-01T22:00:00Z',
  periodEnd: '2026-11-29T22:00:00Z',
  latestWeekStart: '2026-11-22T22:00:00Z',
  groups: [group],
});

test('a flagged older report never publishes unsafe values or a client data-check task', () => {
  const flagged = {
    ...meeting,
    status: 'review',
    points: meeting.points.map((point, i) => ({ ...point, flagged: i > 0 })),
  };
  const group = { metrics: [flagged], calendarReview: { longestMinutes: 1635, entryCount: 1 } };
  const decision = describeWorkPatternDecision(group, 'et');
  expect(decision.kind).toBe('calendar_check'); // internal interpretation only
  const saved = report(group);
  const published = clientWorkPatternReport(saved);
  expect(published.groups[0].calendarReview).toBeUndefined();
  expect(published.groups[0].metrics[0]).toMatchObject({
    current: null,
    previous: null,
    points: [
      expect.objectContaining({ value: 42.7 }),
      ...Array.from({ length: 3 }, () => expect.objectContaining({ value: null })),
    ],
  });
  const { html } = renderWorkPatternBrief28Email(
    report({
      ...group,
      metrics: [{ ...flagged, points: flagged.points.map((p) => ({ ...p, flagged: true })) }],
    })
  );
  expect(html).not.toMatch(/42,7|27 h 15 min|Vajab andmekontrolli|kontrollib Outlookis/);
  expect(html).toContain('Nädalaid ei saa veel võrrelda');
  expect(html).toContain('/app/latest-brief?report=0123456789abcdef01234567');
});
test('incomplete coverage never invents a direction or treats missing data as zero', () => {
  const group = { metrics: [{ ...meeting, previous: null, status: 'different_coverage' }] };
  expect(describeWorkPatternDecision(group, 'et')).toMatchObject({ kind: 'verify_coverage' });
  expect(
    describeWorkPatternDecision(
      { metrics: [{ ...meeting, previous: 42.5 }, ...group.metrics] },
      'et'
    )
  ).toMatchObject({ kind: 'stable', evidence: expect.stringContaining('1/2') });
});
test('verified calendar changes and encouraging changes have distinct next steps', () => {
  expect(describeWorkPatternDecision({ metrics: [meeting] }, 'et')).toMatchObject({
    kind: 'meeting_hours',
    action: expect.stringContaining('lühendada'),
  });
  expect(
    describeWorkPatternDecision({ metrics: [{ ...meeting, current: 12 }] }, 'et')
  ).toMatchObject({ kind: 'watch' });
});
