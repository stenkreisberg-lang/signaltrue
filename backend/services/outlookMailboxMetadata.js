import { createHash } from 'node:crypto';
import { classifyUserDirectoryRecord } from '../utils/employeeIdentity.js';

export const hash = (...parts) =>
  createHash('sha256')
    .update(JSON.stringify(parts.map(String)))
    .digest('hex');
const norm = (x) =>
  String(x || '')
    .trim()
    .toLowerCase();
export const MAIL_ROLE = 'Mail.ReadBasic.All';
export const canCollectOutlookMail = (enabled, roles) =>
  enabled === true && Array.isArray(roles) && roles.includes(MAIL_ROLE);
export function mailActivation(org, config) {
  const scope = approvedMailScope(org, config);
  return scope === 'probe' ? 0 : scope;
}

export function approvedMailScope(org, config = process.env.OUTLOOK_MAIL_METADATA_ORG_IDS) {
  const ms = org?.integrations?.microsoft;
  // Bind each approval to the tenant, so reconnecting to another tenant never
  // transfers consent. The third field is the approved lookback, in days.
  if (
    !org?.domain ||
    org.lifecycleStatus === 'retired' ||
    org.isActive === false ||
    !ms?.tenantId ||
    ms.applicationConsentStatus !== 'connected' ||
    !ms.applicationConsentVerifiedAt ||
    ms.applicationConsentTenantId !== ms.tenantId ||
    !['both', 'outlook'].includes(ms.scope)
  )
    return 0;
  const pair = String(org._id) + ':' + ms.tenantId + ':';
  const entries = String(config || '')
    .split(',')
    .map((s) => s.trim());
  // A scoped access check never enables storage, reporting, or backfill.
  if (entries.includes(pair + 'probe')) return 'probe';
  return entries.includes(pair + '90') ? 90 : entries.includes(pair + '28') ? 28 : 0;
}
export function applicationRoles(
  token,
  tenant,
  app = process.env.MS_APP_CLIENT_ID,
  now = Date.now()
) {
  try {
    // Only for tokens obtained by the server's client credentials flow. Graph
    // is the authority for effective mailbox access, including Exchange scoping.
    const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    if (
      !app ||
      !tenant ||
      c.tid !== tenant ||
      (c.appid || c.azp) !== app ||
      c.scp ||
      !(c.exp * 1000 > now) ||
      ![
        'https://graph.microsoft.com',
        'https://graph.microsoft.com/',
        '00000003-0000-0000-c000-000000000000',
      ].includes(c.aud)
    )
      return [];
    return Array.isArray(c.roles) ? c.roles : [];
  } catch {
    return [];
  }
}
export function eligibleMailboxes(users, directory, domain) {
  const byId = new Map(directory.map((d) => [d.id, d]));
  const seen = new Set(),
    duplicates = new Set();
  const candidates = [];
  for (const user of users) {
    const msId = user.externalIds?.microsoftUserId;
    const entry = byId.get(msId);
    if (
      !['active', 'pending'].includes(user.accountStatus) ||
      !entry ||
      !user.teamId ||
      entry.userType !== 'Member' ||
      entry.accountEnabled !== true ||
      /service|shared|resource|guest|external|former/i.test(entry.employeeType || '')
    )
      continue;
    const addresses = [
      entry.mail,
      entry.userPrincipalName,
      ...(entry.proxyAddresses || []).filter((s) => /^smtp:/i.test(s)).map((s) => s.slice(5)),
    ]
      .map(norm)
      .filter(Boolean);
    if (
      !addresses.includes(norm(user.email)) ||
      !norm(domain) ||
      norm(user.email).split('@')[1] !== norm(domain)
    )
      continue;
    const candidate = classifyUserDirectoryRecord(user);
    if (!candidate.ok) continue;
    const keys = [
      'id:' + msId,
      'address:' + norm(user.email),
      'name:' + norm(candidate.firstName) + ' ' + norm(candidate.lastName),
    ];
    for (const key of keys) {
      if (seen.has(key)) duplicates.add(key);
      seen.add(key);
    }
    candidates.push({ user, addresses, keys });
  }
  return candidates.filter((c) => !c.keys.some((k) => duplicates.has(k)));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function graphPages(
  initial,
  token,
  { request = fetch, sleep = wait, maxPages = 30, probeOnly = false } = {}
) {
  const first = new URL(initial),
    rows = [],
    seen = new Set();
  let next = initial;
  while (next) {
    const url = new URL(next);
    if (
      url.origin !== 'https://graph.microsoft.com' ||
      url.pathname !== first.pathname ||
      url.username ||
      url.password ||
      url.searchParams.get('$select') !== first.searchParams.get('$select') ||
      url.searchParams.has('$expand') ||
      seen.size >= maxPages ||
      seen.has(next)
    )
      throw new Error('Invalid or incomplete Graph page chain');
    seen.add(next);
    let response;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        response = await request(next, {
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + token, Prefer: 'IdType="ImmutableId"' },
          signal: globalThis.AbortSignal.timeout(12000),
        });
      } catch {
        response = null;
      }
      if (response?.ok) break;
      const code = response?.status || 0;
      const retry = response?.headers?.get?.('retry-after');
      const delay = retry
        ? /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : Date.parse(retry) - Date.now()
        : 500 * 2 ** attempt;
      if (
        attempt === 3 ||
        !Number.isFinite(delay) ||
        delay > 30000 ||
        (code && code !== 429 && code !== 408 && code < 500)
      ) {
        const err = new Error('Graph metadata unavailable');
        err.retryMs = Number.isFinite(delay) ? Math.max(delay, 60000) : 300000;
        err.status = code;
        throw err;
      }
      await sleep(Math.max(100, delay));
    }
    const page = await response.json();
    if (!Array.isArray(page.value)) throw new Error('Invalid metadata response');
    if (probeOnly) return true;
    rows.push(...page.value);
    next = page['@odata.nextLink'];
  }
  return rows;
}

// MS-OXOMSG 2.2.1.3: each response appends a five-byte level to the
// 22-byte index header. A conversation ID alone does not establish a reply.
// Keep only a mailbox-bound digest, never the address or binary index.
function responseLink(m, sent, peer, scope) {
  const index = m.conversationIndex;
  if (!m.conversationId || !peer || typeof index !== 'string' || index.length > 2048) return {};
  const bytes = Buffer.from(index, 'base64');
  if (
    bytes.toString('base64') !== index ||
    bytes[0] !== 1 ||
    bytes.length < (sent ? 27 : 22) ||
    (bytes.length - 22) % 5 !== 0
  )
    return {};
  const parent = sent ? bytes.subarray(0, -5) : bytes;
  return { responseKey: hash(...scope, m.conversationId, parent.toString('base64'), peer) };
}

export async function collectOutlookMailboxMetadata({
  orgId,
  tenantHash,
  user,
  addresses,
  domain,
  since,
  until,
  fetchCollection,
}) {
  const msId = user.externalIds?.microsoftUserId;
  if (!msId || !addresses?.length || !(since < until))
    throw new Error('Mailbox identity or window unavailable');
  const owner = new Set(addresses.map(norm)),
    output = new Map();
  const address = (p) => norm(p?.emailAddress?.address);
  // Mailbox-wide listing includes archives, rules, custom folders and moved
  // sent items. Do not select subject, headers, body, preview or attachments.
  for (const field of ['sentDateTime', 'receivedDateTime']) {
    const sent = field === 'sentDateTime';
    const url = new URL(
      'https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(msId) + '/messages'
    );
    url.searchParams.set(
      '$select',
      'id,internetMessageId,conversationId,conversationIndex,isDraft,from,sender,' +
        field +
        (sent ? ',toRecipients,ccRecipients' : '')
    );
    url.searchParams.set(
      '$filter',
      field + ' ge ' + since.toISOString() + ' and ' + field + ' lt ' + until.toISOString()
    );
    url.searchParams.set('$top', '100');
    let rows;
    try {
      rows = await fetchCollection(url.href);
    } catch (error) {
      // A server rejecting the optional index must not disable volume metrics.
      if (error.status !== 400) throw error;
      url.searchParams.set(
        '$select',
        url.searchParams.get('$select').replace('conversationIndex,', '')
      );
      rows = await fetchCollection(url.href);
    }
    for (const m of rows) {
      const timestamp = new Date(m[field]),
        from = address(m.from),
        sender = address(m.sender) || from;
      if (
        m.isDraft !== false ||
        !m.id ||
        !from ||
        !sender ||
        !(timestamp >= since && timestamp < until)
      )
        continue;
      // Do not infer the employee behind delegated or ambiguous self-sends.
      if (owner.has(from) !== owner.has(sender) || sent !== owner.has(sender)) continue;
      const peers = sent
        ? [...(m.toRecipients || []), ...(m.ccRecipients || [])].map(address)
        : [from];
      const valid = peers.length && peers.every((a) => /^[^@]+@[^@]+$/.test(a));
      const eventType = sent ? 'email_sent' : 'email_received';
      const messageIdHash = hash(orgId, tenantHash, user._id, m.internetMessageId || m.id);
      const id = hash(messageIdHash, eventType);
      if (!output.has(id))
        output.set(id, {
          _id: id,
          orgId,
          tenantHash,
          actorUserId: user._id,
          teamId: user.teamId,
          eventType,
          timestamp,
          messageIdHash,
          ...(valid &&
          peers.length === 1 &&
          !owner.has(peers[0]) &&
          sender === from &&
          (!sent || m.toRecipients?.length === 1)
            ? responseLink(m, sent, peers[0], [orgId, tenantHash, user._id])
            : {}),
          ...(m.conversationId
            ? { threadIdHash: hash(orgId, tenantHash, user._id, m.conversationId) }
            : {}),
          ...(valid && domain
            ? { isExternal: peers.some((a) => a.split('@')[1] !== norm(domain)) }
            : {}),
        });
    }
  }
  return [...output.values()];
}
