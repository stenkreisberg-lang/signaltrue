import { reportingMinimum } from '../utils/reportingMinimum.js';
import { publishable } from './v5/policy.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';

// Archive documents can contain unrestricted old scorecards, narratives,
// embedded teams and action notes. Preserve the issue and return its index.
export function reportIndex(report) {
  return {
    _id: report._id,
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
    generatedAt: report.generatedAt || report.createdAt,
    emailSentAt: report.emailSentAt,
    privacyRestricted: true,
    methodology: '/methodology',
  };
}

export function teamOption(team) {
  return {
    _id: team._id,
    name: team.name,
    orgId: team.orgId,
    isActive: team.isActive,
    favorite: team.favorite,
  };
}

const units = new Map([
  ['meeting_hours', 'hours'],
  ['recurring_hours', 'hours'],
  ['focus_time', 'hours'],
  ['back_to_back', 'count'],
  ['after_hours', '%'],
  ['teams_sent', 'count'],
  ['teams_after_hours', 'count'],
  ['email_sent', 'count'],
  ['email_received', 'count'],
  ['email_after_hours', '%'],
  ['email_weekend', 'count'],
  ['email_response_minutes', 'min'],
  ['email_external', '%'],
  ['email_after_hours_count', 'count'],
]);

// The current executive overview uses the same protected, non-dispatching
// calculation as the current HR activity view. No old snapshot is rewritten.
export function executiveActivity(report, settings, now = new Date()) {
  const hidden = { state: 'unavailable', metrics: [] };
  const expected = completedReportingWeek(now, settings?.timezone || 'UTC');
  if (
    !report ||
    report.privacyRestricted ||
    +new Date(report.latestWeekStart) !== +expected.periodStart ||
    +new Date(report.periodEnd) !== +expected.periodEnd
  )
    return hidden;
  const min = reportingMinimum(settings?.minTeamSize);
  const safe = publishable(report, min);
  if (safe.privacyRestricted || safe.groups.length !== 1) return hidden;
  const metrics = safe.groups[0].metrics
    .filter((m) => units.has(m.key))
    .map((m) => {
      const current =
        ['comparable', 'different_coverage'].includes(m.status) && Number.isFinite(m.current)
          ? m.current
          : null;
      const previous =
        current !== null && m.status === 'comparable' && Number.isFinite(m.previous)
          ? m.previous
          : null;
      return {
        key: m.key,
        unit: units.get(m.key),
        current,
        previous,
        delta: previous === null ? null : +(current - previous).toFixed(2),
      };
    });
  return {
    state: metrics.some((m) => m.current !== null) ? 'observed' : 'unavailable',
    periodStart: expected.periodStart,
    periodEnd: expected.periodEnd,
    metrics,
  };
}
