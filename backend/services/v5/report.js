import { resolveMinimumTeamSize } from '../../utils/privacyGate.js';
import { reportingMinimum } from '../../utils/reportingMinimum.js';
import { policy } from './policy.js';
import { present, snapshots } from './weekly.js';
import { version } from './metrics.js';
import { Finding } from '../../models/workDesign.js';
import Team from '../../models/team.js';
import { completedReportingWeek } from '../../utils/reportingPeriods.js';
const esc = (x) =>
  String(x ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export function renderReport(groups, role, locale = 'en', demo = false) {
  const et = locale === 'et',
    t = (en, ee) => (et ? ee : en);
  const label =
    role === 'manager'
      ? t('Team review', 'Tiimi nädalaülevaade')
      : role === 'hr'
        ? t('Weekly work design review', 'Töökorralduse nädalaülevaade')
        : t('Monthly leadership review', 'Juhtkonna kuuülevaade');
  const number = new Intl.NumberFormat(et ? 'et-EE' : 'en-GB', { maximumFractionDigits: 1 });
  const sections = groups
    .map((g) => {
      const selected = g.cards.filter((c) => !c.review?.unflagged).slice(0, 3);
      const rows = selected
        .map((c) => {
          const m = g.definitions[c.key],
            history = c.series.slice(-4),
            max = Math.max(...history.map((p) => p.value), 1);
          const fmt = (v) => number.format(v) + (m.unit === 'count' ? '' : ' ' + m.unit);
          const bars = history
            .map(
              (p) =>
                '<td width="25%" align="center" style="border:2px solid #fff;background:#edf5f4;color:#142e40;font-size:13px;padding:8px 0">' +
                '<table role="presentation" width="100%"><tr><td height="' +
                Math.max(1, Math.round((p.value / max) * 32)) +
                '" bgcolor="#18776f"></td></tr></table>' +
                fmt(p.value) +
                '<br>' +
                new Date(p.start).toLocaleDateString(et ? 'et-EE' : 'en-GB', {
                  day: 'numeric',
                  month: 'short',
                  timeZone: g.timezone || 'UTC',
                }) +
                '</td>'
            )
            .join('');
          const change =
            c.status === 'persistent'
              ? t('Repeated change', 'Korduv muutus')
              : c.status === 'change'
                ? t('Change observed', 'Täheldatud muutus')
                : c.status === 'stable'
                  ? t('No clear change', 'Selget muutust ei ilmnenud')
                  : t('Building a baseline', 'Võrdlusalus on kujunemas');
          return (
            '<h3>' +
            esc(m.name[et ? 'et' : 'en']) +
            ' · ' +
            fmt(c.value) +
            '</h3><p>' +
            change +
            (c.baseline
              ? ' · ' +
                t('median', 'mediaan') +
                ' ' +
                fmt(c.baseline.center) +
                ' (' +
                c.baseline.n +
                ' ' +
                t('weeks', 'nädalat') +
                ')'
              : '') +
            ' · ' +
            t('coverage', 'kaetus') +
            ' ' +
            number.format(c.quality.coverage) +
            '%</p><table role="presentation" width="100%"><tr>' +
            bars +
            '</tr></table>' +
            '<p>' +
            esc(m.definition[et ? 'et' : 'en']) +
            '</p>'
          );
        })
        .join('');
      const actions = g.cards
        .filter((c) => c.review?.action)
        .map(
          (c) =>
            '<p>' +
            esc(g.definitions[c.key].name[et ? 'et' : 'en']) +
            ' · ' +
            t('Review due', 'Järelhindamine') +
            ' ' +
            esc(c.review.action.review) +
            '</p>'
        )
        .join('');
      return (
        '<h2>' +
        esc(g.name || t('Organisation', 'Organisatsioon')) +
        '</h2><p>' +
        esc(g.start) +
        ' – ' +
        esc(g.end) +
        '</p>' +
        (role === 'manager'
          ? ''
          : '<p>' +
            t('Awaiting review', 'Ootab hinnangut') +
            ' ' +
            g.cards.filter((c) => c.review && !c.review.reviewed).length +
            ' · ' +
            t('Confirmed', 'Kinnitatud') +
            ' ' +
            g.cards.filter((c) => c.review?.independent === 'confirmed').length +
            ' · ' +
            t('Evaluations completed', 'Hindamisi lõpetatud') +
            ' ' +
            (g.completed || 0) +
            '</p>') +
        (role === 'leadership'
          ? '<p>' +
            t(
              'Four latest completed weeks. Review capacity and follow-up dates with each group.',
              'Viimased neli lõppenud nädalat. Vaadake iga rühmaga üle töömaht ja järelhindamise kuupäevad.'
            ) +
            '</p>'
          : '') +
        (rows ||
          '<p>' +
            t('No publishable observations.', 'Avaldamiseks ei ole piisavalt andmeid.') +
            '</p>') +
        (selected.some((c) => ['persistent', 'change'].includes(c.status) || c.condition)
          ? '<p>' +
            t(
              'Ask whether a deadline or new process changed the week. Check with the team before acting.',
              'Kas tähtaeg või uus töökorraldus mõjutas nädalat? Enne otsustamist küsi tiimilt selgitust.'
            ) +
            '</p>'
          : '') +
        actions
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="' +
    (et ? 'et' : 'en') +
    '"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="background:#fff;color:#152f43;font:16px/1.5 Arial,sans-serif;margin:0"><table width="100%" role="presentation" style="max-width:600px;margin:auto;background:#fff;color:#152f43"><tr><td style="padding:18px;word-break:normal"><strong style="color:#13665b">SignalTrue · ' +
    (demo ? t('EXAMPLE', 'NÄIDIS') : 'V5') +
    '</strong><h1 style="font-size:23px">' +
    label +
    '</h1>' +
    sections +
    '<p>' +
    t(
      'Stable patterns can still merit a discussion. Check workload, resources and expectations directly.',
      'Ka püsiv olukord võib vajada arutelu. Küsige töökoormuse, vahendite ja ootuste kohta.'
    ) +
    '</p><a style="color:#065e59" href="https://www.signaltrue.ai/' +
    (demo ? 'work-design-example' : 'app/work-design') +
    '">' +
    t('Review the evidence', 'Vaata tähelepanekuid') +
    '</a></td></tr></table></body></html>'
  );
}
export async function supplement(html, orgId, role, locale, timezone, teamIds, now = new Date()) {
  const config = policy(orgId);
  if (!config?.reports || (role === 'manager' && config.partition !== 'teams')) return html;
  try {
    config.floor = reportingMinimum(config.floor, await resolveMinimumTeamSize(orgId));
    const scopes =
      config.partition === 'organisation'
        ? [{ id: 'organisation' }]
        : (
            await Team.find({
              orgId,
              ...(role === 'manager' ? { _id: { $in: teamIds } } : {}),
              isActive: { $ne: false },
              analyticsEnabled: { $ne: false },
              'structure.source': 'hr',
              'structure.verifiedAt': { $ne: null },
            })
              .select('name')
              .lean()
          ).map((t) => ({ id: String(t._id), name: t.name }));
    const groups = [];
    for (const scope of scopes) {
      const weeks = await snapshots(orgId, scope.id);
      if (+weeks.at(-1)?.end !== +completedReportingWeek(now, timezone).periodEnd) continue;
      const records = await Finding.find({
        orgId,
        scope: scope.id,
        version,
        expiresAt: { $gt: now },
      })
        .sort({ opened: -1 })
        .lean();
      groups.push({ ...scope, ...present(weeks, records, config, role, now) });
    }
    if (!groups.length) return html;
    const section = renderReport(groups, role, locale)
      .split(/<body[^>]*>/)[1]
      .split('</body>')[0];
    return html.replace(/<\/body>/i, () => section + '</body>');
  } catch {
    console.warn('[work-design] Optional review unavailable');
    return html;
  }
}
