import { expect, test } from '@jest/globals';
import { reportingMinimum } from '../utils/reportingMinimum.js';
import { measure } from '../services/v5/metrics.js';
import { privateCell, publishable } from '../services/v5/policy.js';

const week = {
  start: new Date('2026-12-07T00:00:00Z'),
  end: new Date('2026-12-14T00:00:00Z'),
  timezone: 'UTC',
};
const events = (actors) => actors.map((actorUserId, index) => ({
  actorUserId, externalId: String(index), stream: 'teams', eventType: 'message', timestamp: week.start,
}));
function messages(actors, { ids = ['a', 'b'], floor, complete = true } = {}) {
  return measure({
    week, now: week.end, people: ids.map(id => ({ id })), events: events(actors),
    options: { floor },
    proof: { teams: { permission: true, success: ids, complete, at: week.end } },
  }).teams;
}

test('the reporting minimum cannot drop below two and honours stricter policies', () => {
  expect(reportingMinimum()).toBe(2);
  expect(reportingMinimum(0, 1, null, NaN)).toBe(2);
  expect(reportingMinimum(2, 4, 3)).toBe(4);
  expect(reportingMinimum('3.1')).toBe(4);
});

test('balanced and uneven pairs qualify for both rolling and weekly metrics', () => {
  for (const actors of [['a','b'], ['a','b','b']]) {
    expect(privateCell(events(actors))).toBe(false);
    expect(messages(actors).value).toBe(actors.length);
  }
  expect(privateCell(events(['a','b','c','c','c']))).toBe(true);
});

test('two rows cannot turn one mapped person into two contributors', () => {
  expect(privateCell(events(['a','a']), 1)).toBe(true);
  expect(privateCell(events(['a',null]))).toBe(true);
  expect(messages(['a','a'], { floor: 1 }).value).toBeNull();
  expect(messages(['a','a'], { ids: ['a','a'] }).value).toBeNull();
  expect(messages(['a','unmapped']).value).toBeNull();
});

test('coverage and higher configured minimums still apply to a pair', () => {
  expect(messages(['a','b'], { complete: false }).value).toBeNull();
  expect(messages(['a','b'], { floor: 3 }).value).toBeNull();
  expect(privateCell(events(['a','b']), 3)).toBe(true);
});

test('archive publication requires proof of the current minimum', () => {
  const saved = (protectedMinimum) => ({
    groups: [{ key: 'organisation', protectedMinimum, metrics: [{ key: 'teams', current: 8 }] }],
  });
  expect(publishable(saved(2)).groups[0].metrics[0].current).toBe(8);
  expect(publishable(saved(2), 3).privacyRestricted).toBe(true);
  expect(publishable(saved(1), 1).privacyRestricted).toBe(true);
  expect(publishable(saved()).privacyRestricted).toBe(true);
});
