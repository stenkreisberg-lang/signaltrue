import { MailCursor, MailItem } from '../models/outlookMail.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import Team from '../models/team.js';
import { mailboxId, mailOrgFields } from './outlookMailSync.js';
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
};
const id = (x) => String(x || '');
const round = (n) => Math.round(n * 10) / 10;
const share = (part, total) => (total ? round((part * 100) / total) : null);
const unique = (rows) => [...new Set(rows.map((r) => id(r.actorUserId)))].sort();
export function mailEvidence({ events, cursors, weeks, minimum = 2, schedule = {}, population }) {
  minimum = Math.max(2, Number(minimum) || 2);
  const weekend = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone || 'UTC',
    weekday: 'short',
  });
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
              owners.get(id(e.actorUserId)) === id(e.teamId)
          )
          .map((e) => [id(e._id), e])
      ).values(),
    ];
    const sent = rows.filter((e) => e.eventType === 'email_sent'),
      received = rows.filter((e) => e.eventType === 'email_received');
    const late = sent.filter((e) => isOutsideWorkingHours(e.timestamp, schedule));
    const weekends = sent.filter((e) => ['Sat', 'Sun'].includes(weekend.format(e.timestamp)));
    const known = sent.filter((e) => typeof e.isExternal === 'boolean'),
      external = known.filter((e) => e.isExternal);
    // A measured zero requires a complete window. Never disclose a singleton
    // component next to its denominator, even as a percentage.
    function point(value, basis, subset) {
      const people = unique(basis);
      const privatePart = (part) => part.length > 0 && unique(part).length < minimum;
      const hidden =
        owners.size < minimum ||
        privatePart(basis) ||
        (subset && privatePart(basis.filter((e) => !subset.has(e))));
      return {
        value: hidden ? null : value,
        contributors: people.length,
        signature: JSON.stringify([[...owners].sort(), people, subset ? unique([...subset]) : []]),
      };
    }
    function part(value, base, subset) {
      const set = new Set(subset);
      if (subset.length && unique(subset).length < minimum) return point(null, base);
      return point(value, base, set);
    }
    return {
      start,
      end,
      email_sent: point(sent.length, sent),
      email_received: point(received.length, received),
      email_after_hours: part(share(late.length, sent.length), sent, late),
      email_weekend: part(weekends.length, sent, weekends),
      email_external: part(
        known.length === sent.length ? share(external.length, known.length) : null,
        known,
        external
      ),
    };
  });
  return Object.keys(mailLabels).map((key) => {
    const current = samples.at(-1)[key],
      prior = samples.at(-2)?.[key];
    const comparable = (a, b) =>
      a?.value != null && b?.value != null && a.signature === b.signature;
    const previous = comparable(current, prior) ? prior.value : null;
    const baseline = samples.slice(-5, -1).map((s) => s[key]);
    return {
      key,
      unit: ['email_after_hours', 'email_external'].includes(key) ? '%' : 'count',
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
  { weeks, now = new Date(), teamId, memberIds, excludeManagers = false } = {}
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
    const users = await User.find({
      orgId,
      ...(teamId ? { teamId } : {}),
      accountStatus: { $in: ['active', 'pending'] },
      'externalIds.microsoftUserId': { $ne: null },
      _id: { $nin: managers, ...(memberIds ? { $in: memberIds } : {}) },
    })
      .select('_id teamId externalIds.microsoftUserId hrStructure.teamVerifiedAt')
      .lean();
    const minimum = Math.max(2, schedule.minTeamSize || 2);
    if (users.length < minimum) return [];
    const cursors = await MailCursor.find({
      orgId,
      tenantHash,
      _id: { $in: users.map((u) => mailboxId(org, u)) },
      eligible: true,
      checked: { $gt: new Date(Date.now() - 86400000) },
    }).lean();
    if (cursors.length < minimum) return [];
    if (teamId) {
      const verified = new Map(users.map((u) => [id(u._id), u.hrStructure?.teamVerifiedAt]));
      for (const c of cursors)
        if (verified.get(id(c.actorUserId)) > c.from) c.from = verified.get(id(c.actorUserId));
    }
    const events = await MailItem.find({
      orgId,
      tenantHash,
      ...(teamId ? { teamId } : {}),
      actorUserId: { $in: cursors.map((c) => c.actorUserId) },
      timestamp: { $gte: weeks[0].start, $lt: weeks.at(-1).end },
    })
      .select('actorUserId teamId eventType timestamp isExternal')
      .limit(100001)
      .maxTimeMS(8000)
      .lean();
    if (events.length > 100000) return [];
    const metrics = mailEvidence({
      events,
      cursors,
      weeks,
      minimum,
      schedule,
      population: users.length,
    });
    return metrics.some((m) => m.current != null) ? metrics : [];
  } catch {
    console.warn('[OutlookMail] Evidence unavailable. Calendar and messaging retained.');
    return [];
  }
}
