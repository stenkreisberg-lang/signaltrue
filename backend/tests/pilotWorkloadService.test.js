import { describe, expect, test } from '@jest/globals';
import {
  buildExecutiveWorkload,
  buildManagerWorkload,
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
