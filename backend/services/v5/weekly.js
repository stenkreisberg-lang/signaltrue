import { reportingMinimum } from '../../utils/reportingMinimum.js';
import { Receipt, Weekly, Finding, migrate } from '../../models/workDesign.js';
import Organization, { ACTIVE_ORG_FILTER } from '../../models/organizationModel.js';
import Schedule from '../../models/controlReview/workingSchedule.js';
import Team from '../../models/team.js';
import WorkEvent from '../../models/workEvent.js';
import { MailCursor, MailItem } from '../../models/outlookMail.js';
import { mailActivation, hash } from '../outlookMailboxMetadata.js';
import { mailOrgFields, mailboxId } from '../outlookMailSync.js';
import { usesDirectory, pilotDirectoryFields } from '../workloadDirectory.js';
import { workloadRoster } from '../workloadRoster.js';
import { completedReportingWeek } from '../../utils/reportingPeriods.js';
import { policy } from './policy.js';
import { version, registry, fingerprint, measure } from './metrics.js';
import { compare, evaluate } from './review.js';
const day = 86400000;
export function local(date, timezone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(date);
}
export const pointsFor = (weeks, key) =>
  weeks.map(({ start, end, localStart, metrics }) => ({ start, end, localStart, ...metrics[key] }));
export function proofFor(receipts, start, end, people, orgId) {
  const result = {};
  for (const source of ['calendar', 'teams', 'channel']) {
    const rows = receipts
      .filter((r) => r.source === source && r.complete)
      .sort((a, b) => a.start - b.start);
    if (!rows.length) continue;
    const indexed = rows.map((r) => ({ ...r, ids: new Set(r.success) }));
    const success = people
      .filter((p) => {
        const user = fingerprint([String(orgId), p.id]);
        let until = +start;
        for (const r of indexed)
          if (+r.start <= until && +r.end > until && r.ids.has(user)) until = +r.end;
        return until >= +end;
      })
      .map((p) => p.id);
    result[source] = {
      success,
      scope: source,
      permission: true,
      complete: success.length > 0,
      at: new Date(Math.max(...rows.map((r) => +r.at))),
    };
  }
  return result;
}
async function bounded(query) {
  const rows = await query.limit(60001).maxTimeMS(10000).lean();
  if (rows.length > 60000) throw Error('Aggregate limit');
  return rows;
}
async function sourceData(org, week, people, options) {
  const orgId = org._id,
    { start, end } = week,
    tenant = org.integrations.microsoft.tenantId;
  const receipts = await Receipt.find({
    orgId,
    tenantHash: fingerprint(tenant),
    start: { $lt: end },
    end: { $gt: start },
    expiresAt: { $gt: new Date() },
  })
    .limit(500)
    .lean();
  const proof = proofFor(receipts, start, end, people, orgId);
  const actors = people.map((p) => p.id);
  const events = await bounded(
    WorkEvent.find({
      orgId,
      actorUserId: { $in: actors },
      source: { $in: ['microsoft-teams', 'microsoft-outlook'] },
      eventType: { $in: ['meeting', 'message'] },
      timestamp: { $gte: new Date(+start - 8 * 3600000), $lt: end },
    }).select(
      'actorUserId source externalId eventType timestamp metadata.eventSource metadata.messageType metadata.isBot metadata.automated metadata.isDeleted metadata.meetingInstanceIdHash metadata.meetingIdHash metadata.startTime metadata.endTime metadata.durationMinutes metadata.isAllDay metadata.isFreeCalendarEvent metadata.isCancelled metadata.attendeeCount metadata.attendeeResponseStatus metadata.isFocusBlock'
    )
  );
  for (const e of events) {
    e.stream =
      e.source === 'microsoft-outlook'
        ? 'calendar'
        : e.metadata?.eventSource === 'teams-chat'
          ? 'teams'
          : e.metadata?.eventSource === 'teams'
            ? 'channel'
            : null;
    if (e.metadata?.messageType && e.metadata.messageType !== 'message') e.stream = null;
  }
  if (options.mail === true && mailActivation(org)) {
    const tenantHash = hash(tenant);
    const cursors = await MailCursor.find({
      orgId,
      tenantHash,
      eligible: true,
      failed: { $ne: true },
      from: { $lte: start },
      until: { $gte: end },
      checked: { $gt: new Date(Date.now() - day) },
      _id: { $in: people.map((p) => mailboxId(org, p.user)) },
    })
      .select('actorUserId checked')
      .lean();
    const success = cursors.map((c) => String(c.actorUserId));
    if (success.length) {
      proof.mail = {
        permission: true,
        complete: true,
        scope: 'basic',
        success,
        at: new Date(Math.min(...cursors.map((c) => +c.checked))),
      };
      const mail = await bounded(
        MailItem.find({
          orgId,
          tenantHash,
          actorUserId: { $in: success },
          timestamp: { $gte: start, $lt: end },
        }).select('actorUserId messageIdHash timestamp eventType')
      );
      for (const m of mail) events.push({ ...m, stream: 'mail', externalId: m.messageIdHash });
    }
  }
  return { proof, events };
}
export function resolveSchedule(person, docs, { start, end, timezone }) {
  const matches = docs.filter((d) =>
    d.scope === 'PERSON'
      ? String(d.personId) === person.id
      : d.scope === 'TEAM'
        ? String(d.teamId) === person.team
        : d.scope === 'ORG'
  );
  const priority = { PERSON: 3, TEAM: 2, ORG: 1 };
  const match = matches.sort(
    (a, b) => priority[b.scope] - priority[a.scope] || b.effectiveFrom - a.effectiveFrom
  )[0];
  if (!match || match.effectiveFrom > start || (match.effectiveTo && match.effectiveTo < end))
    return { timezone };
  return {
    timezone: match.timezone,
    days: match.days?.map(({ dayOfWeek, startMinute, endMinute, working }) => ({
      dayOfWeek,
      startMinute,
      endMinute,
      working,
    })),
    flexible: match.flexible,
    publicHolidays: match.publicHolidays?.filter(
      (s) => s >= local(start, timezone) && s < local(end, timezone)
    ),
  };
}
export async function snapshots(orgId, scope) {
  return (
    await Weekly.find({ orgId, scope, version, expiresAt: { $gt: new Date() } })
      .sort({ end: -1 })
      .limit(32)
      .lean()
  ).reverse();
}
export async function observe(orgId, scope, weeks, options, now = new Date()) {
  const end = weeks.at(-1)?.end;
  if (!end) return;
  const existing = await Finding.find({ orgId, scope, version, expiresAt: { $gt: now } })
    .sort({ opened: -1 })
    .lean();
  for (const key of Object.keys(registry)) {
    const last = existing.find((c) => c.key === key);
    if (last && last.data.status === 'closed' && +end - new Date(last.data.closed) < 28 * day)
      continue;
    if (last && last.data.status !== 'closed' && !last.data.unflagged) continue;
    const result = compare(key, pointsFor(weeks, key), options);
    const unflagged = result.status === 'stable' && !result.condition;
    if (
      !result.baseline ||
      (!result.condition &&
        !['persistent', 'change'].includes(result.status) &&
        !(
          options.controlSample &&
          unflagged &&
          parseInt(fingerprint([String(orgId), scope, key, end]).slice(0, 4), 16) % 20 === 0
        ))
    )
      continue;
    if (last?.data.unflagged && unflagged) continue;
    const data = {
      status: result.status,
      key,
      baseline: result.baseline,
      evidence: result,
      unflagged,
      detected: now,
      reopened: Boolean(last),
      audit: [],
    };
    await Finding.updateOne(
      { orgId, version, scope, key, opened: end },
      { $setOnInsert: { data, revision: 0, expiresAt: new Date(+now + 365 * day) } },
      { upsert: true }
    );
  }
}
export async function processWeek(orgId, now = new Date()) {
  const options = policy(orgId);
  if (!options) return;
  const org = await Organization.findOne({ _id: orgId, ...ACTIVE_ORG_FILTER })
    .select(pilotDirectoryFields + ' settings.minTeamSize ' + mailOrgFields)
    .lean();
  if (!org || !usesDirectory(org) || !org.settings?.timezone) return;
  options.floor = reportingMinimum(options.floor, org.settings.minTeamSize);
  const timezone = org.settings.timezone,
    { periodStart: start, periodEnd: end } = completedReportingWeek(now, timezone);
  if (
    +now - end > 3 * day ||
    Date.parse(options.from) > +start ||
    !Number.isFinite(Date.parse(options.from))
  )
    return;
  await migrate();
  const week = {
    start,
    end,
    timezone,
    localStart: local(start, timezone),
    floor: options.floor,
    threshold: options.coverage,
  };
  const teams =
    options.partition === 'organisation'
      ? ['organisation']
      : (
          await Team.distinct('_id', {
            orgId,
            isActive: { $ne: false },
            analyticsEnabled: { $ne: false },
            'structure.source': 'hr',
            'structure.verifiedAt': { $ne: null },
          })
        ).map(String);
  const done = await Weekly.distinct('scope', { orgId, version, end });
  if (teams.every((t) => done.includes(t))) return;
  const { people, managerIds } = await workloadRoster(orgId, org);
  const docs = await Schedule.find({
    tenantId: orgId,
    effectiveFrom: { $lt: end },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gt: start } }],
  }).lean();
  const roster = people.map((user) => {
    const p = { user, id: String(user._id), team: String(user.teamId) };
    return { ...p, schedule: resolveSchedule(p, docs, week) };
  });
  const { events, proof } = await sourceData(org, week, roster, options);
  if (!Object.values(proof).some((p) => p.complete) && +now - end < 2 * day) return;
  for (const scope of teams) {
    if (done.includes(scope)) continue;
    const group =
      scope === 'organisation'
        ? roster
        : roster.filter((p) => scope === p.team && !managerIds.has(p.id));
    const metrics = measure({ week, people: group, events, proof, options, now });
    const weeks = await snapshots(orgId, scope);
    await observe(orgId, scope, [...weeks, { ...week, metrics }], options, now);
    await Weekly.updateOne(
      { orgId, scope, version, end },
      { $setOnInsert: { ...week, metrics, expiresAt: new Date(+end + 275 * day) } },
      { upsert: true }
    );
  }
}
export async function runWeekly() {
  let ids;
  try {
    ids = Object.keys(JSON.parse(process.env.WORK_DESIGN_V5 || '{}'));
  } catch {
    return;
  }
  for (const id of ids)
    if (/^[a-f0-9]{24}$/.test(id)) {
      try {
        await processWeek(id);
      } catch {
        console.warn('[work-design] Week incomplete. Retry pending.');
      }
    }
}
export function present(weeks, records, options, role, now = new Date()) {
  const definitions = {},
    cards = [],
    quality = {};
  const current = weeks.at(-1);
  for (const [key, m] of Object.entries(registry)) {
    const points = pointsFor(weeks, key),
      f = records.find(
        (c) => c.key === key && c.data.status !== 'closed' && (!c.data.unflagged || role === 'hr')
      );
    const state = compare(key, points, options, f?.data.baseline);
    if (
      (current?.floor && current.floor < options.floor) ||
      (current?.threshold && current.threshold < options.coverage)
    ) {
      quality[key] = { reason: 'protected' };
      continue;
    }
    quality[key] = state.quality;
    if (state.invalid || state.value == null) continue;
    const { cohort: _cohort, ...basis } = state.baseline || {};
    definitions[key] = { ...m, minimum: options.floor, coverage: options.coverage };
    let review = null;
    if (f) {
      const { status, action, consultation, independent, feedback, unflagged } = f.data;
      const evaluation = evaluate(f.data, points, now);
      review = {
        id: String(f._id),
        revision: f.revision,
        status:
          status === 'action' && evaluation?.two.result !== 'insufficient'
            ? 'evaluating'
            : ['change', 'persistent'].includes(status)
              ? state.status
              : status,
        action: action
          ? {
              template: action.template,
              owner: action.owner,
              start: action.start,
              review: action.review,
              direction: action.direction,
            }
          : null,
        consultation,
        independent: independent?.conclusion,
        reviewed: !!feedback,
        evaluation,
        unflagged,
      };
    }
    cards.push({ ...state, baseline: state.baseline ? basis : null, review });
  }
  const priority = (c) =>
    c.review?.evaluation?.due
      ? 0
      : c.review?.action
        ? 1
        : c.status === 'persistent' || c.condition
          ? 2
          : c.status === 'change'
            ? 3
            : c.review
              ? 4
              : 5;
  cards.sort((a, b) => priority(a) - priority(b));
  const sources = new Set();
  for (let i = 0; i < Math.min(3, cards.length); i++) {
    const j = cards.findIndex(
      (c, n) => n >= i && priority(c) === priority(cards[i]) && !sources.has(registry[c.key].source)
    );
    if (j > i) cards.splice(i, 0, ...cards.splice(j, 1));
    sources.add(registry[cards[i].key].source);
  }
  return {
    version,
    role,
    timezone: current?.timezone,
    completed: records.filter(
      (r) =>
        r.data.action?.outcome &&
        r.data.status === 'closed' &&
        r.data.baseline.cohort === current?.metrics[r.key]?.cohort
    ).length,
    definitions,
    quality,
    cards,
    start: current?.localStart,
    end: current ? local(new Date(+new Date(current.end) - 1), current.timezone) : null,
    gap: options.gap ?? 5,
    block: options.block ?? 60,
    threshold: options.coverage * 100,
  };
}
