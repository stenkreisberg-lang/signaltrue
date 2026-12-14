import { clientWorkPatternGroup, workPatternLabels as labels } from './workPatternDecision.js';

const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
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
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
  const fmt = (v, unit) =>
    Number.isFinite(v)
      ? number.format(v) +
        (unit === '%' ? '%' : unit === 'count' ? '' : unit === 'min' ? ' min' : ' h')
      : '—';
  const organization = clientWorkPatternGroup(
    report.groups.find((group) => group.key === 'organisation') || report.groups[0],
    report.locale
  );
  const decision = organization.decision;
  const status = (m) =>
    ({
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
    if (!Number.isFinite(point.value) || point.value === 0) return '';
    const max = Math.max(1, ...metric.points.map((item) => item.value).filter(Number.isFinite));
    const width = Math.max(2, Math.round((34 * point.value) / max));
    return (
      '<table role="presentation" align="right" style="width:' +
      width +
      'px;margin-left:auto;" width="' +
      width +
      '" cellpadding="0" cellspacing="0"><tr><td bgcolor="#236caa" height="4" style="height:4px;line-height:4px;font-size:1px;background-color:#236caa">&nbsp;</td></tr></table>'
    );
  };
  const last = organization.metrics[0].points;
  const rows = organization.metrics
    .map(
      (m) =>
        '<tr><td colspan="5" style="padding:12px 4px 1px;color:#182b38;font-size:13px;font-weight:bold;">' +
        esc(labels[m.key][et ? 0 : 1]) +
        '</td></tr><tr>' +
        cell(
          '<span style="font-size:12px;color:#516773;">' +
            (m.sources.length
              ? esc(m.sources.join(' / ') + ' · ' + m.contributors + '/' + m.population)
              : '') +
            '</span>' +
            (m.baseline == null
              ? ''
              : '<br><span style="font-size:11px;color:#516773;">' +
                esc(t('Oma võrdlus', 'Own baseline')) +
                '<br>' +
                esc(fmt(m.baseline, m.unit)) +
                '</span>')
        ) +
        m.points
          .map((point, i) =>
            cell(
              '<span style="color:' +
                '#182b38' +
                ';font-weight:' +
                (i === 3 ? 'bold' : 'normal') +
                ';">' +
                esc(fmt(point.value, m.unit)) +
                '</span>' +
                '<br>' +
                bar(point, m),
              'text-align:right;font-size:11px;'
            )
          )
          .join('') +
        '</tr>' +
        (m.teamsBreakdown
          ? '<tr><td colspan="5" style="padding:4px;color:#314957;font-size:12px;">' +
            esc(
              t('Viimasel nädalal vestlustes ', 'Latest week, chats ') +
                fmt(m.teamsBreakdown.chat, 'count') +
                t(', kanalites ', ', channels ') +
                fmt(m.teamsBreakdown.channel, 'count') +
                t(
                  '. Kriips tähendab, et andmeid pole piisavalt.',
                  '. A dash means insufficient data.'
                )
            ) +
            '</td></tr>'
          : '') +
        (status(m)
          ? '<tr><td colspan="5" style="padding:4px;color:' +
            '#516773' +
            ';font-size:11px;">' +
            esc(status(m)) +
            '</td></tr>'
          : '')
    )
    .join('');
  const url = esc(
    appUrl.replace(/\/$/, '') +
      '/app/latest-brief?report=' +
      encodeURIComponent(report.id) +
      '&group=organisation'
  );
  const html =
    '<!doctype html><html lang="' +
    (et ? 'et' : 'en') +
    '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f5f8fa;color:#182b38;font-family:Arial,sans-serif;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:12px 6px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;background:#fff;">' +
    '<tr><td style="padding:17px;background:#074257;color:white;"><strong>SIGNALTRUE</strong> · ' +
    esc(t('NÄDALAARUANNE', 'WEEKLY REPORT')) +
    '</td></tr>' +
    '<tr><td style="padding:14px;color:#182b38;background-color:#ffffff;"><h1 style="font-size:22px;margin:0 0 8px;">' +
    esc(t('Viimased neli nädalat', 'Last four weeks')) +
    '</h1><p style="font-size:13px;margin:0 0 12px;">' +
    esc(report.orgName + ' · ' + t('Kogu organisatsioon', 'Whole organization')) +
    '<br>' +
    esc(d(report.periodStart) + ' – ' + d(fin(report.periodEnd), true)) +
    '<br>' +
    esc(
      t('Viimane nädal: ', 'Latest week: ') +
        d(report.latestWeekStart) +
        ' – ' +
        d(fin(report.periodEnd))
    ) +
    '</p>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:14px;background:' +
    (decision.kind === 'verify_coverage' ? '#fff4db' : '#ecf7f3') +
    ';"><h2 style="margin:0 0 10px;font-size:19px;color:#182b38;">' +
    esc(decision.headline) +
    '</h2><p style="font-size:14px;margin:6px 0;"><strong>' +
    esc(t('Mis muutus?', 'What changed?')) +
    '</strong> ' +
    esc(decision.evidence) +
    '</p><p style="font-size:14px;margin:6px 0;"><strong>' +
    esc(t('Mida see tähendab?', 'What does it mean?')) +
    '</strong> ' +
    esc(decision.meaning) +
    '</p><p style="font-size:14px;margin:6px 0;"><strong>' +
    esc(t('Järgmine samm', 'Next step')) +
    '</strong> ' +
    esc(decision.action) +
    '</p></td></tr></table>' +
    '<p style="margin:16px 0;"><a href="' +
    url +
    '" style="display:inline-block;background:#087b78;color:#fff;text-decoration:none;padding:11px 15px;border-radius:5px;font-weight:bold;">' +
    esc(t('Ava sama nelja nädala vaade', 'Open this exact four-week report')) +
    '</a></p>' +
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
    (organization.teamsWeekend28 != null
      ? '<p style="font-size:14px;color:#182b38;"><strong>' +
        esc(
          t(
            'Teamsis nädalavahetustel saadetud sõnumeid nelja nädala jooksul kokku ',
            'Weekend Teams messages over all four weeks '
          ) + organization.teamsWeekend28
        ) +
        '</strong></p>'
      : '') +
    (organization.metrics.some((m) => m.key.startsWith('email_'))
      ? ''
      : '<p style="color:#516773;font-size:12px;">' +
        esc(
          t(
            'Outlooki e-kirjade kohta andmed puuduvad. Sõnumite näitaja e-kirju ei sisalda.',
            'Outlook email data is unavailable. Email is excluded from messaging measures.'
          )
        ) +
        '</p>') +
    '<p style="color:#516773;font-size:12px;">' +
    esc(
      t(
        'Uus arvestus kõigi näidatud nädalate kohta. Ühe osalejaga kalendrikirjed jäävad välja ja kattuv aeg läheb arvesse üks kord. Koosolekuaeg ja vähemalt 90-minutilised vahed tööajal on esitatud ühe kalendrikasutaja kohta.',
        'Updated method for every week shown. Entries with only one participant are excluded and overlapping minutes count once. Scheduled meeting time and workday gaps of at least 90 minutes are per calendar contributor.'
      )
    ) +
    '</p><p style="color:#516773;font-size:12px;">' +
    esc(
      t(
        'Kalendriaeg kirjeldab kalendrit, mitte osalemist, keskendumist ega töö tulemuslikkust.',
        'Calendar data describes the calendar, not attendance, focus, or performance.'
      )
    ) +
    '</p>' +
    '</td></tr></table></td></tr></table></body></html>';
  return { html, attachments: [], reportId: report.id };
}
