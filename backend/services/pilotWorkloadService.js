import { reportingMinimum } from '../utils/reportingMinimum.js';
import { calendar } from './v5/metrics.js';
import { concentrated } from './v5/policy.js';
import {workloadRoster} from './workloadRoster.js';
export {workloadRoster};
import {activitySummary} from './workPatternBrief28.js';
import {readMailSeries} from './outlookMailEvidence.js';
import Organization from '../models/organizationModel.js';
import WorkEvent from '../models/workEvent.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';

const CALENDAR = ['microsoft-outlook', 'microsoft-teams', 'google-calendar'];
const MESSAGING = ['microsoft-teams', 'slack', 'google-chat'];
const asId = (id) => String(id || '');
const round = (n) => Math.round(n * 10) / 10;
const MAX_EVENTS = 60_000;
const LONG_CALENDAR_ENTRY_MINUTES = 480;

export async function pilotWorkloadConfig(orgId) {
  const org = await Organization.findOne({
    _id: orgId,
    lifecycleStatus: { $ne: 'retired' },
    'settings.pilotWorkload.enabled': true,
  })
    .select('settings.pilotWorkload settings.minTeamSize settings.timezone settings.workdayStart settings.workdayEnd')
    .lean();
  if (!org) return null;
  return {
    executiveUserId: asId(org.settings?.pilotWorkload?.executiveUserId),
    minimum: reportingMinimum(org.settings?.minTeamSize),
    workdayStart: org.settings?.workdayStart || '09:00',
    workdayEnd: org.settings?.workdayEnd || '17:00',
    timezone: org.settings?.timezone || 'UTC',
  };
}

// One row per person internally. Only measurements, never identifiers or counts of
// contributors, are serialized. A missing source is not equivalent to zero activity.
export function recordActorWorkload(events, onDiscardedLongEntry, week) {
  const people = new Map();
  for (const event of events) {
    const id = asId(event.actorUserId);
    if (!id) continue;
    if (!people.has(id)) {
      people.set(id, {
        meetings: new Map(),
        rows: [],
        messages: new Set(),
        meetingSources: new Set(),
        messagingSources: new Set(),
      });
    }
    const data = people.get(id);
    const m = event.metadata || {};
    const external = asId(event.externalId);
    if (event.eventType === 'meeting' && CALENDAR.includes(event.source)) {
      if (
        (Number.isFinite(m.attendeeCount)&&m.attendeeCount<2) ||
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
      if (minutes > LONG_CALENDAR_ENTRY_MINUTES) {
        onDiscardedLongEntry?.();
        continue;
      }
      const key =
        m.meetingInstanceIdHash ||
        m.meetingIdHash ||
        external.replace(/-[a-f0-9]{24}$/i, '') ||
        asId(event._id);
      data.rows.push(event);
      data.meetings.set(key, Math.max(data.meetings.get(key) || 0, minutes));
      data.meetingSources.add(event.source);
    } else if (event.eventType === 'message' && MESSAGING.includes(event.source)) {
      if(m.isBot||m.automated||m.isDeleted)continue;
      data.messages.add(event.source + ':' + (external || asId(event._id)));
      data.messagingSources.add(event.source);
    }
  }
  if(week)for(const data of people.values()){
    const n=calendar(data.rows,week,{timezone:'UTC'}).scheduled;
    data.meetings=n?new Map([['occupied',n]]):new Map();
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
        values.length >= minimum && guard.length >= minimum &&
          (values.length < 5 || !concentrated(values))
          ? round(values.reduce((a, b) => a + b, 0) / values.length)
          : null,
      ];
    })
  );

function managerGroups({ people, managerIds, teamId, viewerId, minimum }) {
  minimum = reportingMinimum(minimum);
  const own = asId(viewerId);
  const team = [...new Set(people
    .filter((p) => asId(p.teamId) === asId(teamId))
    .map((p) => asId(p._id))
    .filter((id) => id && id !== own && !managerIds.has(id)))];
  // The viewer never counts toward the privacy floor for their colleagues.
  return {
    team: { ids: team, minimum },
    teamIncludingMe: { ids: [...team, own], minimum, guardIds: team },
    personal: { ids: [own], minimum: 1 },
  };
}

function executiveGroups({ people, managerIds, minimum }) {
  minimum = reportingMinimum(minimum);
  const all = [...new Set(people.map((p) => asId(p._id)))];
  const managers = all.filter((id) => managerIds.has(id));
  const others = all.filter((id) => !managerIds.has(id));
  return {
    company: { ids: all, minimum, guardIds: others },
    managers: { ids: managers, minimum, guardIds: others },
  };
}

const scopedValues = (actorData, groups) =>
  Object.fromEntries(
    Object.entries(groups).map(([key, { ids, minimum, guardIds }]) => [
      key,
      summarize(actorData, ids, minimum, guardIds),
    ])
  );

export function buildManagerWorkload({ actorData, ...scope }) {
  return scopedValues(actorData, managerGroups(scope));
}

export function buildExecutiveWorkload({ actorData, ...scope }) {
  return scopedValues(actorData, executiveGroups(scope));
}

const metricKeys = Object.keys(measure);
const sameScope = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function buildPilotWorkloadHistory({
  weeks,
  events,
  scope,
  people,
  managerIds,
  viewerId,
  minimum,
  incompleteFrom,
  onDiscardedLongEntry,
}) {
  const groupInput = { people, managerIds, viewerId, minimum };
  const groups = scope
    ? managerGroups({ ...groupInput, teamId: scope.team._id })
    : executiveGroups(groupInput);
  const rows = weeks.map(({ start, end }) => {
    // At the query limit, retain only the complete newest bins. An incomplete
    // bin is never treated as low meeting or message activity.
    const unavailable = incompleteFrom != null && +start <= +incompleteFrom;
    const actors = recordActorWorkload(
      unavailable
        ? []
        : events.filter((event) => +event.timestamp >= +start && +event.timestamp < +end),
      onDiscardedLongEntry, {start,end}
    );
    const values = scopedValues(actors, groups);
    const evidence = Object.fromEntries(
      Object.entries(groups).map(([group, { ids }]) => [
        group,
        Object.fromEntries(
          metricKeys.map((metric) => [
            metric,
            {
              // Internal only. Compare exact represented accounts and each account's
              // contributing sources, not just totals or global source names.
              cohort:
                values[group][metric] == null
                  ? null
                  : ids
                      .filter((id) => Number.isFinite(measure[metric](actors.get(id))))
                      .sort()
                      .map((id) => [
                        id,
                        [
                          ...(metric === 'meetingHours'
                            ? actors.get(id).meetingSources
                            : actors.get(id).messagingSources),
                        ].sort(),
                      ]),
            },
          ])
        ),
      ])
    );
    return { start, end, values, evidence, unavailable };
  });
  const marked = rows.map((row, i) => {
    const comparisons = Object.fromEntries(
      Object.keys(groups).map((group) => [
        group,
        Object.fromEntries(
          metricKeys.map((metric) => {
            const current = row.evidence[group][metric];
            const previous = i ? rows[i - 1].evidence[group][metric] : null;
            return [
              metric,
              current.cohort == null
                ? 'unavailable'
                : previous?.cohort && sameScope(current.cohort, previous.cohort)
                  ? 'comparable'
                  : previous?.cohort
                    ? 'different_coverage'
                    : 'no_baseline',
            ];
          })
        ),
      ])
    );
    // No internal cohort or contributor counts leave the service.
    return {
      start: row.start,
      end: row.end,
      groups: row.values,
      comparisons,
      ...(row.unavailable ? { incomplete: true } : {}),
    };
  });

  return { weeks: marked, ...marked.at(-1)?.groups };
}

export async function loadPilotWorkload({ orgId, config, scope, viewerId, now = new Date() }) {
  const { periodStart, periodEnd } = completedReportingWeek(now, config.timezone);
  const weeks = rollingReportingWeeks(periodEnd, config.timezone, 4);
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
    ...(scope?{$and:[{$or:[{teamId:scope.team._id},{actorUserId:viewerId}]}]}:{}),
    timestamp: { $gte: weeks[0].start, $lt: periodEnd },
    $or: [
      { eventType: 'meeting', source: { $in: CALENDAR } },
      { eventType: 'message', source: { $in: MESSAGING } },
    ],
  })
    .select(
      [
        'actorUserId',
        'teamId',
        'metadata.eventSource',
        'metadata.isRecurring','metadata.attendeeCount','metadata.isBot','metadata.automated','metadata.isDeleted',
        'timestamp',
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
    .sort({ timestamp: -1 })
    .limit(MAX_EVENTS + 1)
    .maxTimeMS(8000)
    .lean();
  let discardedLongEntries = 0;
  const history = buildPilotWorkloadHistory({
    weeks,
    events: events.slice(0, MAX_EVENTS),
    scope,
    people,
    managerIds,
    viewerId,
    minimum: config.minimum,
    incompleteFrom: events[MAX_EVENTS]?.timestamp,
    onDiscardedLongEntry: () => {
      discardedLongEntries += 1;
    },
  });
  if (discardedLongEntries > 0) {
    // Operations-only summary; no event, person, team or tenant detail is logged.
    console.info('[pilot-workload] Excluded calendar rows longer than one workday', {
      discardedRows: discardedLongEntries,
    });
  }
  const memberIds=relevant.filter(p=>!scope||asId(p._id)!==own).map(p=>p._id);
  const mail=await readMailSeries(orgId,{weeks,teamId:scope?.team?._id,excludeManagers:!!scope,memberIds});
  const activity=events.length <= MAX_EVENTS ? activitySummary(weeks,events,memberIds,config,config.minimum):null;
  for(const row of [history,...history.weeks.flatMap(w=>[w.groups,w.comparisons])]){
    delete row.personal;
    delete row.teamIncludingMe;
    delete row.managers;
  }
  return { periodStart, periodEnd, timezone: config.timezone, ...history,...(activity?{activity}:{}),...(mail.length?{mail}:{}) };
}
