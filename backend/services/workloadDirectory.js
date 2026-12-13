import mongoose from 'mongoose';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import { getMicrosoftAppToken } from './tokenService.js';
import { applicationRoles, graphPages, hash } from './outlookMailboxMetadata.js';
import { classifyUserDirectoryRecord } from '../utils/employeeIdentity.js';

// This is evidence for aggregate analytics only. No account or role is edited.
// A complete directory read replaces the entire set atomically. Partial reads
// must never turn an outage into a departure or an empty report.
const schema = new mongoose.Schema(
  {
    _id: mongoose.Schema.Types.ObjectId,
    tenantHash: String,
    verifiedAt: Date,
    expiresAt: { type: Date, expires: 0 },
    members: [{ _id: false, userId: mongoose.Schema.Types.ObjectId, identity: String }],
    excluded: { disabled: Number, guest: Number, missing: Number, other: Number },
  },
  { versionKey: false, strict: 'throw' }
);
export const WorkloadDirectory =
  mongoose.models.WorkloadDirectory || mongoose.model('WorkloadDirectory', schema);
export const pilotDirectoryFields =
  'domain lifecycleStatus settings.rollingWorkPatternBriefEnabled settings.pilotWorkload.enabled integrations.microsoft.tenantId integrations.microsoft.applicationConsentTenantId integrations.microsoft.applicationConsentVerifiedAt integrations.microsoft.applicationConsentStatus';
export const usesDirectory = (org) =>
  org?.lifecycleStatus !== 'retired' &&
  !!org?.integrations?.microsoft?.tenantId &&
  !!(org.settings?.rollingWorkPatternBriefEnabled || org.settings?.pilotWorkload?.enabled);
const key = (tenantHash, u) => hash(tenantHash, u._id, u.externalIds?.microsoftUserId);

export function matchDirectory(org, users, directory) {
  const tenantHash = hash(org.integrations.microsoft.tenantId);
  const byId = new Map(directory.map((d) => [d.id, d]));
  const seen = new Set(),
    duplicates = new Set(),
    candidates = [];
  const excluded = { disabled: 0, guest: 0, missing: 0, other: 0 };
  for (const u of users) {
    const ms = u.externalIds?.microsoftUserId;
    if (!ms) continue;
    const d = byId.get(ms);
    if (!d) {
      excluded.missing++;
      continue;
    }
    if (d.userType === 'Guest') {
      excluded.guest++;
      continue;
    }
    if (d.accountEnabled === false) {
      excluded.disabled++;
      continue;
    }
    if (
      d.accountEnabled !== true ||
      d.userType !== 'Member' ||
      /service|resource|shared|former|external|guest/i.test(d.employeeType || '') ||
      !['active', 'pending'].includes(u.accountStatus) ||
      !classifyUserDirectoryRecord(u).ok ||
      (org.domain && !u.email?.toLowerCase().endsWith('@' + org.domain.toLowerCase()))
    ) {
      excluded.other++;
      continue;
    }
    const keys = ['ms:' + ms, 'mail:' + u.email.toLowerCase()];
    for (const k of keys) {
      if (seen.has(k)) duplicates.add(k);
      seen.add(k);
    }
    candidates.push({ u, keys });
  }
  const members = [];
  for (const { u, keys } of candidates) {
    if (keys.some((k) => duplicates.has(k))) {
      excluded.other++;
      continue;
    }
    members.push({ userId: u._id, identity: key(tenantHash, u) });
  }
  return { tenantHash, members, excluded };
}

export async function collectDirectory(
  org,
  { getToken = getMicrosoftAppToken, pages = graphPages } = {}
) {
  const ms = org.integrations.microsoft;
  if (
    !usesDirectory(org) ||
    !ms.applicationConsentVerifiedAt ||
    ms.applicationConsentStatus !== 'connected' ||
    ms.applicationConsentTenantId !== ms.tenantId
  )
    throw new Error('Unverified workload tenant');
  const token = await getToken(ms.tenantId);
  if (!applicationRoles(token, ms.tenantId).includes('User.Read.All'))
    throw new Error('Directory permission missing');
  const directory = await pages(
    'https://graph.microsoft.com/v1.0/users?$select=id,userType,accountEnabled,employeeType&$top=250',
    token,
    { maxPages: 20 }
  );
  if (!directory.length) throw new Error('Directory unavailable');
  const users = await User.find({
    orgId: org._id,
    accountStatus: { $in: ['active', 'pending'] },
    'externalIds.microsoftUserId': { $ne: null },
  })
    .select('externalIds.microsoftUserId accountStatus email firstName lastName name')
    .lean();
  const evidence = matchDirectory(org, users, directory);
  if (!evidence.members.length) throw new Error('No verified workload members');
  return { ...evidence, verifiedAt: new Date(), expiresAt: new Date(Date.now() + 24 * 3600000) };
}
export async function refreshDirectories() {
  try {
    const orgs = await Organization.find({
      lifecycleStatus: { $ne: 'retired' },
      'integrations.microsoft.applicationConsentStatus': 'connected',
      $or: [
        { 'settings.rollingWorkPatternBriefEnabled': true },
        { 'settings.pilotWorkload.enabled': true },
      ],
    })
      .select(pilotDirectoryFields)
      .lean();
    for (const org of orgs) {
      if (!usesDirectory(org)) continue;
      try {
        const proof = await collectDirectory(org);
        await WorkloadDirectory.updateOne({ _id: org._id }, { $set: proof }, { upsert: true });
        console.info(
          '[WorkloadDirectory] Verified',
          String(org._id),
          proof.members.length,
          proof.excluded
        );
      } catch {
        console.warn('[WorkloadDirectory] Refresh deferred', String(org._id));
      }
    }
  } catch {
    console.warn('[WorkloadDirectory] Refresh unavailable');
  }
}
export async function verifiedActors(org) {
  if (!usesDirectory(org)) return null;
  const tenantHash = hash(org.integrations.microsoft.tenantId);
  // An on-demand preview may read live directory evidence, never persist it.
  const saved = await WorkloadDirectory.findOne({
    _id: org._id,
    tenantHash,
    expiresAt: { $gt: new Date() },
  }).lean();
  const proof = saved || (await collectDirectory(org));
  const current = await User.find({
    orgId: org._id,
    accountStatus: { $in: ['active', 'pending'] },
    _id: { $in: proof.members.map((m) => m.userId) },
  })
    .select('externalIds.microsoftUserId')
    .lean();
  const keys = new Set(proof.members.map((m) => m.identity));
  return current.filter((u) => keys.has(key(tenantHash, u))).map((u) => u._id);
}
