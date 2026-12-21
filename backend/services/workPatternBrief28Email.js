import { clientWorkPatternGroup, workPatternLabels as labels } from './workPatternDecision.js';
import { visuals, heading, note } from './weeklyBriefVisuals.js';
import { nextReview, planGoal } from './workPatternDecision.js';
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const p = (s, css = '') =>
  `<p style="font-size:15px;line-height:1.55;margin:5px 0;${css}">${esc(s)}</p>`;
const band = (body, bg) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td bgcolor="${bg}" style="padding:16px;border-radius:10px">${body}</td></tr></table>`;
export function renderWorkPatternBrief28Email(
  report,
  {
    appUrl = 'https://www.signaltrue.ai',
    embedded = true,
    hideLink = false,
    teamName,
    teamLink,
    prefix,
  } = {}
) {
  const et = report.locale === 'et',
    t = (a, b) => (et ? a : b),
    locale = et ? 'et-EE' : 'en-GB';
  const date = (v, year = false) =>
    new Date(v).toLocaleDateString(locale, {
      timeZone: report.timezone,
      day: 'numeric',
      month: year ? 'long' : 'short',
      ...(year ? { year: 'numeric' } : {}),
    });
  const end = +new Date(report.periodEnd) - 1;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
  const fmt = (v, u) =>
    Number.isFinite(v)
      ? number.format(v) + (u === '%' ? '%' : u === 'count' ? '' : u === 'min' ? ' min' : ' h')
      : '—';
  const attachments = [];
  const { trend, distribution, comparisons } = visuals({
    t,
    fmt,
    date,
    embedded,
    attachments,
    prefix,
  });
  const group = clientWorkPatternGroup(
    report.groups.find((g) => g.key === 'organisation') || report.groups[0],
    report.locale
  );
  const { decision: d, metrics, followUp } = group;
  const metric = (k) => metrics.find((m) => m.key === k);
  const free = metric('focus_time')?.availability;
  const title = teamName || report.orgName + ' · ' + t('Kogu organisatsioon', 'Whole organization');
  const label = (m) => labels[m.key]?.[et ? 0 : 1] || m.key;
  const url = esc(
    teamLink ||
      appUrl.replace(/\/$/, '') +
        '/app/latest-brief?report=' +
        encodeURIComponent(report.id) +
        '&group=organisation'
  );
  const scope =
    p(title, 'font-weight:bold') +
    note(
      date(report.periodStart) +
        ' – ' +
        date(end, true) +
        ' · ' +
        t('Viimane nädal: ', 'Latest week: ') +
        date(report.latestWeekStart) +
        ' – ' +
        date(end)
    );
  const lead = band(
    p(d.headline, 'font-size:22px;font-weight:bold;line-height:1.28;margin:0 0 10px') +
      p(d.evidence, 'color:#065f56;font-weight:bold') +
      p(d.meaning),
    '#ecf7f4'
  );
  const review = d.metricKey
    ? p(
        t('Tulemuse ülevaatus · ', 'Team lead to review on ') +
          date(nextReview(report.periodEnd, report.timezone), true) +
          '. ' +
          planGoal(d.metricKey, report.locale),
        'font-size:14px;color:#234661'
      )
    : '';
  const action = heading(t('Järgmine samm', 'Next step')) + band(p(d.action) + review, '#eff5fb');
  const follow = followUp
    ? heading(t('Eelmise nädala soovitus', 'Last week’s recommendation')) +
      p(followUp.action) +
      note(
        {
          started: t('Tegevus algas.', 'Action started.'),
          skipped: t('Tegevust ei alustatud.', 'Action skipped.'),
        }[followUp.status] || t('Tegevuse alustamine on kinnitamata.', 'Action not confirmed.')
      ) +
      (followUp.recalculated
        ? note(
            t(
              'Mõlema nädala näitajad on arvutatud sama rühma kohta. Varasema aruande arvud võivad erineda.',
              'Both weeks were recalculated for the same group. The figures may differ from the earlier report.'
            )
          )
        : '') +
      (Number.isFinite(followUp.after)
        ? p(
            label(followUp) +
              ' · ' +
              fmt(followUp.before, followUp.unit) +
              ' → ' +
              fmt(followUp.after, followUp.unit),
            'font-weight:bold'
          ) +
          (typeof followUp.goalMet === 'boolean'
            ? p(
                followUp.goalMet
                  ? t('Eesmärk täitus.', 'Target met.')
                  : t('Eesmärk jäi saavutamata.', 'Target missed.')
              )
            : '') +
          note(
            t(
              'Muutus üksi ei tõenda tegevuse mõju.',
              'The change alone does not establish an effect.'
            )
          )
        : note(t('Võrreldav tulemus veel puudub.', 'No comparable result yet.')))
    : d.metricKey
      ? heading(t('Eelmise nädala soovitus', 'Last week’s recommendation')) +
        note(
          t(
            'Varasema soovituse kohta pole võrreldavat tulemust. Selle nädala soovitus annab aluse järgmiseks võrdluseks.',
            'No comparable result is available for a prior recommendation. This week’s action sets the baseline for the next report.'
          )
        )
      : '';
  const compare = metrics.filter(
    (m) =>
      m.comparison28 &&
      ['meeting_hours', 'focus_time', 'after_hours', 'email_after_hours'].includes(m.key)
  );
  const ranges = compare.length
    ? heading(
        t('Kahe neljanädalase perioodi võrdlus', 'Four weeks compared with the previous four')
      ) +
      note(
        t(
          'Nädalate keskmine. Eelmine periood → viimane periood.',
          'Weekly averages. Previous period → latest period.'
        )
      ) +
      compare
        .map((m) =>
          p(
            label(m) +
              ' · ' +
              fmt(m.comparison28.previous, m.unit) +
              ' → ' +
              fmt(m.comparison28.current, m.unit)
          )
        )
        .join('')
    : '';
  const weeks = metrics[0]?.points || [];
  const cells = (items) =>
    '<tr>' +
    items
      .map(
        (x) => `<td width="25%" align="center" style="font-size:14px;padding:4px 0">${esc(x)}</td>`
      )
      .join('') +
    '</tr>';
  const evidence = metrics.filter(
    (m) =>
      !['meeting_hours', 'focus_time', 'after_hours', 'email_after_hours'].includes(m.key) ||
      !m.points.some((p) => Number.isFinite(p.value))
  );
  const details = evidence.length
    ? heading(t('Nädalate näitajad', 'Weekly figures')) +
      `<table width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">${cells(weeks.map((w) => date(w.start)))}${evidence
        .map(
          (m) =>
            `<tr><td colspan="4" style="border-top:1px solid #dfeaed;padding:10px 0 3px;font-size:14px;font-weight:bold">${esc(label(m))}</td></tr>` +
            cells(m.points.map((v) => fmt(v.value, m.unit))) +
            (m.status === 'different_coverage' || m.teamsBreakdown
              ? `<tr><td colspan="4">${m.teamsBreakdown ? note(t('Vestlused ', 'Chats ') + fmt(m.teamsBreakdown.chat, 'count') + t(' · kanalid ', ' · channels ') + fmt(m.teamsBreakdown.channel, 'count')) : ''}${m.status === 'different_coverage' ? note(t('Eelmine nädal ei ole võrreldav', 'Prior week is not comparable')) : ''}</td></tr>`
              : '')
        )
        .join('')}</table>`
    : '';
  const coverage = [
    ...new Set(
      metrics
        .filter(
          (m) => !m.key.startsWith('email_') && m.sources.length && Number.isFinite(m.contributors)
        )
        .map((m) => m.sources.join(' / ') + ' ' + m.contributors + '/' + m.population)
    ),
  ];
  // Senders, recipients and people who replied are different subsets of the
  // same mailboxes. Only a fully covered week can have a released value.
  const mail = metrics.find((m) => m.key.startsWith('email_') && Number.isFinite(m.current));
  if (Number.isSafeInteger(mail?.population) && mail.population > 0) {
    coverage.push(t('Outlooki postkaste ', 'Outlook mailboxes ') + mail.population);
  }
  const calendarNote = free
    ? free.full
      ? t(
          'Arvesse lähevad kontrollitud kalendriga tööpäevad.',
          'Includes working days with confirmed calendar coverage.'
        )
      : t(
          'Koosolekuvaba aega arvestame ainult päevadel, mil kalendris oli koosolek.',
          'Open time covers days with observed meetings only.'
        )
    : t(
        'Varasemas arvestuses mõõdeti ainult koosolekutevahelisi aegu.',
        'The earlier method counted gaps between meetings only.'
      );
  const footer =
    heading(t('Andmeallikad', 'Coverage')) +
    note(coverage.join(' · ')) +
    (mail
      ? note(
          t(
            'E-kirjade arvu näitame ainult siis, kui kõigi arvestusse kaasatud postkastide andmed on olemas terve nädala kohta.',
            'Email figures cover only weeks with complete data for every eligible mailbox.'
          )
        )
      : note(
          t(
            'Outlooki e-kirjade kohta andmed puuduvad. Sõnumite näitaja e-kirju ei sisalda.',
            'Outlook email data is unavailable. Email is excluded from messaging measures.'
          )
        )) +
    note(
      t(
        'Kriips tähendab, et näitajat ei saa kuvada. Kalender ei näita osalemist, keskendumist ega tulemusi.',
        'A dash means a figure is unavailable. Calendars cannot establish attendance, focus or performance.'
      )
    );
  const parts =
    scope +
    lead +
    action +
    follow +
    trend(
      group,
      ['meeting_hours', 'focus_time'],
      t('Kalendriaeg inimese kohta', 'Calendar hours per person'),
      'calendar'
    ) +
    note(calendarNote) +
    distribution(free) +
    trend(
      group,
      ['after_hours', 'email_after_hours'],
      t('Töövälise suhtluse osakaal', 'Share sent outside working hours'),
      'communication'
    ) +
    (!teamName ? comparisons(group.comparison) : '') +
    ranges +
    (hideLink
      ? ''
      : `<p style="margin:22px 0"><a href="${url}" style="display:inline-block;background:#086b61;color:#fff;text-decoration:none;padding:12px 16px;border-radius:6px;font-weight:bold">${t('Ava sama nelja nädala vaade', 'Open this exact four-week report')}</a></p>`) +
    details +
    (group.teamsWeekend28 != null
      ? note(
          t(
            'Teamsis nädalavahetustel saadetud sõnumeid nelja nädala jooksul kokku ',
            'Weekend Teams messages over all four weeks '
          ) + group.teamsWeekend28
        )
      : '') +
    footer;
  const fragment = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:608px;background:white;font:15px Arial,sans-serif;color:#173547;margin:auto"><tr><td bgcolor="#0b394a" style="padding:16px 22px;color:white;font-size:15px"><b>SignalTrue</b> &nbsp; / &nbsp; ${t('Nädalaaruanne', 'Weekly report')}</td></tr><tr><td style="padding:12px 20px 24px">${parts}</td></tr></table>`;
  const html = `<!doctype html><html lang="${et ? 'et' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f1f5f8"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">${fragment}</td></tr></table></body></html>`;
  return { html, attachments, reportId: report.id, fragment };
}
