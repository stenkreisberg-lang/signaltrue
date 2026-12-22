import TeamWorkPatternMetric from '../../models/controlReview/teamMetric.js';
import { buildAssignedWeeklyReport } from '../workPatternBrief28.js';
import { resolveMinGroupSize } from './hsPrivacyService.js';
import { qualityFromCoverage } from './workPatternMetricsService.js';

export const ROLLING_VERSION = 'verified-weekly-calendar-v1';

// The weekly calculator checks current directory membership, excludes managers,
// matches event team IDs and enforces the minimum and concentration rules.
// Do not infer formal reporting lines or copy staff into OrgUnit.
export function verifiedTeamFilter(periodStart) {
  return {
    'structure.source': 'hr',
    'structure.verifiedAt': { $ne: null, $lte: periodStart },
    'structure.managerUserId': { $ne: null },
    'structure.verifiedBy': { $ne: null },
  };
}

export function calendarEvidence(report, period, minimum) {
  const group = report?.groups?.[0];
  if (
    group?.key !== 'team' ||
    !(group.protectedMinimum >= minimum) ||
    +new Date(report.latestWeekStart) !== +period.periodStart ||
    +new Date(report.periodEnd) !== +period.periodEnd
  )
    return [];
  const types = new Map([
    ['meeting_hours', 'MEETING_LOAD'],
    ['focus_time', 'UNINTERRUPTED_CALENDAR_AVAILABILITY'],
  ]);
  const rows = [];
  for (const m of group.metrics || []) {
    if (
      !types.has(m.key) ||
      m.unit !== 'h' ||
      !Number.isFinite(m.current) ||
      m.current < 0 ||
      !['comparable', 'different_coverage'].includes(m.status) ||
      !m.basisKey ||
      !Number.isInteger(m.contributors) ||
      m.contributors < minimum ||
      !Number.isInteger(m.population) ||
      m.contributors > m.population ||
      m.points?.at(-1)?.flagged ||
      m.sources?.length !== 1 ||
      m.sources[0] !== 'Outlook'
    )
      continue;
    const coverage = m.contributors / m.population;
    const quality = qualityFromCoverage(coverage);
    if (!['ACCEPTABLE', 'GOOD'].includes(quality)) continue;
    rows.push({
      metric: types.get(m.key),
      value: m.current,
      contributorCount: m.contributors,
      groupSize: m.population,
      periodType: 'WEEK',
      dataCoverage: coverage,
      dataQuality: quality,
      suppressed: false,
      suppressionReason: '',
      reportingGroup: { scope: 'TEAM', size: m.population },
      components: { basis: 'weekly_report', unit: 'h', coverageBasis: 'contributors_per_member' },
      sources: ['microsoft-outlook'],
      algorithmVersion: ROLLING_VERSION,
      analysisBasis: m.basisKey,
    });
  }
  return rows;
}

export async function persistVerifiedWeek({ tenantId, team, period, now }) {
  const minimum = await resolveMinGroupSize(tenantId);
  const report = await buildAssignedWeeklyReport({
    orgId: tenantId,
    teamId: team._id,
    managerUserId: team.structure.managerUserId,
    locale: 'et',
    now,
  });
  const rows = calendarEvidence(report, period, minimum);
  for (const row of rows) {
    const key = { tenantId, teamId: team._id, metric: row.metric, periodStart: period.periodStart };
    await TeamWorkPatternMetric.updateOne(
      key,
      { $set: { ...row, ...key, periodEnd: period.periodEnd } },
      { upsert: true, runValidators: true }
    );
  }
  return rows;
}
