import { describeWorkPatternDecision } from '../services/workPatternDecision.js';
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

test('suspect calendar time yields a source check, not a calendar change', () => {
  const group = { metrics: [meeting], calendarReview: { longestMinutes: 1635, entryCount: 1 } };
  const decision = describeWorkPatternDecision(group, 'et');
  expect(decision.kind).toBe('calendar_check');
  expect(decision.evidence).toContain('27 h 15 min');
  expect(decision.evidence).not.toContain('42,7');
  expect(decision.action).not.toContain('lühendada');
  const { html } = renderWorkPatternBrief28Email(report(group));
  expect(html).toContain(decision.headline);
  expect(html.indexOf(decision.action)).toBeLessThan(html.indexOf('Mõõdik'));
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
