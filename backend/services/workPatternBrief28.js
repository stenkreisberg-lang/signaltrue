import { reportingMinimum } from '../utils/reportingMinimum.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { occupied, fingerprint } from './v5/metrics.js';
import { availability, availabilityContext } from './weeklyAvailability.js';
import { comparisonRows, followUp } from './weeklyComparison.js';
import Team from '../models/team.js';
import { privateCell } from './v5/policy.js';
import { readMailSeries } from './outlookMailEvidence.js';
import { createHash } from 'node:crypto';
import { describeWorkPatternDecision, clientWorkPatternGroup } from './workPatternDecision.js';
import mongoose from 'mongoose';
import Organization from '../models/organizationModel.js';
import WorkEvent from '../models/workEvent.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import SavedBrief from '../models/workPatternBrief28.js';
import { workloadRoster } from './workloadRoster.js';
import {
  computeMeetingMetrics,
  isOutsideWorkingHours,
  snapshotCommunication,
} from './integrationMetricsService.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';

import {
  CAL,
  CHAT,
  filterCalendarEvents,
  isMeeting,
  MAX_CALENDAR_ENTRY_MINUTES,
} from './calendarEvidence.js';
export { MAX_CALENDAR_ENTRY_MINUTES };
const SOURCE_NAMES = {
  'microsoft-outlook': 'Outlook',
  'google-calendar': 'Google Calendar',
  'microsoft-teams': 'Teams',
  slack: 'Slack',
  'google-chat': 'Google Chat',
};
const ROW_CAP = 100000;
const CALENDAR_REVISION = 2;
const id = (v) => String(v || '');
const round = (n) => Math.round(n * 10) / 10;
const mean = (numbers) => round(numbers.reduce((sum, n) => sum + n, 0) / numbers.length);
const sourceLabels = (events) => [...new Set(events.map((e) => SOURCE_NAMES[e.source]))].sort();
const contributorIds = (events) => [...new Set(events.map((e) => id(e.actorUserId)))].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const ACTION_TEXT = {
  meeting_hours: [
    'Vaadake tiimijuhiga üle kasvanud koosolekuaeg. Valige üks korduv koosolek, mida lühendada, ja vaadake tulemus nädala pärast üle.',
    'Review the rise in meeting time with the team lead. Pick one recurring meeting to shorten and check again in a week.',
  ],
  focus_time: [
    'Kontrollige tiimiga, kuhu pikemad koosolekute vahed kadusid. Proovige üht ühist koosolekuvaba ajavahemikku ja vaadake tulemus nädala pärast üle.',
    'Ask the team where longer gaps went. Try one shared meeting-free block and check again in a week.',
  ],
  after_hours: [
    'Uurige, mis tõstis tööväliste sõnumite osakaalu. Leppige kokku, millal vastust oodatakse, ja vaadake tulemus nädala pärast üle.',
    'Ask what drove the increase in after-hours messages. Agree when replies are expected and check again in a week.',
  ],
  stable: [
    'Võrreldavates näitajates ei ole muutust, mis vajaks sekkumist. Vaadake näitajad üle järgmises aruandes.',
    'Comparable measures do not show a change that calls for action. Check again in the next report.',
  ],
  verify_coverage: [
    'Enne otsust kontrollige, et võrreldavate nädalate allikad ja andmekatvus oleksid samad.',
    'Before deciding, check that the weeks use the same sources and cover the same people.',
  ],
};

export async function rollingBriefOrg(orgId) {
  return Organization.findOne({
    _id: orgId,
    lifecycleStatus: { $ne: 'retired' },
    'settings.rollingWorkPatternBriefEnabled': true,
  })
    .select(
      [
        'name',
        'settings.rollingWorkPatternBriefEnabled',
        'domain',
        'integrations.microsoft.tenantId',
        'integrations.microsoft.applicationConsentTenantId',
        'integrations.microsoft.applicationConsentStatus',
        'integrations.microsoft.applicationConsentVerifiedAt',
        'settings.timezone',
        'settings.reportLanguage',
        'settings.minTeamSize',
        'settings.workdayStart',
        'settings.workdayEnd',
      ].join(' ')
    )
    .lean();
}

// Both consumers drain the same calculation. Only a complete result may be
// published. The request path yields so that the server can service other I/O.
export function buildRollingWorkPatternSeries(input) {
  const calculation = rollingSeries(input);
  let step = calculation.next();
  while (!step.done) step = calculation.next();
  return step.value;
}

export async function buildRollingWorkPatternSeriesAsync(input) {
  const calculation = rollingSeries(input);
  let step = calculation.next();
  while (!step.done) {
    await nextTurn();
    step = calculation.next();
  }
  return step.value;
}

function* rollingSeries({
  weeks,
  events,
  memberIds,
  population,
  schedule,
  minimum,
  calendarContext,
  captureBasis = false,
}) {
  minimum = reportingMinimum(minimum);
  const eligible = events.filter((event) => memberIds.has(id(event.actorUserId)));
  const weekday = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone || 'UTC',
    weekday: 'short',
  });
  const isWeekend = (event) => ['Sat', 'Sun'].includes(weekday.format(event.timestamp));
  const privatePart = (events) => privateCell(events, minimum);
  const safePartition = (all, part) => {
    const subset = new Set(part);
    return !privatePart(part) && !privatePart(all.filter((e) => !subset.has(e)));
  };
  const dedup = new Set();
  const samples = [];
  for (const { start, end } of weeks) {
    const rows = eligible.filter(
      (e) =>
        +e.timestamp < +end &&
        (+e.timestamp >= +start ||
          (e.metadata?.isOutOfOffice && +new Date(e.metadata.endTime) > +start))
    );
    const { meetings, exclusion } = filterCalendarEvents(rows.filter(isMeeting));
    const messages = rows.filter((e) => {
      if (e.eventType !== 'message' || !CHAT.includes(e.source)) return false;
      if (e.metadata?.isBot || e.metadata?.isDeleted || e.metadata?.automated) return false;
      if (!e.externalId) return true;
      const key = e.source + ':' + e.externalId;
      if (dedup.has(key)) return false;
      dedup.add(key);
      return true;
    });
    // The existing schedule classifier uses minute precision. Key by absolute
    // UTC minute so repeated local hours on a DST boundary remain distinct.
    // The cache belongs to one scope and week and holds no identifiers.
    const outside = [];
    const lateByMinute = new Map();
    for (const [index, event] of messages.entries()) {
      if (index && index % 512 === 0) yield;
      const minute = Math.floor(+new Date(event.timestamp) / 60000);
      if (!lateByMinute.has(minute)) {
        lateByMinute.set(minute, isOutsideWorkingHours(event.timestamp, schedule));
      }
      if (lateByMinute.get(minute)) outside.push(event);
    }
    const teams = messages.filter((e) => e.source === 'microsoft-teams');
    const chat = teams.filter((e) => e.metadata?.eventSource === 'teams-chat');
    const channel = teams.filter((e) => e.metadata?.eventSource === 'teams');
    const teamsBreakdown =
      chat.length + channel.length === teams.length &&
      !privatePart(chat) &&
      !privatePart(channel) &&
      teams.length > 0
        ? { chat: chat.length || null, channel: channel.length || null }
        : null;
    const teamsLate = outside.filter((e) => e.source === 'microsoft-teams');
    const senders = contributorIds(teams);
    const teamsObserved = senders.length >= minimum && !privatePart(teams);
    const teamsLateSafe = teamsObserved && safePartition(teams, teamsLate);
    const calendarPeople = contributorIds(meetings);
    const messagingPeople = contributorIds(messages);
    const calendarObserved = calendarPeople.length >= minimum && !privatePart(meetings);
    const messagingObserved = messagingPeople.length >= minimum && !privatePart(messages);
    // The existing measurement helper only applies a lower bound. Passing the
    // bin's start keeps the bound outside these pre-filtered local dates.
    const free = availability({
      meetings,
      rows,
      week: { start, end },
      schedule,
      memberIds,
      minimum,
      context: calendarContext?.get(+start),
    });
    const canShowFree = calendarObserved || (meetings.length === 0 && free.full);
    const calendar = calendarObserved
      ? {
          ...computeMeetingMetrics(meetings, start, schedule, { includeGuardCounts: true }),
          ...occupied(meetings, { start, end }, schedule),
        }
      : null;
    const sample = (value, actors, evidence, flagged = false) => ({
      value: Number.isFinite(value) ? round(value) : null,
      actors,
      sources: sourceLabels(evidence),
      membership: [
        ...new Set(
          evidence.map(
            (e) =>
              id(e.actorUserId) +
              ':' +
              id(e.teamId) +
              ':' +
              e.source +
              ':' +
              (e.metadata?.eventSource || '')
          )
        ),
      ].sort(),
      flagged,
    });
    // Both sides must independently have enough contributors. Don't let a
    // total and a published single-sided breakdown expose a small component.
    const recurringActors = contributorIds(
      meetings.filter((e) => e.metadata?.isRecurring === true)
    );
    const otherActors = contributorIds(meetings.filter((e) => e.metadata?.isRecurring !== true));
    const showBreakdown =
      calendar &&
      recurringActors.length >= minimum &&
      otherActors.length >= minimum &&
      safePartition(
        meetings,
        meetings.filter((e) => e.metadata?.isRecurring)
      );
    samples.push({
      start,
      end,
      meeting_hours: sample(
        calendar ? calendar.meetingParticipantHours7d / calendarPeople.length : null,
        calendarPeople,
        meetings
      ),
      focus_time: {
        ...sample(canShowFree ? free.value : null, free.actors, meetings),
        basis: free.basis,
        full: free.full,
        distribution: canShowFree ? free.distribution : null,
        ...(free.full ? { sources: ['Outlook'], membership: free.actors } : {}),
      },
      after_hours: sample(
        messagingObserved && safePartition(messages, outside)
          ? (100 * outside.length) / messages.length
          : null,
        messagingPeople,
        messages
      ),
      teams,
      teamsLate,
      teamsBreakdown,
      teams_sent: sample(teamsObserved ? teams.length : null, senders, teams),
      teams_after_hours: sample(teamsLateSafe ? teamsLate.length : null, senders, teams),
      back_to_back: sample(
        calendar &&
          (!calendar.backToBackMeetingBlocks || calendar.transitionContributors >= minimum)
          ? calendar.backToBackMeetingBlocks
          : null,
        calendarPeople,
        meetings
      ),
      recurring_hours: sample(
        showBreakdown ? calendar.recurringMeetingHours / calendarPeople.length : null,
        calendarPeople,
        meetings
      ),
      meetingBreakdown: showBreakdown
        ? {
            recurring: round(calendar.recurringMeetingHours / calendarPeople.length),
            other: round(
              (calendar.meetingParticipantHours7d - calendar.recurringMeetingHours) /
                calendarPeople.length
            ),
          }
        : null,
      exclusion,
    });
    yield;
  }

  const last = samples.at(-1);
  const before = samples.at(-2);
  const metrics = [
    'meeting_hours',
    'focus_time',
    'after_hours',
    'teams_sent',
    'teams_after_hours',
    'back_to_back',
    'recurring_hours',
  ].map((name) => {
    const current = last[name];
    const previous = before[name];
    const comparable = (point) =>
      point.value != null &&
      !point.flagged &&
      point.basis === current.basis &&
      same(point.actors, current.actors) &&
      same(point.membership, current.membership) &&
      same(point.sources, current.sources);
    const history = samples.slice(-5, -1).filter((row) => comparable(row[name]));
    const eight = samples.slice(-8).map((row) => row[name]);
    const basisKey = (p) => fingerprint([name, p.actors, p.membership, p.sources, p.basis]);
    return {
      key: name,
      ...(captureBasis
        ? { basisKey: basisKey(current), previousBasisKey: basisKey(previous) }
        : {}),
      ...(eight.length === 8 && eight.every(comparable)
        ? {
            comparison28: {
              previous: mean(eight.slice(0, 4).map((p) => p.value)),
              current: mean(eight.slice(4).map((p) => p.value)),
            },
          }
        : {}),
      ...(name === 'focus_time' && current.value != null
        ? {
            availability: {
              full: current.full,
              current: current.distribution,
              previous: comparable(previous) ? previous.distribution : null,
            },
          }
        : {}),
      unit:
        name === 'after_hours'
          ? '%'
          : ['teams_sent', 'teams_after_hours', 'back_to_back'].includes(name)
            ? 'count'
            : 'h',
      current: current.value,
      previous:
        current.value != null && !current.flagged && comparable(previous) ? previous.value : null,
      baseline:
        current.value != null && history.length === 4
          ? mean(history.map((row) => row[name].value))
          : null,
      contributors: current.value == null ? null : current.actors.length,
      population,
      ...(name === 'teams_sent' && last.teamsBreakdown && current.value != null
        ? { teamsBreakdown: last.teamsBreakdown }
        : {}),
      ...(name === 'meeting_hours' && last.meetingBreakdown
        ? { meetingBreakdown: last.meetingBreakdown }
        : {}),
      sources: current.value == null ? [] : current.sources,
      status: current.flagged
        ? 'review'
        : current.value == null
          ? 'unavailable'
          : comparable(previous)
            ? 'comparable'
            : 'different_coverage',
      points: samples.slice(-4).map((row, i, shown) => ({
        start: row.start,
        end: row.end,
        value: row[name].value,
        flagged: row[name].flagged,
        continuous:
          i > 0 &&
          row[name].value != null &&
          shown[i - 1][name].value != null &&
          !row[name].flagged &&
          !shown[i - 1][name].flagged &&
          row[name].basis === shown[i - 1][name].basis &&
          same(row[name].actors, shown[i - 1][name].actors) &&
          same(row[name].membership, shown[i - 1][name].membership) &&
          same(row[name].sources, shown[i - 1][name].sources),
      })),
    };
  });
  // A single weekend can identify an individual. Only publish one pooled
  // count for the displayed weeks, never a set of subtractable weekly cells.
  const window = samples.slice(-4);
  const allTeams = window.flatMap((r) => r.teams);
  const weekend = allTeams.filter(isWeekend);
  const weekendCount =
    window.length === 4 &&
    window.every((r) => r.teams_sent.value != null) &&
    safePartition(allTeams, weekend) &&
    safePartition(
      window.flatMap((r) => r.teamsLate),
      weekend
    )
      ? weekend.length
      : null;
  const changes = metrics
    .slice(0, 3)
    .filter((metric) => metric.status === 'comparable')
    .map((metric) => ({
      ...metric,
      delta: metric.current - metric.previous,
    }));
  const issue = changes.find((metric) => metric.key === 'meeting_hours' && metric.delta >= 1)
    ? 'meeting_hours'
    : changes.find((metric) => metric.key === 'focus_time' && metric.delta <= -0.5)
      ? 'focus_time'
      : changes.find((metric) => metric.key === 'after_hours' && metric.delta >= 2)
        ? 'after_hours'
        : changes.length
          ? 'stable'
          : 'verify_coverage';
  return {
    metrics,
    teamsWeekend28: weekendCount,
    nextStep: issue,
    calendarReview: null,
    calendarQuality: { status: 'filtered' },
    internalCalendarExclusions: samples
      .filter((row) => row.exclusion)
      .map(({ start, end, exclusion }) => ({ start, end, ...exclusion })),
  };
}

async function readEvents(orgId, weeks, memberIds, teamId) {
  const cursor = WorkEvent.find({
    orgId,
    ...(teamId ? { teamId } : {}),
    actorUserId: { $in: memberIds },
    timestamp: { $lt: weeks.at(-1).end },
    $and: [
      {
        $or: [
          { timestamp: { $gte: weeks[0].start } },
          { 'metadata.isOutOfOffice': true, 'metadata.endTime': { $gt: weeks[0].start } },
        ],
      },
      {
        $or: [
          { eventType: 'meeting', source: { $in: CAL } },
          { eventType: 'message', source: { $in: CHAT } },
        ],
      },
    ],
  })
    .select(
      [
        'actorUserId',
        'teamId',
        'source',
        'eventType',
        'timestamp',
        'externalId',
        'metadata.eventSource',
        'metadata.isDeleted',
        'metadata.isBot',
        'metadata.automated',
        'metadata.startTime',
        'metadata.endTime',
        'metadata.durationMinutes',
        'metadata.meetingIdHash',
        'metadata.meetingInstanceIdHash',
        'metadata.isCancelled',
        'metadata.isAllDay',
        'metadata.isOutOfOffice',
        'metadata.isFreeCalendarEvent',
        'metadata.isFocusBlock',
        'metadata.isRecurring',
        'metadata.attendeeResponseStatus',
        'metadata.attendeeCount',
      ].join(' ')
    )
    .limit(ROW_CAP + 1)
    .maxTimeMS(15000)
    .lean()
    .cursor({ batchSize: 500 });
  // Do not retain the BSON buffers of every batch for an eight-week report.
  // Keep the original primary key tie-break and exact provider IDs for dedup.
  const events = [];
  const labels = new Map();
  const intern = (value) => {
    const key = id(value);
    if (!labels.has(key)) labels.set(key, key);
    return labels.get(key);
  };
  for await (const event of cursor) {
    if (events.length >= ROW_CAP)
      throw new Error('Rolling work-pattern report source limit exceeded');
    events.push({
      _id: id(event._id),
      actorUserId: intern(event.actorUserId),
      teamId: intern(event.teamId),
      eventType: intern(event.eventType),
      source: intern(event.source),
      timestamp: event.timestamp,
      externalId: event.externalId,
      metadata: event.metadata,
    });
  }
  // Atlas Flex cannot spill a blocking sort over the raw work events to disk.
  // Read only projected rows, reject oversized windows, then order the bounded
  // result exactly as before. Never compute a brief from a truncated sample.
  events.sort((a, b) => +a.timestamp - +b.timestamp || id(a._id).localeCompare(id(b._id)));
  return events;
}

// This summary is also used in authorised manager and executive views. Do not
// serialize identities, coverage signatures, or calendar diagnostics.
export function activitySummary(weeks, events, memberIds, schedule, minimum) {
  minimum = reportingMinimum(minimum);
  const members = new Set(memberIds.map(id).filter(Boolean));
  if (members.size < minimum || weeks.length < 4) return null;
  const series = buildRollingWorkPatternSeries({
    weeks,
    events,
    memberIds: members,
    population: members.size,
    schedule,
    minimum,
  });
  const metrics = series.metrics.filter((m) =>
    ['teams_sent', 'teams_after_hours', 'recurring_hours', 'back_to_back'].includes(m.key)
  );
  if (!metrics.some((m) => m.current != null)) return null;
  return {
    metrics: metrics.map(({ key, unit, current, previous, points }) => ({
      key,
      unit,
      current,
      previous,
      points,
    })),
    teamsWeekend28: series.teamsWeekend28,
  };
}

export async function readScopeActivity(orgId, { teamId, now = new Date(), minimum, weeks } = {}) {
  try {
    const org = await rollingBriefOrg(orgId);
    if (!org) return null;
    const schedule = {
      timezone: org.settings.timezone || 'UTC',
      workdayStart: org.settings.workdayStart || '09:00',
      workdayEnd: org.settings.workdayEnd || '17:00',
    };
    minimum = reportingMinimum(minimum, org.settings.minTeamSize);
    const { people, managerIds } = await workloadRoster(orgId, org);
    const ids = people
      .filter((p) => !teamId || (id(p.teamId) === id(teamId) && !managerIds.has(id(p._id))))
      .map((p) => p._id);
    if (ids.length < minimum) return null;
    weeks =
      weeks ||
      rollingReportingWeeks(
        completedReportingWeek(now, schedule.timezone).periodEnd,
        schedule.timezone,
        4
      );
    return activitySummary(
      weeks,
      await readEvents(orgId, weeks, ids, teamId),
      ids,
      schedule,
      minimum
    );
  } catch {
    console.warn('[WorkPatterns] Supplementary activity unavailable');
    return null;
  }
}

// Called only after the assignment check. Build from team-filtered evidence.
// Never pass an organisation snapshot into a manager email.
export async function buildAssignedWeeklyReport({
  orgId,
  teamId,
  managerUserId,
  now,
  locale,
  prior,
  priorStatus,
  departmentHeads,
}) {
  const org = await rollingBriefOrg(orgId);
  if (!org || !teamId || !managerUserId) return null;
  const minimum = reportingMinimum(org.settings.minTeamSize);
  const { people, managerIds } = await workloadRoster(orgId, org);
  const team = people.filter(
    (p) =>
      id(p._id) !== id(managerUserId) &&
      (departmentHeads
        ? managerIds.has(id(p._id)) && departmentHeads.has(id(p._id))
        : id(p.teamId) === id(teamId) && !managerIds.has(id(p._id)))
  );
  if (team.length < minimum) return null;
  const ids = team.map((p) => id(p._id));
  const timezone = org.settings.timezone || 'UTC';
  const schedule = {
    timezone,
    workdayStart: org.settings.workdayStart || '09:00',
    workdayEnd: org.settings.workdayEnd || '17:00',
  };
  const { periodEnd } = completedReportingWeek(now, timezone);
  const weeks = rollingReportingWeeks(periodEnd, timezone, 8);
  const [events, calendarContext, mail] = await Promise.all([
    readEvents(orgId, weeks, ids, departmentHeads ? undefined : teamId),
    availabilityContext(org, team, weeks, schedule),
    readMailSeries(orgId, {
      teamId: departmentHeads ? undefined : teamId,
      memberIds: ids,
      weeks,
      excludeManagers: !departmentHeads,
      captureBasis: true,
    }),
  ]);
  const { metrics, teamsWeekend28 } = await buildRollingWorkPatternSeriesAsync({
    weeks,
    events,
    memberIds: new Set(ids),
    calendarContext,
    population: ids.length,
    schedule,
    minimum,
    captureBasis: true,
  });
  metrics.push(...mail);
  if (!metrics.some((m) => Number.isFinite(m.current))) return null;
  const group = { key: 'team', protectedMinimum: minimum, metrics, teamsWeekend28 };
  const decision = clientWorkPatternGroup(group, locale).decision;
  if (decision.metricKey) group.plan = { key: decision.metricKey, action: decision.action };
  if (prior && +new Date(prior.periodEnd) === +weeks.at(-1).start)
    group.followUp = followUp({ payload: prior,actionStatus:priorStatus }, group, minimum, locale);
  return {
    timezone,
    locale,
    periodStart: weeks.at(-4).start,
    periodEnd,
    latestWeekStart: weeks.at(-1).start,
    groups: [group],
  };
}

// Called only for a confirmed dispatch of the immediately preceding issue.
// Recover only a fixed calendar instruction when the saved category agrees
// with the old renderer. Never copy free text, archived numbers or groups.
// The comparison uses two points from the *current* authorised report.
export function priorCalendarAction(prior, current, minimum, locale) {
  const priorGroup = prior?.payload?.groups?.find((g) => g.key === 'organisation');
  if (
    prior?.calendarRevision !== 2 ||
    prior.payload?.locale !== locale ||
    !priorGroup ||
    priorGroup.plan ||
    priorGroup.comparison ||
    priorGroup.calendarReview ||
    !Array.isArray(priorGroup.metrics) ||
    current.key !== 'organisation' ||
    !(current.protectedMinimum >= minimum) ||
    (priorGroup.protectedMinimum != null && priorGroup.protectedMinimum < minimum)
  )
    return null;
  const key = priorGroup.nextStep;
  if (
    !['meeting_hours', 'focus_time'].includes(key) ||
    priorGroup.nextAction !== ACTION_TEXT[key][locale === 'et' ? 0 : 1]
  )
    return null;
  const issued = clientWorkPatternGroup(priorGroup, locale);
  const old = issued.metrics.find((m) => m.key === key);
  const metric = current.metrics.find((m) => m.key === key);
  if (
    issued.decision.metricKey !== key ||
    !(old?.contributors >= minimum) ||
    !(metric?.contributors >= minimum) ||
    metric.unit !== 'h' ||
    old.unit !== 'h' ||
    +new Date(prior.payload.periodEnd) !== +new Date(metric.points?.at(-1)?.start) ||
    +new Date(prior.payload.latestWeekStart) !== +new Date(metric.points?.at(-2)?.start)
  )
    return null;
  const action = { key, action: issued.decision.action, status: 'unconfirmed' };
  if (
    metric.status !== 'comparable' ||
    !metric.points.at(-1).continuous ||
    !Number.isFinite(metric.previous) ||
    !Number.isFinite(metric.current)
  )
    return action;
  return {
    ...action,
    recalculated: true,
    before: metric.previous,
    after: metric.current,
    unit: metric.unit,
  };
}

async function generatePayload(org, reference, audit = false) {
  const schedule = {
    timezone: org.settings?.timezone || 'UTC',
    workdayStart: org.settings?.workdayStart || '09:00',
    workdayEnd: org.settings?.workdayEnd || '17:00',
  };
  const weeks = rollingReportingWeeks(reference, schedule.timezone, 8);
  const minimum = reportingMinimum(org.settings?.minTeamSize);
  const { people, managerIds } = await workloadRoster(org._id, org);
  const events = await readEvents(
    org._id,
    weeks,
    people.map((p) => p._id)
  );
  let calendarExclusions;
  const context = await availabilityContext(org, people, weeks, schedule);
  const aggregate = async (kind, members, source = events) => {
    const { internalCalendarExclusions, ...series } = await buildRollingWorkPatternSeriesAsync({
      weeks,
      events: source,
      memberIds: new Set(members),
      calendarContext: context,
      captureBasis: kind === 'organisation',
      population: members.length,
      schedule,
      minimum,
    });
    if (kind === 'organisation') {
      calendarExclusions = {
        thresholdMinutes: MAX_CALENDAR_ENTRY_MINUTES,
        periods: internalCalendarExclusions.filter((item) => +item.start >= +weeks.at(-4).start),
      };
    }
    return { key: kind, protectedMinimum: minimum, ...series };
  };
  const allIds = people.map((u) => id(u._id));
  async function mail(members) {
    return readMailSeries(org._id, { weeks, memberIds: members, captureBasis: members === allIds });
  }
  // Do not publish a leadership group next to a company total if the remaining
  // group cannot meet the floor. No identifiers leave the aggregation.
  const groups = [await aggregate('organisation', allIds)];
  const email = await mail(allIds);
  groups[0].metrics.push(...email);
  let leadership;
  const remainder = await aggregate(
    'remainder',
    allIds.filter((personId) => !managerIds.has(personId))
  );
  if (managerIds.size >= minimum && allIds.length - managerIds.size >= minimum) {
    leadership = await aggregate('managers', [...managerIds]);
    if (remainder.teamsWeekend28 == null || groups[0].teamsWeekend28 == null)
      leadership.teamsWeekend28 = null;
    // A group split requires all four organisation points. Avoid two more
    // mailbox reads while that evidence is still being collected.
    if (email.some((m) => m.points.every((p) => p.value != null))) {
      const leads = await mail([...managerIds]);
      const others = await mail(allIds.filter((v) => !managerIds.has(v)));
      // Suppress both subgroups when a component can be recovered by subtraction.
      for (let i = 0; i < leads.length; i++) {
        if (
          !others[i] ||
          [leads[i], others[i], email[i]].some((m) => m.points.some((p) => p.value == null))
        )
          continue;
        leadership.metrics.push({ ...leads[i], baseline: null });
        remainder.metrics.push(others[i]);
      }
    }
    leadership.metrics = leadership.metrics.map((metric, i) => {
      const guard = remainder.metrics.find((m) => m.key === metric.key);
      const {
        meetingBreakdown: _hiddenBreakdown,
        teamsBreakdown: _hiddenTeams,
        ...visibleMetric
      } = metric;
      if (guard?.current == null || guard.points.some((point) => point.value == null)) {
        return {
          ...visibleMetric,
          current: null,
          previous: null,
          baseline: null,
          contributors: null,
          sources: [],
          status: 'unavailable',
          points: metric.points.map((p) => ({
            ...p,
            value: null,
            flagged: false,
            continuous: false,
          })),
        };
      }
      return visibleMetric;
    });
    if (leadership.metrics.some((metric) => metric.current != null)) {
      if (
        leadership.metrics.some(
          (metric) => metric.key === leadership.nextStep && metric.current == null
        )
      )
        leadership.nextStep = 'verify_coverage';
      groups.push(leadership);
    }
  }
  const locale =
    org.settings?.reportLanguage || (schedule.timezone === 'Europe/Tallinn' ? 'et' : 'en');
  const departments = await Team.find({
    orgId: org._id,
    isActive: { $ne: false },
    analyticsEnabled: true,
    operationalTeamEligible: true,
  })
    .select('_id name')
    .sort({ name: 1 })
    .lean();
  const teams = [];
  for (const team of departments) {
    if (/^(general|unassigned|all employees|everyone)$/i.test(team.name.trim())) continue;
    const members = people
      .filter((p) => id(p.teamId) === id(team._id) && !managerIds.has(id(p._id)))
      .map((p) => id(p._id));
    if (members.length < minimum) continue;
    const series = await aggregate(
      'department',
      members,
      events.filter((e) => id(e.teamId) === id(team._id))
    );
    teams.push({ name: team.name, metrics: series.metrics });
  }
  const main = groups[0];
  main.comparison = comparisonRows(main, leadership, remainder, teams, minimum);
  const prior = await SavedBrief.findOne({ orgId: org._id, periodEnd: weeks.at(-1).start })
    .select(
      'payload.groups payload.locale payload.periodEnd payload.latestWeekStart calendarRevision actionStatus'
    )
    .lean();
  if (
    prior &&
    (await WeeklyBriefDispatch.exists({
      orgId: org._id,
      workPatternBriefId: prior._id,
      status: 'sent',
    }))
  ) {
    main.followUp =
      followUp(prior, main, minimum, locale) || priorCalendarAction(prior, main, minimum, locale);
  }
  const decision = clientWorkPatternGroup(main, locale).decision;
  if (decision.metricKey) main.plan = { key: decision.metricKey, action: decision.action };
  for (const group of groups)
    group.nextAction = ACTION_TEXT[group.nextStep][locale === 'et' ? 0 : 1];
  let calculationCheck;
  if (audit) {
    const label = new Intl.DateTimeFormat('sv-SE', { timeZone: schedule.timezone }).format(
      new Date(+weeks.at(-1).end - 1)
    );
    const { meetingMetrics: calendar, messagingMetrics: chat } = snapshotCommunication(
      events,
      new Date(label + 'T00:00:00Z'),
      { ...schedule, localEvidence: true }
    );
    const visible = (key) => groups[0].metrics.some((m) => m.key === key && m.current != null);
    calculationCheck = {
      meetings: visible('meeting_hours') ? calendar.meetingInstanceCount7d : null,
      scheduled: visible('meeting_hours') ? round(calendar.meetingParticipantHours7d) : null,
      recurring: visible('recurring_hours') ? round(calendar.recurringMeetingHours) : null,
      transitions: visible('back_to_back') ? calendar.backToBackMeetingBlocks : null,
      gaps: visible('focus_time') ? main.metrics.find((m) => m.key === 'focus_time').current : null,
      messages: visible('after_hours') ? chat.messageCount7d : null,
      late: visible('after_hours') ? chat.afterHoursMessageCount : null,
    };
  }
  return {
    ...(audit ? { calculationCheck } : {}),
    payload: {
      orgName: org.name,
      timezone: schedule.timezone,
      locale,
      periodStart: weeks.at(-4).start,
      periodEnd: weeks.at(-1).end,
      latestWeekStart: weeks.at(-1).start,
      groups,
    },
    calendarExclusions,
  };
}

const calendarMetric = (metric) =>
  ['meeting_hours', 'focus_time', 'back_to_back', 'recurring_hours'].includes(metric.key);
const calendarSuspect = (group) =>
  Boolean(group.calendarReview) ||
  (group.metrics || []).some(
    (metric) =>
      calendarMetric(metric) &&
      (metric.status === 'review' || (metric.points || []).some((point) => point.flagged))
  );

export function sanitizeLegacyCalendarPayload(payload) {
  return {
    ...payload,
    groups: (payload.groups || []).map((group) => {
      if (!calendarSuspect(group)) return group;
      const metrics = (group.metrics || []).map((metric) => {
        if (!calendarMetric(metric)) return metric;
        const oldPoints = metric.points || [];
        const latestSuspect =
          oldPoints.at(-1)?.flagged || metric.status === 'review' || Boolean(group.calendarReview);
        const previousSuspect = oldPoints.at(-2)?.flagged;
        const points = oldPoints.map((point, index) => {
          const remove =
            Boolean(point.flagged) || (index === oldPoints.length - 1 && latestSuspect);
          return {
            ...point,
            value: remove ? null : point.value,
            flagged: false,
            continuous: !remove && !oldPoints[index - 1]?.flagged && Boolean(point.continuous),
          };
        });
        if (latestSuspect) {
          const {
            meetingBreakdown: _hiddenBreakdown,
            teamsBreakdown: _hiddenTeams,
            ...visibleMetric
          } = metric;
          return {
            ...visibleMetric,
            current: null,
            previous: null,
            baseline: null,
            contributors: null,
            sources: [],
            status: 'unavailable',
            points,
          };
        }
        return previousSuspect
          ? { ...metric, previous: null, status: 'different_coverage', points }
          : { ...metric, points };
      });
      return {
        ...group,
        metrics,
        calendarReview: null,
        calendarQuality: { status: 'historical_unverified' },
        nextStep: undefined,
        nextAction: undefined,
      };
    }),
  };
}

const exactDate = (left, right) =>
  left != null &&
  right != null &&
  Number.isFinite(+new Date(left)) &&
  +new Date(left) === +new Date(right);

function sameSavedPeriod(record, other) {
  const prior = record.payload;
  return (
    prior.timezone === other.timezone &&
    exactDate(prior.periodStart, other.periodStart) &&
    exactDate(prior.latestWeekStart, other.latestWeekStart) &&
    exactDate(prior.periodEnd, other.periodEnd) &&
    exactDate(record.periodEnd, other.periodEnd)
  );
}

async function hasDispatch(orgId, record, periodStart) {
  return Boolean(
    await WeeklyBriefDispatch.exists({
      orgId,
      $or: [
        { workPatternBriefId: record._id },
        {
          _id: 'weekly:' + id(orgId) + ':' + periodStart.toISOString(),
          // Legacy completed delivery without a rolling report ID cannot
          // have advertised this specific link. An in-progress/ambiguous
          // lock or a lock naming any report still blocks replacement.
          $or: [{ status: { $ne: 'sent' } }, { workPatternBriefId: { $ne: null } }],
        },
      ],
    })
  );
}

async function refreshCurrentUnsent(org, record, now) {
  const zone = org.settings?.timezone || 'UTC';
  const { periodStart, periodEnd } = completedReportingWeek(now, zone);
  if (!exactDate(record.periodEnd, periodEnd)) return null;
  const weeks = rollingReportingWeeks(periodEnd, zone, 4);
  if (
    !sameSavedPeriod(record, {
      timezone: zone,
      periodStart: weeks[0].start,
      latestWeekStart: periodStart,
      periodEnd,
    })
  )
    return null;
  if (await hasDispatch(org._id, record, periodStart)) return null;

  // This is the current, not-yet-dispatched report only. The original source
  // document and exact date boundaries survive; a new cohort is never applied
  // to a historical or dispatched dated report.
  const corrected = await generatePayload(org, periodEnd);
  if (!sameSavedPeriod(record, corrected.payload)) return null;
  if (await hasDispatch(org._id, record, periodStart)) return null;
  return corrected;
}

const visibleProjection = (record) =>
  record.calendarRevision >= CALENDAR_REVISION
    ? record
    : record.projection?.revision >= CALENDAR_REVISION
      ? record.projection
      : null;

const serialize = (record, projection, { includeCalendarDiagnostics = false } = {}) => {
  if (!record) return null;
  const payload = (projection || record).payload;
  const { groups = [], locale } = payload;
  return {
    ...payload,
    id: id(record._id),
    actionStatus: record.actionStatus,
    groups: groups.map((group) => ({
      ...group,
      decision: describeWorkPatternDecision(group, locale),
    })),
    ...(includeCalendarDiagnostics && projection?.calendarExclusions
      ? { calendarExclusions: projection.calendarExclusions }
      : {}),
  };
};

async function readBrief(org, record, options = {}) {
  if (!record) return null;
  const ready = visibleProjection(record);
  if (ready) return serialize(record, ready, options);
  if (!(record.payload.groups || []).some(calendarSuspect)) return serialize(record, null, options);
  let fixed;
  try {
    fixed = await refreshCurrentUnsent(org, record, options.now || new Date());
  } catch (error) {
    // Serve safe historical values when the current build cannot be verified.
    // Leave retriable failures unpinned; a later load can use verified evidence.
    console.warn('[WorkPatternBrief28] Cannot validate current unsent correction:', error.message);
    return serialize(record, { payload: sanitizeLegacyCalendarPayload(record.payload) }, options);
  }
  const projection = {
    revision: CALENDAR_REVISION,
    ...(fixed || { payload: sanitizeLegacyCalendarPayload(record.payload) }),
  };
  const filter = { _id: record._id, orgId: org._id, periodEnd: record.periodEnd };
  const winner = await SavedBrief.findOneAndUpdate(
    {
      ...filter,
      $or: [
        { 'projection.revision': { $exists: false } },
        { 'projection.revision': { $lt: CALENDAR_REVISION } },
      ],
    },
    { $set: { projection } },
    { returnDocument: 'after', timestamps: false }
  ).lean();
  if (winner) return serialize(winner, visibleProjection(winner), options);
  const existing = await SavedBrief.findOne(filter).lean();
  return existing
    ? serialize(
        existing,
        visibleProjection(existing) || { payload: sanitizeLegacyCalendarPayload(existing.payload) },
        options
      )
    : null;
}

export async function getSavedRollingBrief(org, reportId = null, options = {}) {
  const filter = { orgId: org._id, ...(reportId ? { _id: reportId } : {}) };
  return readBrief(org, await SavedBrief.findOne(filter).sort({ periodEnd: -1 }).lean(), options);
}

// The dashboard and the support email can be opened at the same time.
// Share only the pending calculation for identical authorised scope and
// settings. No results persist after completion, including failed attempts.
const pendingPreviews = new Map();
export async function previewRollingBrief(org, reference, audit = false) {
  const key = JSON.stringify([
    id(org._id),
    +new Date(reference),
    org.domain,
    org.name,
    org.settings,
    org.integrations?.microsoft?.tenantId,
  ]);
  let pending = pendingPreviews.get(key);
  if (!pending) {
    pending = generatePayload(org, reference, true).finally(() => pendingPreviews.delete(key));
    pendingPreviews.set(key, pending);
  }
  const { payload, calendarExclusions, calculationCheck } = await pending;
  const report = serialize(
    { _id: reportKey(org, payload.periodEnd), payload, calendarExclusions },
    null,
    {
      includeCalendarDiagnostics: true,
    }
  );
  return audit ? { ...report, calculationCheck } : report;
}
function reportKey(org, end) {
  return new mongoose.Types.ObjectId(
    createHash('sha256')
      .update(id(org._id) + ':' + end.toISOString())
      .digest('hex')
      .slice(0, 24)
  );
}
export async function saveRollingBrief(org, reference = new Date(), options = {}) {
  const [week] = rollingReportingWeeks(reference, org.settings?.timezone || 'UTC', 1);
  const stableId = reportKey(org, week.end);
  const query = { _id: stableId, orgId: org._id, periodEnd: week.end };
  const existing = await SavedBrief.findOne({ orgId: org._id, periodEnd: week.end }).lean();
  if (existing) return readBrief(org, existing, options);
  const generated = await generatePayload(org, reference);
  try {
    return readBrief(
      org,
      await SavedBrief.findOneAndUpdate(
        query,
        { $setOnInsert: { ...query, ...generated, calendarRevision: CALENDAR_REVISION } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true, timestamps: false }
      ).lean(),
      options
    );
  } catch (error) {
    // Earlier deployments may have used a different ID but the same period.
    // Preserve that saved report/link instead of losing it to a unique-index race.
    if (error.code !== 11000) throw error;
    const winner = await SavedBrief.findOne({ orgId: org._id, periodEnd: week.end }).lean();
    if (!winner) throw error;
    return readBrief(org, winner, options);
  }
}

export async function getLatestRollingBrief(org, options = {}) {
  const existing = await getSavedRollingBrief(org, null, options);
  if (existing) return existing;
  return saveRollingBrief(
    org,
    completedReportingWeek(options.now || new Date(), org.settings?.timezone || 'UTC').periodEnd,
    options
  );
}

export async function listRollingBriefs(org) {
  const reports = await SavedBrief.find({ orgId: org._id })
    .select('_id periodEnd payload.periodStart')
    .sort({ periodEnd: -1 })
    .limit(16)
    .lean();
  return reports.map((r) => ({
    id: id(r._id),
    periodEnd: r.periodEnd,
    periodStart: r.payload?.periodStart,
  }));
}
