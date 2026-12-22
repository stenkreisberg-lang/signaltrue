import Team from '../models/team.js';
import Organization from '../models/organizationModel.js';
import MetricsDaily from '../models/metricsDaily.js';
import Baseline from '../models/baseline.js';
import { reportingMinimum } from '../utils/reportingMinimum.js';
import { accountAccess, accessFields } from './organisationAccess.js';

const DAY = 86400000;
export const fields = {
  after_hours_activity: 'afterHoursRate',
  meeting_load: 'meetingLoadIndex',
  back_to_back_meetings: 'backToBackBlocks',
  focus_time: 'focusTimeRatio',
  response_time: 'responseMedianMins',
  participation_drift: 'uniqueContacts',
  meeting_fragmentation: 'meetingFragmentScore',
  weekend_activity: 'weekendActivityRate',
  cross_team_contacts: 'crossTeamContacts',
  async_participation: 'asyncParticipationIdx',
};
const suppress = (suppressReason) => ({ suppressed: true, suppressReason });
export function measuredBaseline(base, start) {
  if (
    !base?.isCalibrationComplete ||
    !(base.sampleSize?.dataPoints > 0) ||
    !(base.sampleSize.days >= 30) ||
    !(+base.calibrationEndDate <= +start)
  )
    return null;
  const means = {};
  for (const key of Object.keys(fields)) {
    const metric = base.metricBaselines?.find((m) => m.metricKey === key);
    // A percentage deviation cannot be computed against a zero denominator.
    if (
      !Number.isFinite(metric?.meanValue) ||
      metric.meanValue <= 0 ||
      !(+metric.periodEnd <= +start) ||
      !(metric.periodStart < metric.periodEnd)
    )
      return null;
    means[key] = metric.meanValue;
  }
  return means;
}
export function scoreInput(rows, base, start, minimum, now = new Date()) {
  const end = +start + 7 * DAY;
  if (!Number.isFinite(end) || end > +now) return suppress('period_open');
  if (!rows.length) return suppress('no_daily_inputs');
  const baselines = measuredBaseline(base, start);
  if (!baselines) return suppress('insufficient_baseline');
  // Both engines use the same seven closed days and the preceding two weeks.
  if (
    rows.length !== 21 ||
    rows.some(
      (r, i) =>
        +r.date !== end - (21 - i) * DAY ||
        !(r.activeUserCount >= minimum) ||
        !(r.dataQuality > 0) ||
        !Object.values(fields).every((k) => Number.isFinite(r[k]))
    )
  )
    return suppress('incomplete_history');
  const metrics = {};
  for (const [key, field] of Object.entries(fields))
    metrics[key] = rows.slice(-7).reduce((sum, r) => sum + r[field], 0) / 7;
  return { metrics, baselines, history: rows };
}
export async function verifiedScores(teamId, start) {
  const team = await Team.findById(teamId).select('orgId isActive analyticsEnabled').lean();
  if (!team || team.isActive === false || team.analyticsEnabled === false)
    return suppress('team_disabled');
  const org = await Organization.findById(team.orgId)
    .select(accessFields + ' settings.minTeamSize')
    .lean();
  if (!accountAccess(org).canAccessFeatures) return suppress('ineligible_account');
  const scope = { teamId, orgId: team.orgId };
  const [rows, base] = await Promise.all([
    MetricsDaily.find({
      ...scope,
      date: { $gte: new Date(+start - 14 * DAY), $lt: new Date(+start + 7 * DAY) },
    })
      .sort({ date: 1 })
      .lean(),
    Baseline.findOne({ ...scope, isCalibrationComplete: true, calibrationEndDate: { $lte: start } })
      .sort({ calibrationEndDate: -1 })
      .lean(),
  ]);
  return scoreInput(rows, base, start, reportingMinimum(org.settings?.minTeamSize));
}
