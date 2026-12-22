import { getMicrosoftAppToken } from './tokenService.js';
import {
  graphPages,
  applicationRoles,
  MAIL_ROLE,
  hash,
  mailActivation,
} from './outlookMailboxMetadata.js';
import Organization from '../models/organizationModel.js';
import { mailOrgFields } from './outlookMailSync.js';
import { MailCursor } from '../models/outlookMail.js';
import WorkEvent from '../models/workEvent.js';
import User from '../models/user.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import { weeklyQACopyConfig } from './weeklyBriefDeliveryEnvelope.js';
import { currentReportRecipients } from './reportRecipients.js';

// Returns counts only. A missing directory record is not proof of guest status.
export async function inspectReportReadiness(orgId, start, end) {
  const org = await Organization.findById(orgId).select(mailOrgFields).lean();
  const copy = weeklyQACopyConfig();
  const last = await WeeklyBriefDispatch.findOne({ orgId, _id: /^weekly:/ })
    .sort({ periodStart: -1 })
    .select('status sentAt qaCopyStatus')
    .lean();
  const result = {
    qaConfigured: copy.enabled && copy.valid && copy.address === 'sten.kreisberg@signaltrue.ai',
    recipients: (await currentReportRecipients(orgId, {forDelivery:true})).length,
    previousDelivery: last?.status || 'none',
    previousCopy: last?.qaCopyStatus || 'unknown',
    mailEnabled: Boolean(mailActivation(org)),
    mailPermission: 'unverified',
  };
  const tenant = org?.integrations?.microsoft?.tenantId;
  if (!tenant || org.lifecycleStatus === 'retired') return result;
  // Only for the existing support preview. Consent alone is not evidence that
  // a complete week of mail has been collected. Never return mailbox identities.
  if (result.mailEnabled) {
    try {
      const base = {
        orgId,
        tenantHash: hash(tenant),
        eligible: true,
        checked: { $gt: new Date(Date.now() - 86400000) },
      };
      const [checked, complete] = await Promise.all([
        MailCursor.countDocuments(base).maxTimeMS(4000),
        MailCursor.countDocuments({
          ...base,
          failed: { $ne: true },
          from: { $lte: start },
          until: { $gte: end },
        }).maxTimeMS(4000),
      ]);
      result.mailCoverage = { checked, complete };
    } catch {
      result.mailCoverage = null;
    }
  }
  try {
    const token = await getMicrosoftAppToken(tenant);
    const roles = applicationRoles(token, tenant);
    if (!roles.length) return result;
    result.mailPermission = roles.includes(MAIL_ROLE) ? 'granted' : 'missing';
    if (!roles.includes('User.Read.All')) return result;
    const directory = await graphPages(
      'https://graph.microsoft.com/v1.0/users?$select=id,userType,accountEnabled&$top=250',
      token,
      { maxPages: 10 }
    );
    const byId = new Map(directory.map((u) => [u.id, u]));
    const roster = await User.distinct('externalIds.microsoftUserId', {
      orgId,
      accountStatus: { $in: ['active', 'pending'] },
      'externalIds.microsoftUserId': { $ne: null },
    });
    result.enabledMembers = roster.filter(
      (k) => byId.get(k)?.accountEnabled === true && byId.get(k)?.userType === 'Member'
    ).length;
    result.mapped = roster.length;
    const counts = await WorkEvent.aggregate([
      {
        $match: {
          orgId,
          source: 'microsoft-teams',
          eventType: 'message',
          actorUserId: null,
          timestamp: { $gte: start, $lt: end },
        },
      },
      { $group: { _id: '$metadata.microsoftUserId', n: { $sum: 1 } } },
    ]).option({ maxTimeMS: 6000 });
    const groups = { missingId: 0, guest: 0, disabled: 0, memberGap: 0, absent: 0, unknown: 0 };
    for (const { _id, n } of counts) {
      const u = byId.get(_id);
      const type = !_id
        ? 'missingId'
        : !u
          ? 'absent'
          : u.userType === 'Guest'
            ? 'guest'
            : u.accountEnabled === false
              ? 'disabled'
              : u.userType === 'Member' && u.accountEnabled === true
                ? 'memberGap'
                : 'unknown';
      groups[type] += n;
    }
    result.unmapped = groups;
  } catch {
    result.directoryCheck = 'unavailable';
  }
  return result;
}
