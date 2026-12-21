import Schedule from '../models/controlReview/workingSchedule.js';
import { Receipt } from '../models/workDesign.js';
import { DEFAULT_SCHEDULE, workingWindows } from './controlReview/workingScheduleService.js';
import { fingerprint, meetingIntervals } from './v5/metrics.js';
import { proofFor, resolveSchedule } from './v5/weekly.js';
import { policy } from './v5/policy.js';

const minute = 60000;
const id = String;
const clock = (s, fallback) => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  return match ? 60 * Number(match[1]) + Number(match[2]) : fallback;
};
function defaults(schedule) {
  const startMinute = clock(schedule.workdayStart, 540);
  const endMinute = clock(schedule.workdayEnd, 1020);
  return {
    ...schedule,
    days: schedule.days || DEFAULT_SCHEDULE.days.map((d) => ({ ...d, startMinute, endMinute })),
  };
}

// A source receipt is the only evidence for a completely empty workday.
// Without receipts, report only dates containing an observed meeting.
export async function availabilityContext(org, people, weeks, schedule) {
  const start = weeks[0].start,
    end = weeks.at(-1).end;
  const tenant = org.integrations?.microsoft?.tenantId;
  const approval = policy(org._id);
  const [docs, receipts] = await Promise.all([
    Schedule.find({
      tenantId: org._id,
      effectiveFrom: { $lt: end },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gt: start } }],
    })
      .select(
        'scope teamId personId effectiveFrom effectiveTo timezone days flexible publicHolidays'
      )
      .lean(),
    tenant && approval
      ? Receipt.find({
          orgId: org._id,
          source: 'calendar',
          tenantHash: fingerprint(tenant),
          complete: true,
          start: { $lt: end },
          end: { $gt: start },
          expiresAt: { $gt: new Date() },
        })
          .limit(500)
          .lean()
      : [],
  ]);
  const roster = people.map((p) => ({ id: id(p._id), team: id(p.teamId) }));
  const result = new Map();
  for (const week of weeks) {
    const covered = new Set(
      proofFor(receipts, week.start, week.end, roster, org._id).calendar?.success || []
    );
    const plans = new Map();
    const cache = new Map();
    for (const p of roster) {
      const specific = resolveSchedule(
        p,
        docs.filter(
          (d) => d.effectiveFrom < week.end && (!d.effectiveTo || d.effectiveTo > week.start)
        ),
        { ...week, timezone: schedule.timezone }
      );
      const plan = specific.days ? specific : defaults(schedule);
      const key = JSON.stringify(plan);
      if (!cache.has(key)) cache.set(key, workingWindows(week.start, week.end, plan));
      plans.set(p.id, cache.get(key));
    }
    result.set(+week.start, { plans, covered });
  }
  return result;
}

export function availability({ meetings, rows, week, schedule, memberIds, minimum, context }) {
  const calendar = new Map();
  const unavailable = new Map();
  for (const event of meetings) {
    const key = id(event.actorUserId);
    if (!calendar.has(key)) calendar.set(key, []);
    calendar.get(key).push(event);
  }
  for (const e of rows) {
    const m = e.metadata;
    if (
      e.eventType !== 'meeting' ||
      !m?.isOutOfOffice ||
      m.isCancelled ||
      m.isDeleted ||
      m.attendeeResponseStatus === 'declined'
    )
      continue;
    const key = id(e.actorUserId),
      start = +new Date(m.startTime || e.timestamp);
    if (!unavailable.has(key)) unavailable.set(key, []);
    unavailable
      .get(key)
      .push([start, m.endTime ? +new Date(m.endTime) : start + Number(m.durationMinutes) * minute]);
  }
  const full =
    memberIds.size >= minimum && [...memberIds].every((actor) => context?.covered.has(actor));
  const actors = full ? [...memberIds] : [...calendar.keys()];
  const fallback = context ? null : workingWindows(week.start, week.end, defaults(schedule));
  // Minutes in meetings and in free blocks <30, 30–59, 60–89 and >=90.
  const bins = [0, 0, 0, 0, 0],
    owners = bins.map(() => new Set());
  let days = 0;
  const contributors = [],
    coverage = [];
  for (const actor of actors.sort()) {
    const windows = context?.plans.get(actor) || fallback || [];
    const busy = meetingIntervals(calendar.get(actor) || [], week);
    const sizes = [];
    const count = (i, minutes) => {
      if (minutes <= 0) return;
      bins[i] += minutes;
      owners[i].add(actor);
    };
    const gap = (n) => count(n < 30 ? 1 : n < 60 ? 2 : n < 90 ? 3 : 4, n);
    for (const w of windows) {
      const a = +w.start,
        b = +w.end;
      if (!(a < b) || (unavailable.get(actor) || []).some(([s, e]) => s < b && e > a)) continue;
      const blocks = busy.filter(([s, e]) => s < b && e > a);
      if (!blocks.length && !full) continue;
      days++;
      sizes.push((b - a) / minute);
      let cursor = a;
      for (const [s, e] of blocks) {
        gap((s - cursor) / minute);
        count(0, (Math.min(b, e) - Math.max(cursor, s)) / minute);
        cursor = Math.max(cursor, e);
      }
      gap((b - cursor) / minute);
    }
    if (sizes.length) {
      contributors.push(actor);
      coverage.push([actor, sizes.sort((a, b) => a - b)]);
    }
  }
  const safe =
    contributors.length >= minimum && (owners[4].size === 0 || owners[4].size >= minimum);
  return {
    actors: contributors,
    // Used only in memory to prevent comparing changed workday coverage.
    basis: JSON.stringify([full, coverage]),
    value: safe ? bins[4] / 60 / contributors.length : null,
    distribution:
      safe && owners.every((set) => !set.size || set.size >= minimum)
        ? { days, full, minutes: bins.map(Math.round) }
        : null,
    full,
  };
}
