import Organization from '../models/organizationModel.js';
import Team from '../models/team.js';
import User from '../models/user.js';
import WorkEvent from '../models/workEvent.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';

const CALENDAR = ['microsoft-outlook', 'microsoft-teams', 'google-calendar'];
const MESSAGING = ['microsoft-teams', 'slack', 'google-chat'];
const asId = (id) => String(id || '');
const round = (n) => Math.round(n * 10) / 10;
const MAX_EVENTS = 60_000;

export async function pilotWorkloadConfig(orgId) {
  const org = await Organization.findOne({
    _id: orgId,
    lifecycleStatus: { $ne: 'retired' },
    'settings.pilotWorkload.enabled': true,
  })
    .select('settings.pilotWorkload settings.minTeamSize settings.timezone')
    .lean();
  if (!org) return null;
  return {
    executiveUserId: asId(org.settings?.pilotWorkload?.executiveUserId),
    minimum: Math.max(2, Number(org.settings?.minTeamSize) || 2),
    timezone: org.settings?.timezone || 'UTC',
  };
}

export async function workloadRoster(orgId) {
  const [people, teams] = await Promise.all([
    User.find({ orgId, accountStatus: { $in: ['active', 'pending'] } })
      .select('_id teamId')
      .lean(),
    Team.find({
      orgId,
      isActive: { $ne: false },
      'structure.source': 'hr',
      'structure.verifiedAt': { $exists: true, $ne: null },
      'structure.managerUserId': { $exists: true, $ne: null },
    })
      .select('structure.managerUserId')
      .lean(),
  ]);
  const ids = new Set(people.map((p) => asId(p._id)));
  return {
    people,
    managerIds: new Set(
      teams.map((t) => asId(t.structure.managerUserId)).filter((id) => ids.has(id))
    ),
  };
}

// One row per person internally. Only measurements, never identifiers or counts of
// contributors, are serialized. A missing source is not equivalent to zero activity.
export function recordActorWorkload(events) {
  const people = new Map();
  for (const event of events) {
    const id = asId(event.actorUserId);
    if (!id) continue;
    if (!people.has(id)) people.set(id, { meetings: new Map(), messages: new Set() });
    const data = people.get(id);
    const m = event.metadata || {};
    const external = asId(event.externalId);
    if (event.eventType === 'meeting' && CALENDAR.includes(event.source)) {
      if (
        m.isCancelled ||
        m.isAllDay ||
        m.isFreeCalendarEvent ||
        m.isFocusBlock ||
        m.attendeeResponseStatus === 'declined'
      )
        continue;
      const minutes =
        Number(m.durationMinutes) > 0
          ? Number(m.durationMinutes)
          : m.startTime && m.endTime
            ? (new Date(m.endTime) - new Date(m.startTime)) / 60_000
            : 0;
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      const key =
        m.meetingInstanceIdHash ||
        m.meetingIdHash ||
        external.replace(/-[a-f0-9]{24}$/i, '') ||
        asId(event._id);
      data.meetings.set(key, Math.max(data.meetings.get(key) || 0, minutes));
    } else if (event.eventType === 'message' && MESSAGING.includes(event.source)) {
      data.messages.add(event.source + ':' + (external || asId(event._id)));
    }
  }
  return people;
}

const measure = {
  meetingHours: (p) =>
    p?.meetings.size ? [...p.meetings.values()].reduce((a, b) => a + b, 0) / 60 : null,
  messages: (p) => p?.messages.size || null,
};
const summarize = (actorData, ids, minimum, guardIds = ids) =>
  Object.fromEntries(
    Object.entries(measure).map(([key, read]) => {
      const values = ids.map((id) => read(actorData.get(id))).filter(Number.isFinite);
      const guard = guardIds.map((id) => read(actorData.get(id))).filter(Number.isFinite);
      return [
        key,
        values.length >= minimum && guard.length >= minimum
          ? round(values.reduce((a, b) => a + b, 0) / values.length)
          : null,
      ];
    })
  );

export function buildManagerWorkload({ actorData, people, managerIds, teamId, viewerId, minimum }) {
  const own = asId(viewerId);
  const team = people
    .filter((p) => asId(p.teamId) === asId(teamId))
    .map((p) => asId(p._id))
    .filter((id) => id !== own && !managerIds.has(id));
  // The viewer never counts toward the privacy floor for their colleagues.
  return {
    team: summarize(actorData, team, minimum),
    teamIncludingMe: summarize(actorData, [...team, own], minimum, team),
    personal: summarize(actorData, [own], 1),
  };
}

export function buildExecutiveWorkload({ actorData, people, managerIds, minimum }) {
  const all = [...new Set(people.map((p) => asId(p._id)))];
  const managers = all.filter((id) => managerIds.has(id));
  const others = all.filter((id) => !managerIds.has(id));
  return {
    company: summarize(actorData, all, minimum, others),
    managers: summarize(actorData, managers, minimum, others),
  };
}

export async function loadPilotWorkload({ orgId, config, scope, viewerId, now = new Date() }) {
  const { periodStart, periodEnd } = completedReportingWeek(now, config.timezone);
  const { people, managerIds } = await workloadRoster(orgId);
  const own = asId(viewerId);
  // Only current, mapped people are eligible. Department queries never fetch other
  // departments' events even though the roster identifies managers to exclude.
  const relevant = scope
    ? people.filter(
        (p) =>
          asId(p._id) === own ||
          (asId(p.teamId) === asId(scope.team._id) && !managerIds.has(asId(p._id)))
      )
    : people;
  const events = await WorkEvent.find({
    orgId,
    actorUserId: { $in: relevant.map((p) => p._id) },
    timestamp: { $gte: periodStart, $lt: periodEnd },
    $or: [
      { eventType: 'meeting', source: { $in: CALENDAR } },
      { eventType: 'message', source: { $in: MESSAGING } },
    ],
  })
    .select(
      [
        'actorUserId',
        'source',
        'eventType',
        'externalId',
        'metadata.durationMinutes',
        'metadata.startTime',
        'metadata.endTime',
        'metadata.meetingInstanceIdHash',
        'metadata.meetingIdHash',
        'metadata.isCancelled',
        'metadata.isAllDay',
        'metadata.isFreeCalendarEvent',
        'metadata.isFocusBlock',
        'metadata.attendeeResponseStatus',
      ].join(' ')
    )
    .limit(MAX_EVENTS + 1)
    .maxTimeMS(8000)
    .lean();
  if (events.length > MAX_EVENTS) throw new Error('Pilot workload event limit exceeded');
  const input = {
    actorData: recordActorWorkload(events),
    people,
    managerIds,
    minimum: config.minimum,
  };
  return {
    periodStart,
    periodEnd,
    timezone: config.timezone,
    ...(scope
      ? buildManagerWorkload({ ...input, teamId: scope.team._id, viewerId })
      : buildExecutiveWorkload(input)),
  };
}
