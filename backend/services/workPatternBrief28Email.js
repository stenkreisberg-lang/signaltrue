const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const labels = {
  meeting_hours: [
    'Koosolekutunnid kalendrikasutaja kohta',
    'Meeting hours per calendar contributor',
  ],
  focus_time: ['Vaba kalendriaeg kasutaja kohta', 'Available calendar time per contributor'],
  after_hours: ['Tööväliste sõnumite osakaal', 'Share of after-hours messages'],
};
export function renderWorkPatternBrief28Email(
  report,
  { appUrl = 'https://www.signaltrue.ai' } = {}
) {
  const et = report.locale === 'et';
  const t = (e, en) => (et ? e : en);
  const locale = et ? 'et-EE' : 'en-GB';
  const d = (date, year = false) =>
    new Date(date).toLocaleDateString(locale, {
      day: 'numeric',
      month: year ? 'long' : 'short',
      ...(year ? { year: 'numeric' } : {}),
      timeZone: report.timezone,
    });
  const fin = (end) => new Date(+new Date(end) - 1);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const fmt = (v, unit) =>
    Number.isFinite(v) ? number.format(v) + (unit === '%' ? '%' : ' h') : '—';
  const organization = report.groups[0];
  const review = organization.calendarReview;
  const status = (m) =>
    ({
      review: t('Vajab andmekontrolli', 'Needs data review'),
      unavailable: t('Andmeid pole piisavalt', 'Insufficient data'),
      different_coverage: t('Eelmine nädal ei ole võrreldav', 'Prior week is not comparable'),
    })[m.status];
  const cell = (content, extra = '') =>
    '<td style="padding:8px 4px;vertical-align:top;border-bottom:1px solid #dce7eb;' +
    extra +
    '">' +
    content +
    '</td>';
  // Plain HTML bars keep the four-point comparison readable even when an
  // email client strips images. Values and missing points remain explicit.
  const bar = (point, metric) => {
    if (!Number.isFinite(point.value)) return '';
    const max = Math.max(1, ...metric.points.map((item) => item.value).filter(Number.isFinite));
    const width = Math.max(2, Math.round((34 * point.value) / max));
    return (
      '<br><span aria-hidden="true" style="display:inline-block;height:3px;width:' +
      width +
      'px;background:' +
      (point.flagged ? '#aa762b' : '#236caa') +
      ';"></span>'
    );
  };
  const last = organization.metrics[0].points;
  const rows = organization.metrics
    .map(
      (m) =>
        '<tr>' +
        cell(
          '<strong>' +
            esc(labels[m.key][et ? 0 : 1]) +
            '</strong><br><span style="font-size:11px;color:#516773;">' +
            (m.sources.length
              ? esc(m.sources.join(' / ') + ' · ' + m.contributors + '/' + m.population)
              : '') +
            '</span>' +
            (m.baseline == null
              ? ''
              : '<br><span style="font-size:11px;color:#516773;">' +
                esc(t('Oma võrdlus: ', 'Own baseline: ') + fmt(m.baseline, m.unit)) +
                '</span>')
        ) +
        m.points
          .map((point, i) =>
            cell(
              '<span style="color:' +
                (point.flagged ? '#80500d' : '#182b38') +
                ';font-weight:' +
                (i === 3 ? 'bold' : 'normal') +
                ';">' +
                esc(fmt(point.value, m.unit)) +
                (point.flagged ? ' *' : '') +
                '</span>' +
                bar(point, m),
              'text-align:right;white-space:nowrap;'
            )
          )
          .join('') +
        '</tr>' +
        (status(m)
          ? '<tr><td colspan="5" style="padding:4px;color:' +
            (m.status === 'review' ? '#80500d' : '#516773') +
            ';font-size:11px;">' +
            esc(status(m)) +
            '</td></tr>'
          : '')
    )
    .join('');
  const next =
    organization.nextAction ||
    (review
      ? t(
          'Personalijuht kontrollib pikki kalendrikirjeid enne töökorralduse muutmist.',
          'HR should check long calendar entries before changing how teams work.'
        )
      : t(
          'Valige tiimiga üks võrreldav muutus, leppige kokku järgmine samm ja kontrollkuupäev.',
          'Pick one comparable change with the team and agree an action and review date.'
        ));
  const url = esc(
    appUrl.replace(/\/$/, '') + '/app/latest-brief?report=' + encodeURIComponent(report.id)
  );
  const html =
    '<!doctype html><html lang="' +
    (et ? 'et' : 'en') +
    '"><body style="margin:0;background:#f5f8fa;color:#182b38;font-family:Arial,sans-serif;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:12px 6px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;background:#fff;">' +
    '<tr><td style="padding:17px;background:#074257;color:white;"><strong>SIGNALTRUE</strong> · ' +
    esc(t('NÄDALAARUANNE', 'WEEKLY REPORT')) +
    '</td></tr>' +
    '<tr><td style="padding:16px;"><h1 style="font-size:22px;margin:0 0 8px;">' +
    esc(t('Viimased neli nädalat', 'Last four weeks')) +
    '</h1><p style="font-size:13px;margin:0 0 12px;">' +
    esc(report.orgName + ' · ' + d(report.periodStart) + ' – ' + d(fin(report.periodEnd), true)) +
    '<br>' +
    esc(
      t('Viimane nädal: ', 'Latest week: ') +
        d(report.latestWeekStart) +
        ' – ' +
        d(fin(report.periodEnd))
    ) +
    '</p>' +
    (review
      ? '<p style="background:#fff4db;color:#80500d;padding:11px;font-size:13px;"><strong>' +
        esc(t('Vajab andmekontrolli', 'Needs data review')) +
        '</strong><br>' +
        esc(
          t('Pikim arvesse läinud kalendrikirje: ', 'Longest recorded calendar entry: ') +
            Math.floor(review.longestMinutes / 60) +
            ' h ' +
            Math.round(review.longestMinutes % 60) +
            ' min.'
        ) +
        '</p>'
      : '') +
    '<table width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;">' +
    '<tr>' +
    cell(esc(t('Mõõdik', 'Metric'))) +
    last
      .map((point, i) =>
        cell(
          '<strong>' + esc(i === 3 ? t('Viimane', 'Latest') : d(point.start)) + '</strong>',
          'text-align:right;'
        )
      )
      .join('') +
    '</tr>' +
    rows +
    '</table>' +
    '<p style="color:#516773;font-size:11px;">' +
    esc(
      t(
        'Kalendriaeg kirjeldab kalendrit, mitte osalemist, keskendumist ega töö tulemuslikkust.',
        'Calendar data describes the calendar, not attendance, focus, or performance.'
      )
    ) +
    '</p>' +
    '<h2 style="font-size:15px;margin-top:18px;">' +
    esc(t('Järgmine samm', 'Next step')) +
    '</h2>' +
    '<p style="font-size:13px;">' +
    esc(next) +
    '</p><p style="margin-top:20px;"><a href="' +
    url +
    '" style="display:inline-block;background:#087b78;color:#fff;text-decoration:none;padding:11px 15px;border-radius:5px;font-weight:bold;">' +
    esc(t('Ava sama nelja nädala vaade', 'Open this exact four-week report')) +
    '</a></p></td></tr></table></td></tr></table></body></html>';
  return { html, attachments: [], reportId: report.id };
}
