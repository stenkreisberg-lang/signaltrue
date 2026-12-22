import { completedReportingWeek } from '../utils/reportingPeriods.js';
import {accountAccess,accessFields} from './organisationAccess.js';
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
  approvedMailScope,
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
// A first pass should establish the most recent report week before older
// history. Keep every Graph request within the existing three-day page budget.
export function firstMailWindows(now, days, timezone) {
  const { periodStart } = completedReportingWeek(now, timezone);
  const from = Math.max(+periodStart, +now - days * DAY);
  const ranges = [];
  for (let b = +now; b > from; b -= 3 * DAY) ranges.push([Math.max(from, b - 3 * DAY), b]);
  return { ranges, from: new Date(from), until: now };
}

export async function probeMailbox(user, now, token, pages = graphPages) {
  const msId = user.externalIds.microsoftUserId;
  const url = new URL(
    'https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(msId) + '/messages'
  );
  url.searchParams.set('$select', 'sentDateTime');
  url.searchParams.set('$top', '1');
  url.searchParams.set(
    '$filter',
    'sentDateTime ge ' +
      new Date(+now - DAY).toISOString() +
      ' and sentDateTime lt ' +
      now.toISOString()
  );
  // Neither the timestamp nor the mailbox identity leaves the check.
  try {
    const ok = await pages(url.href, token, { probeOnly: true });
    return { status: ok === true ? 'probe_ok' : 'probe_unverified' };
  } catch (error) {
    return { status: 'probe_failed', code: Number(error.status) || 0 };
  }
}

export async function readDirectory(token) {
  return graphPages(
    'https://graph.microsoft.com/v1.0/users?$select=id,accountEnabled,userType,employeeType,mail,userPrincipalName,proxyAddresses&$top=250',
    token
  );
}
// Collection and weekly coverage must use the same team eligibility rules.
// Intersect any requested team with this tenant's active, enabled teams.
export const mailTeamIds = (orgId, teamId) =>
  Team.distinct('_id', {
    orgId,
    ...(teamId ? { _id: teamId } : {}),
    isActive: { $ne: false },
    analyticsEnabled: { $ne: false },
  });

export async function syncMailOrg(
  org,
  now = new Date(),
  { getToken = getMicrosoftAppToken, directory = readDirectory, pages = graphPages } = {}
) {
  const days = approvedMailScope(org);
  if (!days) return { status: 'disabled' };
  const orgId = org._id,
    tenant = org.integrations.microsoft.tenantId,
    tenantHash = hash(tenant);
  const token = await getToken(tenant);
  const roles = applicationRoles(token, tenant);
  if (!canCollectOutlookMail(true, roles) || !roles.includes('User.Read.All')) {
    if (days === 'probe') return { status: 'missing_permission' };
    await MailCursor.updateMany(
      { orgId, tenantHash, eligible: true },
      { $set: { eligible: false } }
    );
    return { status: 'missing_permission' };
  }
  const users = await User.find({
    orgId,
    accountStatus: { $in: ['active', 'pending'] },
    'externalIds.microsoftUserId': { $ne: null },
  })
    .select('_id teamId accountStatus email firstName lastName name externalIds.microsoftUserId')
    .lean();
  const activeTeams = new Set((await mailTeamIds(orgId)).map(String));
  const candidates = eligibleMailboxes(users, await directory(token), org.domain).filter((c) =>
    activeTeams.has(String(c.user.teamId))
  );
  if (days === 'probe') {
    if (!candidates.length) return { status: 'probe_no_eligible_mailbox' };
    return probeMailbox(candidates[0].user, now, token, pages);
  }
  const policy = await RetentionPolicy.findOne({ orgId }).select('rawEventRetentionDays').lean();
  const retention = Math.min(policy?.rawEventRetentionDays || 90, days);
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
      const { ranges, from, until } = cursor.eligible
        ? mailWindows(cursor, now, retention)
        : firstMailWindows(now, retention, org.settings?.timezone || 'UTC');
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
const lastClose=new Map();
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
        const org = await Organization.findById(id).select(mailOrgFields+' '+accessFields).lean();
        if(!accountAccess(org).canAccessFeatures)continue;
        const result = await syncMailOrg(org);
        console.info('[OutlookMail]', id, result);
        if(result.status==='ok' && approvedMailScope(org)===28 && Date.now()-(lastClose.get(id)||0)>6*3600000){
          const {closeMailWeeks}=await import('./outlookMailEvidence.js');
          const saved=await closeMailWeeks(org);
          if(saved>0)lastClose.set(id,Date.now());
          console.info('[OutlookMail] Closed aggregate weeks',saved);
        }
      } catch {
        console.warn('[OutlookMail] Metadata sync deferred', id);
      }
    }
  } finally {
    running = false;
  }
}
