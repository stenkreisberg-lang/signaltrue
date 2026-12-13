import RetentionPolicy from '../models/retentionPolicy.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import Team from '../models/team.js';
import { MailCursor, MailItem } from '../models/outlookMail.js';
import { getMicrosoftAppToken } from './tokenService.js';
import {
  applicationRoles,
  canCollectOutlookMail,
  collectOutlookMailboxMetadata,
  eligibleMailboxes,
  graphPages,
  hash,
  mailActivation,
} from './outlookMailboxMetadata.js';

const DAY = 86400000;
export const mailOrgFields =
  'domain lifecycleStatus isActive settings.timezone settings.workdayStart settings.workdayEnd settings.minTeamSize integrations.microsoft.tenantId integrations.microsoft.scope integrations.microsoft.applicationConsentTenantId integrations.microsoft.applicationConsentStatus integrations.microsoft.applicationConsentVerifiedAt';
export const mailboxId = (org, user) =>
  hash(
    org._id,
    org.integrations.microsoft.tenantId,
    user._id,
    user.externalIds.microsoftUserId,
    user.teamId
  );
export function mailWindows(cursor, now, days) {
  const earliest = +now - days * DAY;
  const from = cursor?.from && +cursor.until > earliest ? +cursor.from : +now;
  const until = from === +now ? +now : Math.min(+now, +cursor.until + 3 * DAY);
  const ranges = [];
  if (from > earliest) ranges.push([Math.max(earliest, from - 3 * DAY), from]);
  if (from !== +now && +cursor.until < until)
    ranges.push([Math.max(earliest, +cursor.until - 3600000), until]);
  return { from: new Date(Math.max(earliest, from - 3 * DAY)), until: new Date(until), ranges };
}
export async function readDirectory(token) {
  return graphPages(
    'https://graph.microsoft.com/v1.0/users?$select=id,accountEnabled,userType,employeeType,mail,userPrincipalName,proxyAddresses&$top=250',
    token
  );
}
export async function syncMailOrg(
  org,
  now = new Date(),
  { getToken = getMicrosoftAppToken, directory = readDirectory, pages = graphPages } = {}
) {
  const days = mailActivation(org);
  if (!days) return { status: 'disabled' };
  const orgId = org._id,
    tenant = org.integrations.microsoft.tenantId,
    tenantHash = hash(tenant);
  const token = await getToken(tenant);
  const roles = applicationRoles(token, tenant);
  if (!canCollectOutlookMail(true, roles) || !roles.includes('User.Read.All')) {
    await MailCursor.updateMany(
      { orgId, tenantHash, eligible: true },
      { $set: { eligible: false } }
    );
    return { status: 'missing_permission' };
  }
  const policy = await RetentionPolicy.findOne({ orgId }).select('rawEventRetentionDays').lean();
  const retention = Math.min(policy?.rawEventRetentionDays || 90, days);
  const users = await User.find({
    orgId,
    accountStatus: { $in: ['active', 'pending'] },
    'externalIds.microsoftUserId': { $ne: null },
  })
    .select('_id teamId accountStatus email firstName lastName name externalIds.microsoftUserId')
    .lean();
  const activeTeams = new Set(
    (
      await Team.distinct('_id', {
        orgId,
        isActive: { $ne: false },
        analyticsEnabled: { $ne: false },
      })
    ).map(String)
  );
  const candidates = eligibleMailboxes(users, await directory(token), org.domain).filter((c) =>
    activeTeams.has(String(c.user.teamId))
  );
  const keys = candidates.map(({ user }) => mailboxId(org, user));
  await MailCursor.updateMany(
    { orgId, tenantHash, _id: { $nin: keys }, eligible: true },
    { $set: { eligible: false } }
  );
  const previous = new Map(
    (await MailCursor.find({ orgId, tenantHash, _id: { $in: keys } }).lean()).map((c) => [c._id, c])
  );
  const attempted = (c) => +previous.get(mailboxId(org, c.user))?.attempt || 0;
  let success = 0,
    failed = 0;
  // One mailbox at a time. A failed page or write leaves the old watermark in
  // place. Replaying a range is safe even if a process died in a bulk write.
  for (const { user, addresses } of candidates.sort((a, b) => attempted(a) - attempted(b))) {
    if (success + failed >= 8) break;
    const _id = mailboxId(org, user),
      prior = previous.get(_id);
    if (prior?.lease > now) continue;
    const ticket = new Date();
    let cursor;
    try {
      cursor = await MailCursor.findOneAndUpdate(
        { _id, $or: [{ lease: { $lte: now } }, { lease: null }] },
        {
          $set: {
            orgId,
            tenantHash,
            actorUserId: user._id,
            teamId: user.teamId,
            attempt: ticket,
            lease: new Date(+ticket + 600000),
          },
        },
        { upsert: true, returnDocument: 'after' }
      ).lean();
    } catch (e) {
      if (e.code === 11000) continue;
      throw e;
    }
    try {
      const { ranges, from, until } = mailWindows(cursor.eligible ? cursor : null, now, retention);
      for (const [a, b] of ranges) {
        const events = await collectOutlookMailboxMetadata({
          orgId,
          tenantHash,
          user,
          addresses,
          domain: org.domain,
          since: new Date(a),
          until: new Date(b),
          fetchCollection: (url) => pages(url, token),
        });
        for (let i = 0; i < events.length; i += 100) {
          const rows = events.slice(i, i + 100).map((e) => ({
            updateOne: {
              filter: { _id: e._id, orgId },
              update: {
                $setOnInsert: { ...e, expiresAt: new Date(+e.timestamp + retention * DAY) },
              },
              upsert: true,
            },
          }));
          await MailItem.bulkWrite(rows, { ordered: true });
        }
      }
      await MailCursor.updateOne(
        { _id, attempt: ticket },
        { $set: { from, until, checked: now, lease: null, failed: false, eligible: true } }
      );
      success++;
    } catch (e) {
      failed++;
      await MailCursor.updateOne(
        { _id, attempt: ticket },
        { $set: { failed: true, lease: new Date(Date.now() + (e.retryMs || 300000)) } }
      );
      if (e.status === 429 || e.status === 401) break;
    }
  }
  return { status: failed ? 'partial' : 'ok', eligible: candidates.length, success, failed };
}
let running = false;
export async function syncApprovedMail() {
  const ids = String(process.env.OUTLOOK_MAIL_METADATA_ORG_IDS || '')
    .split(',')
    .map((p) => p.trim().split(':')[0])
    .filter((id) => /^[a-f0-9]{24}$/i.test(id));
  if (running || !ids.length) return;
  running = true;
  try {
    for (const id of new Set(ids)) {
      try {
        const org = await Organization.findById(id).select(mailOrgFields).lean();
        const result = await syncMailOrg(org);
        console.info('[OutlookMail]', id, result);
      } catch {
        console.warn('[OutlookMail] Metadata sync deferred', id);
      }
    }
  } finally {
    running = false;
  }
}
