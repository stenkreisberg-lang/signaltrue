import Team from '../models/team.js';
import ManagerAssignment from '../models/managerAssignment.js';
import { workloadRoster } from './workloadRoster.js';
import { pilotWorkloadConfig } from './pilotWorkloadService.js';
import { buildAssignedWeeklyReport, rollingBriefOrg } from './workPatternBrief28.js';

const id = (value) => String(value?._id || value || '');
const verified = (team) =>
  team.structure?.source === 'hr' && team.structure.verifiedAt && team.structure.managerUserId;

// A disabled executive's own team is an appointment only. It never supplies data.
// HR must explicitly select an eligible department before sending a paired invitation.
export async function leadershipDirectory(orgId, config) {
  const pilot = config || (await pilotWorkloadConfig(orgId));
  if (!pilot?.executiveUserId) return null;
  const org = await rollingBriefOrg(orgId);
  if (!org) return null;
  const teams = await Team.find({ orgId, isActive: { $ne: false } })
    .select('name analyticsEnabled operationalTeamEligible structure')
    .lean();
  const viewer = pilot.executiveUserId;
  const anchors = teams.filter(
    (t) => t.analyticsEnabled === false && verified(t) && id(t.structure.managerUserId) === viewer
  );
  if (anchors.length !== 1) return null;
  const { people, managerIds } = await workloadRoster(orgId, org);
  if (!people.some((p) => id(p) === viewer)) return null;
  const enabled = teams.filter(
    (t) => t.analyticsEnabled === true && t.operationalTeamEligible === true
  );
  const heads = new Set(
    enabled
      .filter(verified)
      .map((t) => id(t.structure.managerUserId))
      .filter((uid) => uid !== viewer && managerIds.has(uid))
  );
  const departments =
    heads.size < pilot.minimum
      ? []
      : enabled
          .filter(
            (t) =>
              !/^(general|unassigned|all employees|everyone)$/i.test(t.name.trim()) &&
              (!t.structure?.managerUserId ||
                (verified(t) && id(t.structure.managerUserId) === viewer)) &&
              people.filter(
                (p) => id(p.teamId) === id(t) && !managerIds.has(id(p)) && id(p) !== viewer
              ).length >= pilot.minimum
          )
          .map((t) => ({ id: id(t), name: t.name }));
  return { orgId: id(orgId), viewer, anchor: id(anchors[0]), heads, departments };
}

export function pairedScope(directory, assignment, target = assignment.reportTeamId) {
  if (
    !directory ||
    directory.orgId !== id(assignment.orgId) ||
    directory.viewer !== id(assignment.managerUserId) ||
    directory.anchor !== id(assignment.teamId)
  )
    return null;
  const department = directory.departments.find((t) => t.id === id(target));
  return department ? { department, heads: directory.heads } : null;
}

export async function approvedPair(assignment) {
  return pairedScope(await leadershipDirectory(assignment.orgId), assignment);
}

export const headsLabel = (locale) => (locale === 'et' ? 'Osakonnajuhid' : 'Department heads');
export const pairName = (scope, locale) => headsLabel(locale) + ' + ' + scope.department.name;

// Never fall back to a company-wide report for a pending, declined or revoked pair.
export async function executiveAccess(user, pilot) {
  if (!pilot || pilot.executiveUserId !== id(user)) return null;
  const assignments = await ManagerAssignment.find({
    orgId: user.orgId,
    managerUserId: user._id,
  }).lean();
  const directory = await leadershipDirectory(user.orgId, pilot);
  const paired = assignments.filter((a) => a.reportTeamId || id(a.teamId) === directory?.anchor);
  if (!paired.length) {
    // Standalone executive accounts predate the invitation workflow.
    // A linked appointment must never widen its scope if directory evidence disappears.
    return directory || assignments.length ? null : { company: true };
  }
  const assignment = paired.find(
    (a) =>
      a.status === 'active' &&
      a.acceptedAt &&
      !a.revokedAt &&
      (!a.expiresAt || a.expiresAt > new Date()) &&
      pairedScope(directory, a)
  );
  return assignment ? { assignment, scope: pairedScope(directory, assignment) } : null;
}

export async function pairedReports(assignment, scope, locale, now, previous) {
  const { orgId, managerUserId } = assignment;
  const reports = [];
  for (const section of ['heads', 'department']) {
    const index = previous?.digestSnapshot?.teams.findIndex(
      (t) =>
        id(t.assignmentId) === id(assignment) &&
        t.reportSection === section &&
        id(t.reportTeamId) === id(assignment.reportTeamId) &&
        +previous.sentAt >= +assignment.acceptedAt
    );
    const weekly = await buildAssignedWeeklyReport({
      orgId,
      managerUserId,
      teamId: scope.department.id,
      now,
      locale,
      departmentHeads: section === 'heads' ? scope.heads : undefined,
      prior: index >= 0 ? previous.digestSnapshot.teams[index].weekly : null,
      priorStatus: index >= 0 ? previous.decisions?.[String(index)]?.status : null,
    });
    reports.push({
      assignmentId: assignment._id,
      teamId: assignment.teamId,
      reportTeamId: assignment.reportTeamId,
      reportSection: section,
      teamName: section === 'heads' ? headsLabel(locale) : scope.department.name,
      weekly,
      findings: [],
      figures: [],
    });
  }
  return reports;
}
