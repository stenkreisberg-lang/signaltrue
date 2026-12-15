import { Receipt, migrate } from '../../models/workDesign.js';
import Organization, { ACTIVE_ORG_FILTER } from '../../models/organizationModel.js';
import { policy } from './policy.js';
import { fingerprint } from './metrics.js';
export async function recordCollection(orgId, start, end, reads, sources) {
  const config = policy(orgId);
  if (
    !reads ||
    !config ||
    !(+start >= Date.parse(config.from) && +start < +end && +end <= Date.parse(config.until))
  )
    return;
  try {
    const org = await Organization.findOne({ _id: orgId, ...ACTIVE_ORG_FILTER })
      .select('integrations.microsoft.tenantId')
      .lean();
    const tenant = org?.integrations?.microsoft?.tenantId;
    if (!tenant) return;
    await migrate();
    const c = sources?.teams?.coverage;
    if (
      c?.teamsRead > 0 &&
      c.teamsRead === c.teamsDiscovered &&
      !c.teamsSkipped &&
      c.syncedUsers === c.attemptedUsers &&
      Object.values(c.errorCategories || {}).every((n) => !n)
    )
      reads.channel = reads.members;
    for (const source of ['calendar', 'teams', 'channel']) {
      if (
        !sources?.[source === 'calendar' ? 'outlook' : 'teams']?.success ||
        !reads[source]?.length
      )
        continue;
      const success = reads[source].map((id) => fingerprint([String(orgId), String(id)]));
      await Receipt.updateOne(
        { orgId, source, start, end },
        {
          $set: {
            at: new Date(),
            tenantHash: fingerprint(tenant),
            success,
            complete: true,
            expiresAt: new Date(Date.now() + 15 * 86400000),
          },
        },
        { upsert: true }
      );
    }
  } catch {
    console.warn('[work-design] Source coverage unavailable');
  }
}
