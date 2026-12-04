import { describe, expect, test } from '@jest/globals';
import {
  buildExecutiveWorkload,
  buildManagerWorkload,
  buildPilotWorkloadHistory,
  recordActorWorkload,
} from '../services/pilotWorkloadService.js';

const person = (_id, teamId) => ({ _id, teamId });
const meeting = (actorUserId, id, durationMinutes, extra = {}) => ({
  actorUserId,
  eventType: 'meeting',
  source: 'microsoft-outlook',
  metadata: { meetingInstanceIdHash: id, durationMinutes, ...extra },
});
const message = (actorUserId, externalId) => ({
  actorUserId,
  eventType: 'message',
  source: 'microsoft-teams',
  externalId,
});

describe('private pilot workload computations', () => {
  const people = [
    person('manager', 'a'),
    person('peer-manager', 'a'),
    person('one', 'a'),
    person('two', 'a'),
    person('ceo', 'b'),
    person('other', 'b'),
  ];
  const managerIds = new Set(['manager', 'peer-manager', 'ceo']);
  const actorData = recordActorWorkload([
    meeting('manager', 'a', 240),
    meeting('manager', 'a', 120),
    meeting('peer-manager', 'a', 240),
    meeting('one', 'b', 60),
    meeting('two', 'c', 180),
    meeting('ceo', 'd', 420),
    meeting('other', 'e', 600, { isCancelled: true }),
    meeting('other', 'f', 600, { attendeeResponseStatus: 'declined' }),
    message('manager', 'a'),
    message('manager', 'a'),
    message('one', 'b'),
  ]);
  const input = { actorData, people, managerIds, minimum: 2 };

  test('deduplicates calendar and messaging records and hides a source below the floor', () => {
    expect(buildManagerWorkload({ ...input, teamId: 'a', viewerId: 'manager' })).toEqual({
      team: { meetingHours: 2, messages: null },
      teamIncludingMe: { meetingHours: 2.7, messages: null },
      personal: { meetingHours: 4, messages: 1 },
    });
  });
  test('a manager cannot bring the department over the privacy floor by adding their own data', () => {
    const fewer = people.filter((p) => p._id !== 'two');
    const result = buildManagerWorkload({
      ...input,
      people: fewer,
      teamId: 'a',
      viewerId: 'manager',
    });
    expect(result.team.meetingHours).toBeNull();
    expect(result.teamIncludingMe.meetingHours).toBeNull();
    expect(result.personal.meetingHours).toBe(4);
  });
  test('company includes managers once and only exposes aggregate eligible sources', () => {
    const result = buildExecutiveWorkload({ ...input, people: [...people, person('ceo', 'a')] });
    expect(result).toEqual({
      company: { meetingHours: 3.8, messages: null },
      managers: { meetingHours: 5, messages: null },
    });
    expect(
      buildExecutiveWorkload({ ...input, people: people.filter((p) => p._id !== 'two') }).managers
        .meetingHours
    ).toBeNull();
  });
});

describe('completed four-week workload history', () => {
  const people = [
    person('manager', 'a'),
    person('one', 'a'),
    person('two', 'a'),
    person('three', 'a'),
    person('outside', 'b'),
  ];
  const managerIds = new Set(['manager']);
  const starts = [
    '2026-10-25T22:00:00Z',
    '2026-11-01T22:00:00Z',
    '2026-11-08T22:00:00Z',
    '2026-11-15T22:00:00Z',
    '2026-11-22T22:00:00Z',
  ];
  const weeks = starts
    .slice(0, -1)
    .map((start, i) => ({ start: new Date(start), end: new Date(starts[i + 1]) }));
  const at = (index, row) => ({ ...row, timestamp: new Date(starts[index]) });
  const input = {
    weeks,
    people,
    viewerId: 'manager',
    scope: { team: { _id: 'a' } },
    managerIds,
    minimum: 2,
  };

  test('has four local-date bins and checks identical people and sources per comparison', () => {
    const history = buildPilotWorkloadHistory({
      ...input,
      events: [
        at(0, meeting('one', 'a', 60)),
        at(0, meeting('two', 'b', 60)),
        at(1, meeting('one', 'a', 60)),
        at(1, meeting('three', 'c', 60)),
        at(2, meeting('one', 'a', 120)),
        at(2, meeting('three', 'c', 120)),
        at(3, { ...meeting('one', 'a', 180), source: 'microsoft-teams' }),
        at(3, meeting('three', 'c', 180)),
        at(3, meeting('manager', 'd', 480)),
        at(3, meeting('outside', 'e', 1440)),
        at(4, meeting('one', 'outside-range', 1440)),
      ],
    });
    expect(history.weeks.map((week) => week.comparisons.team.meetingHours)).toEqual([
      'no_baseline',
      'different_coverage',
      'comparable',
      'different_coverage',
    ]);
    expect(history.weeks.map((week) => week.groups.team.meetingHours)).toEqual([1, 1, 2, 3]);
    expect(history.teamIncludingMe.meetingHours).toBe(4.7);
    expect(history.personal.meetingHours).toBe(8);
    expect(JSON.stringify(history)).not.toMatch(/outside|cohort|counts|actor|three/);
  });

  test('excludes overlong records before measuring privacy or comparing usable weeks', () => {
    let discardedRows = 0;
    const history = buildPilotWorkloadHistory({
      ...input,
      onDiscardedLongEntry: () => {
        discardedRows += 1;
      },
      events: [
        at(0, meeting('one', 'a', 60)),
        at(0, meeting('manager', 'b', 180)),
        at(1, meeting('one', 'c', 60)),
        at(1, meeting('two', 'd', 490)),
        at(2, meeting('one', 'e', 60)),
        at(2, meeting('two', 'f', 60)),
        at(3, meeting('one', 'g', 60)),
        at(3, meeting('two', 'h', 60)),
        at(3, meeting('two', 'h', 1440)),
      ],
    });
    expect(discardedRows).toBe(2);
    expect(history.weeks[0].groups).toEqual({
      team: { meetingHours: null, messages: null },
      teamIncludingMe: { meetingHours: null, messages: null },
      personal: { meetingHours: 3, messages: null },
    });
    expect(history.weeks[1].groups.team.meetingHours).toBeNull();
    expect(history.weeks[1].groups.teamIncludingMe.meetingHours).toBeNull();
    expect(history.weeks.map((week) => week.comparisons.team.meetingHours)).toEqual([
      'unavailable',
      'unavailable',
      'no_baseline',
      'comparable',
    ]);
    expect(history.weeks.map((week) => week.groups.team.meetingHours)).toEqual([null, null, 1, 1]);
    expect(JSON.stringify(history)).not.toMatch(/discard|review|1440|490/);
  });

  test('drops partial oldest bins at the query cap, retaining full newer bins', () => {
    const history = buildPilotWorkloadHistory({
      ...input,
      events: [at(0, meeting('manager', 'a', 60)), at(2, meeting('manager', 'b', 120))],
      incompleteFrom: new Date(starts[1]),
    });
    expect(history.weeks.map((week) => week.incomplete || false)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(history.weeks.map((week) => week.groups.personal.meetingHours)).toEqual([
      null,
      null,
      2,
      null,
    ]);
  });
});
