import SavedBrief from '../models/workPatternBrief28.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import ManagerReportDelivery from '../models/managerReportDelivery.js';

// Only responses with a later, issued observation can be reported as measured.
// The records already carry the period, source, cohort and comparability checks.
export function weeklySummary(rows) {
  const started = rows.filter((r) => r?.status === 'started');
  const comparable = started.filter(
    (r) => Number.isFinite(r.before) && Number.isFinite(r.after) && typeof r.goalMet === 'boolean'
  );
  return {
    reviewed: started.length,
    measured: comparable.length,
    met: comparable.filter((r) => r.goalMet).length,
    skipped: rows.filter((r) => r?.status === 'skipped').length,
    unconfirmed: rows.filter((r) => r?.status === 'unconfirmed').length,
  };
}
export async function issuedOutcomes(orgId, start, end, minimum, teams) {
  const sentAt = { $gte: start, $lt: end };
  const ids = await WeeklyBriefDispatch.distinct('workPatternBriefId', {
    orgId,
    status: 'sent',
    sentAt,
    workPatternBriefId: { $ne: null },
  });
  const reports = ids.length
    ? await SavedBrief.find({
        _id: { $in: ids },
        orgId,
        'payload.groups.0.protectedMinimum': { $gte: minimum },
      })
        .select('payload.groups.followUp payload.groups.key')
        .lean()
    : [];
  const eligible = new Set(teams.map(String));
  const managerRows = await ManagerReportDelivery.find({
    orgId,
    status: { $in: ['sent', 'delivered'] },
    sentAt,
    'digestSnapshot.protectedMinimum': { $gte: minimum },
  })
    .select('managerUserId digestSnapshot.teams.teamId digestSnapshot.teams.weekly.groups.followUp')
    .lean();
  const managers = new Set(),
    followUps = [];
  for (const record of managerRows)
    for (const team of record.digestSnapshot?.teams || []) {
      const followUp = team.weekly?.groups?.[0]?.followUp;
      if (!eligible.has(String(team.teamId)) || !followUp) continue;
      managers.add(String(record.managerUserId));
      followUps.push(followUp);
    }
  const company = reports
    .map((r) => r.payload.groups.find((g) => g.key === 'organisation')?.followUp)
    .filter(Boolean);
  return {
    organisation: weeklySummary(company),
    ...(managers.size >= minimum ? { teams: weeklySummary(followUps) } : {}),
  };
}
