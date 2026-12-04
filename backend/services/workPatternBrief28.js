import { createHash } from 'node:crypto';
import { describeWorkPatternDecision } from './workPatternDecision.js';
import mongoose from 'mongoose';
import Organization from '../models/organizationModel.js';
import WorkEvent from '../models/workEvent.js';
import SavedBrief from '../models/workPatternBrief28.js';
import { workloadRoster } from './pilotWorkloadService.js';
import { computeMeetingMetrics, isOutsideWorkingHours } from './integrationMetricsService.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';

const CAL = ['microsoft-outlook', 'google-calendar', 'microsoft-teams'];
const CHAT = ['microsoft-teams', 'slack', 'google-chat'];
const SOURCE_NAMES = {
  'microsoft-outlook': 'Outlook',
  'google-calendar': 'Google Calendar',
  'microsoft-teams': 'Teams',
  slack: 'Slack',
  'google-chat': 'Google Chat',
};
const ROW_CAP = 100000;
const MINUTE = 60000;
const id = (v) => String(v || '');
const round = (n) => Math.round(n * 10) / 10;
const mean = (numbers) => round(numbers.reduce((sum, n) => sum + n, 0) / numbers.length);
const key = (event) =>
  id(
    event.metadata?.meetingInstanceIdHash ||
      event.metadata?.meetingIdHash ||
      id(event.externalId).replace(/-[a-f0-9]{24}$/i, '') ||
      event._id
  );
const duration = (m) => {
  const n = Number(m?.durationMinutes);
  if (Number.isFinite(n) && n > 0) return n;
  return m?.startTime && m?.endTime
    ? Math.max(0, (+new Date(m.endTime) - +new Date(m.startTime)) / MINUTE)
    : 0;
};
const isMeeting = (event) => {
  const m = event.metadata || {};
  return (
    event.eventType === 'meeting' &&
    CAL.includes(event.source) &&
    !m.isCancelled &&
    !m.isAllDay &&
    !m.isFreeCalendarEvent &&
    !m.isFocusBlock &&
    m.attendeeResponseStatus !== 'declined' &&
    duration(m) > 0
  );
};
const sourceLabels = (events) => [...new Set(events.map((e) => SOURCE_NAMES[e.source]))].sort();
const contributorIds = (events) => [...new Set(events.map((e) => id(e.actorUserId)))].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const ACTION_TEXT = {
  calendar_check: [
    'Personalijuht kontrollib pikki kalendrikirjeid enne töökorralduse muutmist.',
    'HR should check long calendar entries before changing how teams work.',
  ],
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
        'settings.timezone',
        'settings.reportLanguage',
        'settings.minTeamSize',
        'settings.workdayStart',
        'settings.workdayEnd',
      ].join(' ')
    )
    .lean();
}

export function buildRollingWorkPatternSeries({
  weeks,
  events,
  memberIds,
  population,
  schedule,
  minimum,
}) {
  const eligible = events.filter((event) => memberIds.has(id(event.actorUserId)));
  const samples = weeks.map(({ start, end }) => {
    const rows = eligible.filter((e) => +e.timestamp >= +start && +e.timestamp < +end);
    const meetings = rows.filter(isMeeting);
    const messages = rows.filter((e) => e.eventType === 'message' && CHAT.includes(e.source));
    const calendarPeople = contributorIds(meetings);
    const messagingPeople = contributorIds(messages);
    const longEntries = new Map();
    for (const event of meetings) {
      const minutes = duration(event.metadata);
      if (minutes > 480)
        longEntries.set(key(event), Math.max(longEntries.get(key(event)) || 0, minutes));
    }
    const calendarObserved = calendarPeople.length >= minimum;
    const messagingObserved = messagingPeople.length >= minimum;
    // The existing measurement helper only applies a lower bound. Passing the
    // bin's start keeps the bound outside these pre-filtered local dates.
    const calendar = calendarObserved ? computeMeetingMetrics(meetings, start, schedule) : null;
    const sample = (value, actors, evidence, flagged = false) => ({
      value: Number.isFinite(value) ? round(value) : null,
      actors,
      sources: sourceLabels(evidence),
      flagged,
    });
    const calendarFlag = calendarObserved && longEntries.size > 0;
    // Both sides must independently have enough contributors. Don't let a
    // total and a published single-sided breakdown expose a small component.
    const recurringActors = contributorIds(
      meetings.filter((e) => e.metadata?.isRecurring === true)
    );
    const otherActors = contributorIds(meetings.filter((e) => e.metadata?.isRecurring !== true));
    const showBreakdown =
      calendar &&
      !calendarFlag &&
      recurringActors.length >= minimum &&
      otherActors.length >= minimum;
    return {
      start,
      end,
      meeting_hours: sample(
        calendar ? calendar.meetingParticipantHours7d / calendarPeople.length : null,
        calendarPeople,
        meetings,
        calendarFlag
      ),
      focus_time: sample(
        Number.isFinite(calendar?.focusTimeAvailabilityHours)
          ? calendar.focusTimeAvailabilityHours / calendarPeople.length
          : null,
        calendarPeople,
        meetings,
        calendarFlag
      ),
      after_hours: sample(
        messagingObserved
          ? (100 * messages.filter((e) => isOutsideWorkingHours(e.timestamp, schedule)).length) /
              messages.length
          : null,
        messagingPeople,
        messages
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
      longestMinutes: calendarFlag ? Math.max(...longEntries.values()) : null,
      longEntries: calendarFlag ? longEntries.size : 0,
    };
  });

  const last = samples.at(-1);
  const before = samples.at(-2);
  const metrics = ['meeting_hours', 'focus_time', 'after_hours'].map((name) => {
    const current = last[name];
    const previous = before[name];
    const comparable = (point) =>
      point.value != null &&
      !point.flagged &&
      same(point.actors, current.actors) &&
      same(point.sources, current.sources);
    // A suspect newest point can still be shown against an independent, clean
    // reference, but no change statement is inferred from that suspect point.
    const history = samples.slice(0, -1).filter((row) => comparable(row[name]));
    return {
      key: name,
      unit: name === 'after_hours' ? '%' : 'h',
      current: current.value,
      previous: !current.flagged && comparable(previous) ? previous.value : null,
      baseline:
        current.value != null && history.length >= 3
          ? mean(history.map((row) => row[name].value))
          : null,
      contributors: current.value == null ? null : current.actors.length,
      population,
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
          !row[name].flagged &&
          !shown[i - 1][name].flagged &&
          same(row[name].actors, shown[i - 1][name].actors) &&
          same(row[name].sources, shown[i - 1][name].sources),
      })),
    };
  });
  const changes = metrics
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
    nextStep: last.longEntries ? 'calendar_check' : issue,
    calendarReview: last.longEntries
      ? { entryCount: last.longEntries, longestMinutes: last.longestMinutes }
      : null,
  };
}

async function generatePayload(org, reference) {
  const schedule = {
    timezone: org.settings?.timezone || 'UTC',
    workdayStart: org.settings?.workdayStart || '09:00',
    workdayEnd: org.settings?.workdayEnd || '17:00',
  };
  const weeks = rollingReportingWeeks(reference, schedule.timezone);
  const minimum = Math.max(2, Number(org.settings?.minTeamSize) || 2);
  const { people, managerIds } = await workloadRoster(org._id);
  const events = await WorkEvent.find({
    orgId: org._id,
    actorUserId: { $in: people.map((p) => p._id) },
    timestamp: { $gte: weeks[0].start, $lt: weeks.at(-1).end },
    $or: [
      { eventType: 'meeting', source: { $in: CAL } },
      { eventType: 'message', source: { $in: CHAT } },
    ],
  })
    .select(
      [
        'actorUserId',
        'source',
        'eventType',
        'timestamp',
        'externalId',
        'metadata.startTime',
        'metadata.endTime',
        'metadata.durationMinutes',
        'metadata.meetingIdHash',
        'metadata.meetingInstanceIdHash',
        'metadata.isCancelled',
        'metadata.isAllDay',
        'metadata.isFreeCalendarEvent',
        'metadata.isFocusBlock',
        'metadata.isRecurring',
        'metadata.attendeeResponseStatus',
      ].join(' ')
    )
    .sort({ timestamp: 1, _id: 1 })
    .limit(ROW_CAP + 1)
    .maxTimeMS(15000)
    .lean();
  if (events.length > ROW_CAP) throw new Error('Rolling work-pattern report source limit exceeded');
  const aggregate = (kind, members) => ({
    key: kind,
    ...buildRollingWorkPatternSeries({
      weeks,
      events,
      memberIds: new Set(members),
      population: members.length,
      schedule,
      minimum,
    }),
  });
  const allIds = people.map((u) => id(u._id));
  // Do not publish a leadership group next to a company total if the remaining
  // group cannot meet the floor. No identifiers leave the aggregation.
  const groups = [aggregate('organisation', allIds)];
  if (managerIds.size >= minimum && allIds.length - managerIds.size >= minimum) {
    const leadership = aggregate('managers', [...managerIds]);
    const remainder = aggregate(
      'remainder',
      allIds.filter((personId) => !managerIds.has(personId))
    );
    leadership.metrics = leadership.metrics.map((metric, i) => {
      const guard = remainder.metrics[i];
      const { meetingBreakdown: _hiddenBreakdown, ...visibleMetric } = metric;
      if (guard.current == null || guard.points.some((point) => point.value == null)) {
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
      if (leadership.metrics[0].current == null) leadership.calendarReview = null;
      if (
        (leadership.nextStep === 'calendar_check' && !leadership.calendarReview) ||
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
  for (const group of groups)
    group.nextAction = ACTION_TEXT[group.nextStep][locale === 'et' ? 0 : 1];
  return {
    orgName: org.name,
    timezone: schedule.timezone,
    locale,
    periodStart: weeks.at(-4).start,
    periodEnd: weeks.at(-1).end,
    latestWeekStart: weeks.at(-1).start,
    groups,
  };
}

const serialize = (record) => {
  if (!record) return null;
  const { groups, locale } = record.payload;
  return {
    ...record.payload,
    id: id(record._id),
    groups: groups.map((group) => ({
      ...group,
      decision: describeWorkPatternDecision(group, locale),
    })),
  };
};

export async function getSavedRollingBrief(org, reportId = null) {
  const filter = { orgId: org._id, ...(reportId ? { _id: reportId } : {}) };
  return serialize(await SavedBrief.findOne(filter).sort({ periodEnd: -1 }).lean());
}

export async function saveRollingBrief(org, reference = new Date()) {
  const [week] = rollingReportingWeeks(reference, org.settings?.timezone || 'UTC', 1);
  const stableId = new mongoose.Types.ObjectId(
    createHash('sha256')
      .update(id(org._id) + ':' + week.end.toISOString())
      .digest('hex')
      .slice(0, 24)
  );
  const query = { _id: stableId, orgId: org._id, periodEnd: week.end };
  const existing = await SavedBrief.findOne(query).lean();
  if (existing) return serialize(existing);
  const payload = await generatePayload(org, reference);
  try {
    return serialize(
      await SavedBrief.findOneAndUpdate(
        query,
        { $setOnInsert: { ...query, payload } },
        { new: true, upsert: true, setDefaultsOnInsert: true, timestamps: false }
      ).lean()
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    const winner = await SavedBrief.findOne(query).lean();
    if (!winner) throw error;
    return serialize(winner);
  }
}

export async function getLatestRollingBrief(org) {
  const existing = await getSavedRollingBrief(org);
  if (existing) return existing;
  return saveRollingBrief(
    org,
    completedReportingWeek(new Date(), org.settings?.timezone || 'UTC').periodEnd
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
