import { hash } from './outlookMailboxMetadata.js';
import { ClosedMailWeek } from '../models/outlookMail.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';
const DAY = 86400000;
export function mailWeekKey(
  { orgId, tenantHash, cursors, minimum, schedule, teamId, excludeManagers },
  week
) {
  const members = cursors.map((c) => [String(c._id), String(c.teamId)]).sort();
  return hash(
    'published-mail-week-v1',
    orgId,
    tenantHash,
    minimum,
    schedule.timezone || 'UTC',
    schedule.workdayStart,
    schedule.workdayEnd,
    teamId || '',
    !!excludeManagers,
    JSON.stringify(members),
    +week.start,
    +week.end
  );
}
export function archiveSample(sample) {
  return Object.entries(sample)
    .filter(([k, p]) => k.startsWith('email_') && Number.isFinite(p.value))
    .map(([key, p]) => ({ key, value: p.value, contributors: p.contributors, basis: p.signature }));
}
export function restoreSample(sample, saved) {
  if (!saved || +saved.start !== +sample.start || +saved.end !== +sample.end) return sample;
  for (const p of saved.points) {
    if (!sample[p.key] || !p.key.startsWith('email_') || !p.basis || !Number.isFinite(p.value))
      continue;
    sample[p.key] = { value: p.value, contributors: p.contributors, signature: p.basis };
  }
  return sample;
}
export async function savedWeeks(scope, weeks, now) {
  const missing = weeks
    .slice(-4)
    .filter((w) => scope.cursors.some((c) => c.from > w.start) && w.end <= now);
  if (!missing.length) return new Map();
  const ids = missing.map((w) => mailWeekKey(scope, w));
  const saved = await ClosedMailWeek.find({
    orgId: scope.orgId,
    _id: { $in: ids },
    expiresAt: { $gt: now },
  }).lean();
  return new Map(saved.map((w) => [+w.start, w]));
}
export async function persistSamples(scope, samples, now) {
  const writes = [];
  for (const sample of samples) {
    if (
      !scope.cursors.every((c) => c.from <= sample.start && c.until >= sample.end) ||
      sample.end > now
    )
      continue;
    const points = archiveSample(sample);
    const expiresAt = new Date(+sample.end + 28 * DAY);
    if (expiresAt <= now) continue;
    writes.push({
      updateOne: {
        filter: { _id: mailWeekKey(scope, sample) },
        update: {
          $set: {
            orgId: scope.orgId,
            start: sample.start,
            end: sample.end,
            points,
            expiresAt,
          },
        },
        upsert: true,
      },
    });
  }
  if (writes.length) await ClosedMailWeek.bulkWrite(writes);
  return writes.length;
}
export function periodsToClose(now, zone) {
  const monday = completedReportingWeek(now, zone).periodEnd;
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
  }).format(now);
  const [year, month] = local.split('-').map(Number);
  const first = new Date(Date.UTC(year, month, 1, 7));
  const weekly = rollingReportingWeeks(monday, zone, 4);
  const monthly = rollingReportingWeeks(first, zone, 4).filter((w) => w.end <= now);
  return { weekly, monthly };
}
// Roll up counts only. Weekly medians and percentages cannot be summed.
export function monthlyMailTotals(metrics) {
  return metrics
    .filter(
      (m) =>
        m.unit === 'count' &&
        m.points.length === 4 &&
        m.points.every(
          (p, i) => Number.isFinite(p.value) && (!i || +p.start === +m.points[i - 1].end)
        )
    )
    .map((m) => ({ key: m.key, unit: m.unit, current: m.points.reduce((v, p) => v + p.value, 0) }));
}
