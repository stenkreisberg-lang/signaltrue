import { MIN_CONTRIBUTORS, reportingMinimum } from '../../utils/reportingMinimum.js';
import { createHash } from 'node:crypto';
import {
  workingWindows,
  toLocalParts,
  isWithinSchedule,
} from '../controlReview/workingScheduleService.js';
import { concentrated } from './policy.js';

export const version = '5.0.0';
export const fingerprint = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
export const round = (n) => Math.round(n * 10) / 10;
const access = {
  calendar: 'Calendars.Read + User.Read.All / calendar.readonly',
  teams: 'Chat.Read.All',
  channel: 'ChannelMessage.Read.All',
  slack: 'approved Slack history scopes',
  mail: 'Mail.ReadBasic.All',
};
const refs = {
  calendar: 'https://learn.microsoft.com/graph/api/user-list-calendarview',
  teams: 'https://learn.microsoft.com/graph/api/resources/chatmessage',
  slack: 'https://api.slack.com/methods/conversations.history',
  mail: 'https://learn.microsoft.com/graph/api/user-list-messages',
};
function metric(id, source, en, et, unit, formula, definition, selgitus, absolute, relative = 0.2) {
  return [
    id,
    {
      id,
      source,
      version,
      name: { en, et },
      definition: { en: definition, et: selgitus },
      unit,
      formula,
      permission: access[source],
      reference: refs[source === 'channel' ? 'teams' : source],
      coverage: 0.8,
      minimum: MIN_CONTRIBUTORS,
      kind: 'descriptive',
      direction: 'context',
      comparison: 'weekly median and MAD, experimental',
      absolute,
      relative,
      limitation:
        source === 'calendar'
          ? 'Scheduled only. No attendance or concentration.'
          : 'Recorded events only. No effort, intent or expectation inferred.',
    },
  ];
}
const channels = [
  ['teams', 'Teams chat', 'Teamsi vestlus'],
  ['channel', 'Teams channels', 'Teamsi kanalid'],
  ['slack', 'Slack', 'Slack'],
  ['mail', 'Outlook', 'Outlook'],
];
export const registry = Object.fromEntries([
  metric(
    'scheduled',
    'calendar',
    'Scheduled meeting time',
    'Kalendrisse märgitud koosolekuaeg',
    'min',
    'sum(union minutes) / observed person-weeks',
    'Scheduled minutes per observed person. Attendance is unknown.',
    'Minutid inimese kohta. Osalemine pole teada.',
    60
  ),
  metric(
    'short',
    'calendar',
    'Back-to-back transitions',
    'Järjestikuste koosolekute osakaal',
    '%',
    '100 × short gaps / all same-day transitions between disjoint blocks',
    'Share of same-day transitions within the configured gap.',
    'Lühikese pausiga üleminekute osakaal samal päeval.',
    5
  ),
  metric(
    'gaps',
    'calendar',
    'Meeting-free intervals',
    'Koosolekuteta ajavahemikud',
    'count',
    'count(free intervals ≥ threshold)',
    'Long intervals in the agreed schedule without meetings.',
    'Pikemad koosolekuteta ajavahemikud kokkulepitud tööajal.',
    5
  ),
  metric(
    'free',
    'calendar',
    'Meeting-free calendar time',
    'Koosolekuteta aeg kalendris',
    'min',
    'sum(minutes in eligible gaps)',
    'Available calendar minutes across the group. Concentration is unknown.',
    'Rühma vabad minutid kalendris. Keskendumist ei mõõdeta.',
    120
  ),
  metric(
    'received',
    'mail',
    'Outlook received',
    'Outlookis saadud kirjad',
    'count',
    'count(distinct received copies)',
    'Received copies. Excluded from activity.',
    'Saadud kirjad ei lähe tegevusena arvesse.',
    20
  ),
  ...channels.flatMap(([k, en, et]) => [
    metric(
      k,
      k,
      en + ' · sent',
      et + ' · saadetud',
      'count',
      'count(distinct sent events)',
      'Recorded sends by eligible people.',
      'Rühma liikmete saadetud kirjade või sõnumite arv.',
      20
    ),
    metric(
      k + 'Outside',
      k,
      en + ' · sent outside agreed hours',
      et + ' · saadetud väljaspool tööaega',
      'count',
      'count(sent outside effective schedule)',
      'Sends outside agreed hours. No assumption about overtime.',
      'Saatmine väljaspool kokkulepitud aega ei tõenda ületööd.',
      5
    ),
    metric(
      k + 'Share',
      k,
      en + ' · outside hours',
      et + ' · väljaspool tööaega',
      '%',
      '100 × outside / sent',
      'Share of sends outside agreed hours.',
      'Väljaspool kokkulepitud aega saadetu osakaal.',
      3
    ),
  ]),
]);
const minutes = 60000;
export function meetingIntervals(rows, week) {
  const byId = new Map();
  for (const r of rows) {
    const m = r.metadata || {};
    const a = +new Date(m.startTime || r.timestamp),
      b = m.endTime ? +new Date(m.endTime) : a + Number(m.durationMinutes) * minutes;
    const key =
      m.meetingInstanceIdHash || (m.meetingIdHash ? m.meetingIdHash + ':' + a : r.externalId);
    if (!key) continue;
    const removed = m.isCancelled || m.attendeeResponseStatus === 'declined' || m.isDeleted;
    if (removed) {
      byId.set(key, null);
      continue;
    }
    if (byId.has(key) && byId.get(key) === null) continue;
    if (
      m.isAllDay ||
      m.isFreeCalendarEvent ||
      m.isFocusBlock ||
      (Number.isFinite(m.attendeeCount) && m.attendeeCount < 2) ||
      m.isAppointment ||
      !(a < b) ||
      b - a > 480 * minutes ||
      b <= +week.start ||
      a >= +week.end
    )
      continue;
    const range = [Math.max(+week.start, a), Math.min(+week.end, b)];
    if (!byId.has(key) || range[1] > byId.get(key)[1]) byId.set(key, range);
  }
  const blocks = [];
  for (const [a, b] of [...byId.values()].filter(Boolean).sort((a, b) => a[0] - b[0])) {
    const last = blocks.at(-1);
    if (last && a < last[1]) last[1] = Math.max(last[1], b);
    else blocks.push([a, b]);
  }
  return blocks;
}
export function calendar(rows, week, schedule, { gap = 5, block = 60 } = {}) {
  const blocks = meetingIntervals(rows, week);
  let transitions = 0,
    short = 0,
    gaps = 0,
    free = 0;
  const day = (n) => toLocalParts(new Date(n), schedule.timezone).isoDate;
  for (let i = 1; i < blocks.length; i++) {
    const prev = blocks[i - 1][1],
      next = blocks[i][0];
    if (day(prev - 1) !== day(next)) continue;
    transitions++;
    if (next - prev <= gap * minutes) short++;
  }
  function add(diff) {
    if (diff >= block * minutes) {
      gaps++;
      free += diff / minutes;
    }
  }
  if (schedule.days)
    for (const w of workingWindows(week.start, week.end, schedule)) {
      let cursor = +w.start;
      for (const [a, b] of blocks) {
        if (b <= cursor || a >= +w.end) continue;
        add(a - cursor);
        cursor = Math.max(cursor, b);
      }
      add(+w.end - cursor);
    }
  return {
    scheduled: sum(blocks.map(([a, b]) => (b - a) / minutes)),
    short,
    transitions,
    gaps,
    free,
  };
}
function communication(rows, week, schedule, source) {
  const counts = { received: 0, [source]: 0, [source + 'Outside']: 0 };
  const seen = new Set(),
    deleted = new Set(rows.filter((r) => r.metadata?.isDeleted).map((r) => r.externalId));
  for (const r of rows) {
    const m = r.metadata || {},
      at = new Date(r.timestamp);
    if (
      !r.externalId ||
      deleted.has(r.externalId) ||
      seen.has(r.externalId) ||
      !(at >= week.start && at < week.end) ||
      m.isBot ||
      m.automated ||
      m.system ||
      m.isDeleted
    )
      continue;
    seen.add(r.externalId);
    if (source === 'mail' && r.eventType === 'email_received') {
      counts.received++;
      continue;
    }
    if (r.eventType !== (source === 'mail' ? 'email_sent' : 'message')) continue;
    counts[source]++;
    if (schedule.days && !isWithinSchedule(at, schedule)) counts[source + 'Outside']++;
  }
  return counts;
}
export function measure({ week, people, events, proof = {}, options = {}, now = new Date() }) {
  const minimum = reportingMinimum(options.floor),
    coverage = options.coverage || 0.8;
  // Each mapped person can contribute at most once to the population.
  people = [...new Map(people.filter((p) => p.id).map((p) => [String(p.id), p])).values()];
  const records = new Map();
  for (const e of events) {
    const k = String(e.actorUserId) + '/' + e.stream;
    if (!records.has(k)) records.set(k, []);
    records.get(k).push(e);
  }
  const readings = {};
  for (const source of Object.keys(access)) {
    const data = proof[source],
      ok = new Set(data?.success || []);
    const observed = people.filter((p) => ok.has(p.id));
    const fraction = observed.length / people.length || 0;
    const hasSchedule = observed.length > 0 && observed.every((p) => p.schedule?.days?.length);
    const cohort = fingerprint([
      version,
      minimum,
      coverage,
      options.partition,
      options.from,
      options.gap,
      options.block,
      week.timezone,
      data?.scope,
      people
        .map((p) => [p.id, p.team, ok.has(p.id), p.schedule])
        .sort((a, b) => a[0].localeCompare(b[0])),
    ]);
    const status = !data
      ? 'unsupported'
      : !data.permission
        ? 'permission'
        : !data.at
          ? 'missing'
          : !(new Date(data.at) >= week.end) || +now - new Date(data.at) > 3 * 86400000
            ? 'stale'
            : !data.complete || fraction < coverage
              ? 'partial'
              : observed.length < minimum
                ? 'small'
                : 'available';
    const cells =
      status === 'available'
        ? observed.map((p) => {
            const rows = records.get(p.id + '/' + source) || [],
              schedule = p.schedule || { timezone: week.timezone };
            return source === 'calendar'
              ? calendar(rows, week, schedule, options)
              : communication(rows, week, schedule, source);
          })
        : [];
    const weights = (k) => cells.map((c) => c[k]);
    for (const m of Object.values(registry).filter((m) => m.source === source)) {
      const k = m.id,
        ratio = k.endsWith('Share') || k === 'short',
        outside = k.endsWith('Outside') || k.endsWith('Share');
      const key = k.endsWith('Share') ? source + 'Outside' : k;
      const den = k === 'short' ? 'transitions' : source;
      let reason = status,
        value = null;
      const unsafe = (xs) =>
        concentrated(xs) || (sum(xs) > 0 && xs.filter((x) => x > 0).length < minimum);
      if (reason === 'available') {
        const nums = weights(key),
          base = weights(den);
        if (!hasSchedule && (outside || k === 'free' || k === 'gaps')) reason = 'schedule';
        else if (
          unsafe(nums) ||
          ((outside || ratio) && (unsafe(base) || unsafe(cells.map((c) => c[den] - c[key]))))
        )
          reason = 'protected';
        else if (ratio && sum(base) < 20) reason = 'sparse';
        else if (sum(nums) === 0 && fraction < 1) reason = 'partial';
        else {
          value = round(
            ratio
              ? (100 * sum(nums)) / sum(base)
              : sum(nums) / (k === 'scheduled' ? observed.length : 1)
          );
          if (!value) reason = 'zero';
        }
      }
      const safeCounts = people.length >= minimum && observed.length >= minimum;
      readings[k] = {
        value,
        cohort,
        quality: {
          reason,
          permission: data?.permission ?? null,
          complete: data?.complete ?? false,
          refresh: data?.at || null,
          schedule: hasSchedule,
          eligible: safeCounts ? people.length : null,
          observed: safeCounts ? observed.length : null,
          coverage: safeCounts ? round(100 * fraction) : null,
        },
      };
    }
  }
  return readings;
}

// Shared projection for existing local reports. Preserve summed participation
// internally while displaying occupied minutes once per contributor.
export function occupied(rows, week, schedule) {
  const people = new Map();
  for (const row of rows) {
    if (!row.actorUserId) continue;
    const id = String(row.actorUserId);
    if (!people.has(id)) people.set(id, []);
    people.get(id).push(row);
  }
  const perPerson = [...people.values()].map((events) => {
    const all = calendar(events, week, schedule);
    const recurring = calendar(
      events.filter((e) => e.metadata?.isRecurring),
      week,
      schedule
    );
    return { all: all.scheduled, recurring: recurring.scheduled, short: all.short };
  });
  const total = sum(perPerson.map((p) => p.all));
  const recurring = sum(perPerson.map((p) => p.recurring));
  return {
    meetingParticipantHours7d: total / 60,
    meetingDurationTotalHours7d: total / 60,
    recurringMeetingHours: recurring / 60,
    recurringMeetingBurden: total ? recurring / total : null,
    backToBackMeetingBlocks: sum(perPerson.map((p) => p.short)),
  };
}
