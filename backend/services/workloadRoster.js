import { verifiedActors, pilotDirectoryFields } from './workloadDirectory.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import Team from '../models/team.js';
const asId = (id) => String(id || '');
export async function workloadRoster(orgId, suppliedOrg) {
  const org =
    suppliedOrg || (await Organization.findById(orgId).select(pilotDirectoryFields).lean());
  const domain = org?.domain;
  const members = await verifiedActors(org);
  const allow = members && new Set(members.map(asId));
  const [people, teams] = await Promise.all([
    User.find({ orgId, accountStatus: { $in: ['active', 'pending'] } })
      .select('_id teamId email role externalIds.microsoftUserId')
      .lean(),
    Team.find({
      orgId,
      isActive: { $ne: false },
      'structure.source': 'hr',
      'structure.verifiedAt': { $exists: true, $ne: null },
      'structure.managerUserId': { $exists: true, $ne: null },
    })
      .select('structure.managerUserId')
      .lean(),
  ]);
  const eligible = people.filter((p) =>
    allow
      ? allow.has(asId(p._id))
      : !domain ||
        !p.email ||
        String(p.email)
          .toLowerCase()
          .endsWith('@' + domain.toLowerCase())
  );
  const ids = new Set(eligible.map((p) => asId(p._id)));
  return {
    people: eligible,
    managerIds: new Set(
      teams.map((t) => asId(t.structure.managerUserId)).filter((id) => ids.has(id))
    ),
  };
}
