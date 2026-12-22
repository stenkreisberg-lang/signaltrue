import {restoreSample,persistSamples,savedWeeks,periodsToClose} from './closedMailWeeks.js';
import {workloadRoster} from './workloadRoster.js';
import { reportingMinimum } from '../utils/reportingMinimum.js';
import { privateCell } from './v5/policy.js';
import { MailCursor, MailItem } from '../models/outlookMail.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import Team from '../models/team.js';
import { mailboxId, mailOrgFields, mailTeamIds } from './outlookMailSync.js';
import { hash, mailActivation } from './outlookMailboxMetadata.js';
import { isOutsideWorkingHours } from './integrationMetricsService.js';
import { completedReportingWeek, rollingReportingWeeks } from '../utils/reportingPeriods.js';

export const mailLabels = {
  email_sent: ['Outlook · saadetud kirjad', 'Outlook · sent emails'],
  email_received: ['Outlook · saabunud kirjad', 'Outlook · received emails'],
  email_after_hours: ['Töövälisel ajal saadetud kirjade osakaal', 'After-hours share of sent mail'],
  email_weekend: ['Nädalavahetusel saadetud kirjad', 'Emails sent on weekends'],
  email_external: [
    'Välisaadressile saadetud kirjade osakaal',
    'Sent mail with external recipients',
  ],
  email_response_minutes: [
    'Outlook · esimese otsese vastuse mediaanaeg (kuni 7 päeva)',
    'Outlook · median time to first direct reply within 7 days',
  ],
  email_after_hours_count: [
    'Outlook · töövälisel ajal saadetud kirjad',
    'Outlook · emails sent after hours',
  ],
};
const id = (x) => String(x || '');
const round = (n) => Math.round(n * 10) / 10;
const share = (part, total) => (total ? round((part * 100) / total) : null);
const unique = (rows) => [...new Set(rows.map((r) => id(r.actorUserId)))].sort();
const replyWindow = 7 * 86400000;
function firstReplies(events) {
  const incoming = new Map(),
    earliest = new Map();
  for (const row of events) {
    if (!row.responseKey || row.eventType !== 'email_received') continue;
    const key = row.responseKey;
    // Two distinct incoming messages with the same index are ambiguous.
    if (!incoming.has(key)) incoming.set(key, row);
    else if (id(incoming.get(key)?._id) !== id(row._id)) incoming.set(key, null);
  }
  for (const row of events) {
    if (!row.responseKey || row.eventType !== 'email_sent') continue;
    const parent = incoming.get(row.responseKey);
    if (
      !parent ||
      id(row.actorUserId) !== id(parent.actorUserId) ||
      id(row.teamId) !== id(parent.teamId) ||
      !row.threadIdHash ||
      row.threadIdHash !== parent.threadIdHash ||
      row.messageIdHash === parent.messageIdHash
    )
      continue;
    const delay = row.timestamp - parent.timestamp;
    const existing = earliest.get(row.responseKey);
    if (delay > 0 && delay <= replyWindow && (!existing || delay < existing.delay))
      earliest.set(row.responseKey, { ...row, delay });
  }
  return [...earliest.values()];
}

export function mailEvidence({
  events,
  cursors,
  weeks,
  minimum,
  schedule = {},
  population,
  captureBasis = false,
  closed=new Map(),collect,
}) {
  minimum = reportingMinimum(minimum);
  const weekend = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone || 'UTC',
    weekday: 'short',
  });
  const replies = firstReplies(events);
  const keyScope='outlook-basis-v1';
  const samples = weeks.map(({ start, end }) => {
    const covered = cursors.filter(
      (c) => c.eligible && !c.failed && c.from && c.until && c.from <= start && c.until >= end
    );
    const owners = new Map(covered.map((c) => [id(c.actorUserId), id(c.teamId)]));
    const rows = [
      ...new Map(
        events
          .filter(
            (e) =>
              e.timestamp >= start &&
              e.timestamp < end &&
              owners.has(id(e.actorUserId)) &&
              owners.get(id(e.actorUserId)) === id(e.teamId)
          )
          .map((e) => [id(e._id), e])
      ).values(),
    ];
    const sent = rows.filter((e) => e.eventType === 'email_sent'),
      received = rows.filter((e) => e.eventType === 'email_received');
    const fullHistory = new Set(
      covered.filter((c) => +c.from <= +start - replyWindow).map((c) => id(c.actorUserId))
    );
    const matched = replies
      .filter(
        (r) =>
          r.timestamp >= start &&
          r.timestamp < end &&
          fullHistory.has(id(r.actorUserId)) &&
          owners.get(id(r.actorUserId)) === id(r.teamId)
      )
      .sort((a, b) => a.delay - b.delay);
    const mid = Math.floor(matched.length / 2);
    const median =
      matched.length && fullHistory.size === owners.size
        ? round((matched[mid].delay + matched[Math.floor((matched.length - 1) / 2)].delay) / 120000)
        : null;
    const late = sent.filter((e) => isOutsideWorkingHours(e.timestamp, schedule));
    const weekends = sent.filter((e) => ['Sat', 'Sun'].includes(weekend.format(e.timestamp)));
    const known = sent.filter((e) => typeof e.isExternal === 'boolean'),
      external = known.filter((e) => e.isExternal);
    // A measured zero requires a complete window. Never disclose a singleton
    // component next to its denominator, even as a percentage.
    function point(value, basis, subset) {
      const people = unique(basis);
      const privatePart = (part) => privateCell(part, minimum);
      const hidden =
        owners.size < minimum ||
        (Number.isFinite(population) && owners.size !== population) ||
        privatePart(basis) ||
        (subset && privatePart(basis.filter((e) => !subset.has(e))));
      return {
        value: hidden ? null : value,
        contributors: people.length,
        signature: hash(keyScope,JSON.stringify([[...owners].sort(), people, subset ? unique([...subset]) : []])),
      };
    }
    function part(value, base, subset) {
      const set = new Set(subset);
      if (privateCell(subset, minimum)) return point(null, base);
      return point(value, base, set);
    }
    const sample={
      start,
      end,
      email_sent: point(sent.length, sent),
      email_received: point(received.length, received),
      email_after_hours: part(share(late.length, sent.length), sent, late),
      email_after_hours_count: part(late.length, sent, late),
      email_response_minutes: point(median, matched),
      email_weekend: part(weekends.length, sent, weekends),
      email_external: part(
        known.length === sent.length ? share(external.length, known.length) : null,
        known,
        external
      ),
    };
    if(covered.length===cursors.length)collect?.push(sample);
    return covered.length===cursors.length?sample:restoreSample(sample,closed.get(+start));
  });
  return Object.keys(mailLabels).map((key) => {
    const current = samples.at(-1)[key],
      prior = samples.at(-2)?.[key];
    const comparable = (a, b) =>
      a?.value != null && b?.value != null && a.signature === b.signature;
    const previous = comparable(current, prior) ? prior.value : null;
    const baseline = samples.slice(-5, -1).map((s) => s[key]);
    const eight = samples.slice(-8).map((s) => s[key]);
    const average = (rows) => round(rows.reduce((sum, r) => sum + r.value, 0) / 4);
    return {
      key,
      ...(captureBasis && prior
        ? { basisKey: hash(key, current.signature), previousBasisKey: hash(key, prior.signature) }
        : {}),
      ...(eight.length === 8 && eight.every((p) => comparable(current, p))
        ? {
            comparison28: {
              previous: average(eight.slice(0, 4)),
              current: average(eight.slice(4)),
            },
          }
        : {}),
      unit:
        key === 'email_response_minutes'
          ? 'min'
          : ['email_after_hours', 'email_external'].includes(key)
            ? '%'
            : 'count',
      current: current.value,
      previous,
      baseline:
        baseline.length === 4 && baseline.every((b) => comparable(current, b))
          ? round(baseline.reduce((s, p) => s + p.value, 0) / 4)
          : null,
      population,
      contributors: current.value == null ? null : current.contributors,
      sources: current.value == null ? [] : ['Outlook Mail'],
      status:
        current.value == null
          ? 'unavailable'
          : previous == null
            ? 'different_coverage'
            : 'comparable',
      points: samples.slice(-4).map((s, i, all) => ({
        start: s.start,
        end: s.end,
        value: s[key].value,
        continuous: i > 0 && comparable(s[key], all[i - 1][key]),
      })),
    };
  });
}
export async function readMailSeries(
  orgId,
  { weeks, now = new Date(), teamId, memberIds, excludeManagers = false, captureBasis = false, close = false } = {}
) {
  if (!process.env.OUTLOOK_MAIL_METADATA_ORG_IDS) return [];
  try {
    const org = await Organization.findById(orgId).select(mailOrgFields).lean();
    if (!mailActivation(org)) return [];
    const schedule = org.settings || {},
      zone = schedule.timezone || 'UTC';
    weeks = weeks || rollingReportingWeeks(completedReportingWeek(now, zone).periodEnd, zone, 5);
    const tenantHash = hash(org.integrations.microsoft.tenantId);
    const managers = excludeManagers
      ? await Team.distinct('structure.managerUserId', {
          orgId,
          isActive: { $ne: false },
          'structure.source': 'hr',
          'structure.verifiedAt': { $ne: null },
        })
      : [];
    // Never use the number of successful requests as the denominator.
    // A missing eligible mailbox still withholds the entire week's totals.
    const teams = await mailTeamIds(orgId, teamId);
    if (!teams.length) return [];
    const users = await User.find({
      orgId,
      teamId: { $in: teams },
      accountStatus: { $in: ['active', 'pending'] },
      'externalIds.microsoftUserId': { $ne: null },
      _id: { $nin: managers, ...(memberIds ? { $in: memberIds } : {}) },
    })
      .select('_id teamId externalIds.microsoftUserId hrStructure.teamVerifiedAt')
      .lean();
    const minimum = reportingMinimum(schedule.minTeamSize);
    if (users.length < minimum) return [];
    const cursors = await MailCursor.find({
      orgId,
      tenantHash,
      _id: { $in: users.map((u) => mailboxId(org, u)) },
      eligible: true,
      checked: { $gt: new Date(Date.now() - 86400000) },
    }).lean();
    if (cursors.length !== users.length || cursors.some((c) => c.failed || !c.from || !c.until))
      return [];
    if (teamId) {
      const verified = new Map(users.map((u) => [id(u._id), u.hrStructure?.teamVerifiedAt]));
      for (const c of cursors)
        if (verified.get(id(c.actorUserId)) > c.from) c.from = verified.get(id(c.actorUserId));
    }
    // An incomplete week is withheld by mailEvidence. Do not fetch rows for
    // such weeks unless needed to establish direct replies in a complete one.
    if(mailActivation(org)===28){
      // A stale sync cursor must not attest to raw events already expired by TTL.
      const oldest=new Date(+now-28*86400000);
      for(const c of cursors)if(c.from<oldest)c.from=oldest;
    }
    const complete = weeks.filter(({ start, end }) =>
      cursors.every((c) => c.from <= start && c.until >= end)
    );
    if (!complete.length || complete.at(-1) !== weeks.at(-1)) return [];
    const scope={orgId,tenantHash,cursors,minimum,schedule,teamId,excludeManagers};
    const collect=[];
    const closed=mailActivation(org)===28 && !close ? await savedWeeks(scope,weeks,now):new Map();
    const start = +complete[0].start;
    const since = cursors.every((c) => +c.from <= start - replyWindow)
      ? start - replyWindow
      : start;
    const query = MailItem.find({
      orgId,
      tenantHash,
      ...(teamId ? { teamId } : {}),
      actorUserId: { $in: cursors.map((c) => c.actorUserId) },
      timestamp: { $gte: new Date(since), $lt: weeks.at(-1).end },
    })
      .select(
        'actorUserId teamId eventType timestamp isExternal responseKey threadIdHash messageIdHash'
      )
      .limit(100001)
      .maxTimeMS(8000)
      .lean()
      .cursor({ batchSize: 500 });
    const events = [];
    const actors = new Map(cursors.map((c) => [id(c.actorUserId), id(c.actorUserId)]));
    const teamsById = new Map(cursors.map((c) => [id(c.teamId), id(c.teamId)]));
    for await (const row of query) {
      if (events.length >= 100000) return [];
      const actor = actors.get(id(row.actorUserId));
      const team = teamsById.get(id(row.teamId));
      if (!actor || !team) continue;
      events.push({
        _id: row._id,
        actorUserId: actor,
        teamId: team,
        timestamp: row.timestamp,
        eventType: row.eventType,
        isExternal: row.isExternal,
        responseKey: row.responseKey,
        threadIdHash: row.responseKey ? row.threadIdHash : undefined,
        messageIdHash: row.responseKey ? row.messageIdHash : undefined,
      });
    }
    const metrics = mailEvidence({
      events,
      cursors,
      weeks,
      minimum,
      schedule,
      population: users.length,
      captureBasis,closed,collect,
    });
    if(close && mailActivation(org)===28)return await persistSamples(scope,collect,now);
    return metrics.some((m) => m.current != null) ? metrics : [];
  } catch {
    console.warn('[OutlookMail] Evidence unavailable. Calendar and messaging retained.');
    return [];
  }
}

// Called from the authorised collection cycle only. Reads the local store,
// never extends the Graph lookback or writes from dashboard previews.
export async function closeMailWeeks(org,now=new Date()) {
  if(mailActivation(org)!==28)return 0;
  const {weekly,monthly}=periodsToClose(now,org.settings?.timezone||'UTC');
  const {people,managerIds}=await workloadRoster(org._id);
  const everyone=people.map(u=>id(u._id));
  const minimum=reportingMinimum(org.settings?.minTeamSize);
  const scopes=[{memberIds:everyone}];
  const rest=everyone.filter(x=>!managerIds.has(x));
  if(managerIds.size>=minimum && rest.length>=minimum)
    scopes.push({memberIds:[...managerIds]},{memberIds:rest});
  for(const teamId of new Set(people.map(p=>id(p.teamId)).filter(Boolean))){
    const memberIds=people.filter(p=>id(p.teamId)===teamId && !managerIds.has(id(p._id))).map(p=>id(p._id));
    if(memberIds.length>=minimum)scopes.push({teamId,memberIds,excludeManagers:true});
  }
  let saved=0;
  for(const options of [...scopes.map(scope=>({...scope,weeks:weekly})),...(monthly.length?[{weeks:monthly}]:[])]){
    const count=await readMailSeries(org._id,{...options,now,close:true});
    if(Number.isInteger(count))saved+=count;
  }
  return saved;
}
